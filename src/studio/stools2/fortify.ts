/**
 * Strength step plumbing: the solver worker, moving between a part's coordinates and its drawing pad's, and asking
 * Claude to strengthen the stool. Locks and protected areas are enforced here and in the engine, whatever the agent
 * answers.
 */
import {bounds} from '../../flatpack/region';
import {drawSig, IN, simplifyLine, type Addition, type Build, type Inputs, type Layout, type Part, type Pt, sheetsOf, materialOf, methodOf, bitOf} from '../../stools2/engine';
import type {StrengthResult} from '../../stools2/solver';
import {speciesOf} from '../../stools2/materials';
import type {ChatLine, Design2, Lock} from './store';
import type {StrengthReply, StrengthRequest} from './strengthWorker';

let worker: Worker | null = null, next = 1;
const pending = new Map<number, (r: StrengthReply) => void>();
export function runStrength(inp: Inputs, lay: Layout, weightN: number): Promise<StrengthResult> {
  if (!worker) {
    worker = new Worker(new URL('./strengthWorker.ts', import.meta.url), {type: 'module'});
    worker.onmessage = ({data}: MessageEvent<StrengthReply>) => { pending.get(data.id)?.(data); pending.delete(data.id); };
    worker.onerror = event => {
      worker?.terminate();
      worker = null;
      for (const [id, finish] of pending) finish({id, ok: false, error: event.message || 'The strength check could not start.'});
      pending.clear();
    };
  }
  const id = next++;
  return new Promise((resolve, reject) => {
    pending.set(id, r => (r.ok ? resolve(r.result) : reject(new Error(r.error))));
    worker!.postMessage({id, inp, lay, weightN} satisfies StrengthRequest);
  });
}

export const LB = 4.44822;
export const DEFAULT_WEIGHT_LB = 240;

/** A point in a part's own coordinates (mm) → its drawing pad (inches), when the part comes from a drawing. */
export function toPad(b: Build, lay: Layout, p: Part, [u, z]: [number, number]): {pt: Pt; frame: 'seat' | 'leg' | 'part'} {
  if (p.role === 'seat') { const k = IN * lay.seatScale; return {pt: [u / k, z / k], frame: 'seat'}; }
  if (p.role === 'leg' && p.frame && b.legTf) {
    const x = p.frame.mirror ? -(u - p.frame.shift) : u - p.frame.shift, tf = b.legTf;
    return {pt: [x / (IN * tf.xScale), (z / tf.scale + tf.lo) / IN], frame: 'leg'};
  }
  return {pt: [u / IN, z / IN], frame: 'part'};
}
/** Drawing millimetres (as the engine keeps additions) → pad inches. */
export const seatMmToPad = (lay: Layout, [x, y]: [number, number]): Pt => [x / (IN * lay.seatScale), y / (IN * lay.seatScale)];
export const legMmToPad = (b: Build, [x, y]: [number, number]): Pt => { const tf = b.legTf!; return [x / (IN * tf.xScale), (y / tf.scale + tf.lo) / IN]; };

const LOCK_OF: Record<string, Lock> = {spread: 'spacing', slide: 'spacing', turn: 'spacing', stretcher: 'stretcher', tusk: 'keys', seatScale: 'seatSize'};

export interface FortifyAnswer {
  adds: (Omit<Addition, 'sig'> & {why?: string})[];
  layout: Partial<Record<'spread' | 'slide' | 'turn' | 'stretcher' | 'tusk' | 'seatScale' | 'tabs', unknown>>;
  reply: string; cost: number;
}

const clamp = (v: number, lo: number, hi: number) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : lo);

/** Apply an answer: locked aspects and protected shapes are refused, sizes are clamped. */
export function applyAnswer(d: Design2, a: FortifyAnswer): {inputs: Inputs; layout: Layout; refused: string[]} {
  const locks = new Set(d.locks ?? []), refused: string[] = [];
  const lay = {...d.layout!};
  for (const [k, v] of Object.entries(a.layout)) {
    if (v === null || v === undefined) continue;
    if (LOCK_OF[k] && locks.has(LOCK_OF[k])) { refused.push(`left ${k} alone (locked)`); continue; }
    if (k === 'spread' || k === 'slide') (lay as Record<string, unknown>)[k] = clamp(Number(v), k === 'spread' ? 1 : -20, 40);
    else if (k === 'seatScale') lay.seatScale = clamp(Number(v), 0.5, 2);
    else if (k === 'turn' || k === 'tusk') (lay as Record<string, unknown>)[k] = !!v;
    else if (k === 'tabs') lay.tabs = ([1, 2, 3] as const).includes(v as 1) ? (v as 1 | 2 | 3) : lay.tabs;
    else if (k === 'stretcher' && typeof v === 'object') { const s = v as Layout['stretcher']; lay.stretcher = {on: !!s.on, bottom: clamp(s.bottom, 0, d.inputs.heightIn), top: clamp(s.top, 0, d.inputs.heightIn), along: s.along == null ? lay.stretcher.along : clamp(s.along, -20, 20)}; }
  }
  const adds: Addition[] = [...(d.inputs.adds ?? [])];
  for (const x of a.adds) {
    if (x.target === 'seat' && locks.has('seatShape')) { refused.push('no additions to the seat (its shape is locked)'); continue; }
    if (x.target === 'leg' && locks.has('legShape')) { refused.push('no additions to the leg pane (its shape is locked)'); continue; }
    const sig = drawSig(x.target === 'seat' ? d.inputs.seat : d.inputs.leg);
    const at = x.at as unknown as {x: number; y: number} | [number, number];
    const ax = Array.isArray(at) ? at[0] : at.x, ay = Array.isArray(at) ? at[1] : at.y;
    if (!Number.isFinite(ax) || !Number.isFinite(ay)) continue;
    adds.push({target: x.target, kind: x.kind === 'fill' ? 'fill' : 'thicken', at: [Number(ax), Number(ay)], r: clamp(x.r, 0.5, 4), amount: clamp(x.amount, 0.1, 1.5), sig});
  }
  return {inputs: {...d.inputs, adds}, layout: lay, refused: [...new Set(refused)]};
}

const r2 = (v: number) => Math.round(v * 100) / 100;

export async function askFortify(d: Design2, b: Build, res: StrengthResult, history: ChatLine[], message: string, feedback: string[], signal?: AbortSignal): Promise<FortifyAnswer> {
  const inp = d.inputs, lay = d.layout!;
  const outline = (pts: Pt[]) => simplifyLine([...pts, pts[0]], 0.05).slice(0, 200).map(([x, y]) => [r2(x), r2(y)] as [number, number]);
  const sb = bounds([inp.seat!.map(p => [p[0], p[1]] as [number, number])]), lb = bounds([inp.leg!.map(p => [p[0], p[1]] as [number, number])]);
  const sigS = drawSig(inp.seat), sigL = drawSig(inp.leg);
  const body = {
    op: 'v2fortify',
    material: {tMm: inp.tMm, heightIn: inp.heightIn, structure: inp.structure, material: materialOf(inp), ...(materialOf(inp) === 'hardwood' ? {species: speciesOf(inp)} : {}), stock: res.stock, method: methodOf(inp), bitMm: bitOf(inp), sheetW: inp.sheetW, sheetH: inp.sheetH, sheets: sheetsOf(inp)},
    weightLb: Math.round(res.weightN / LB),
    seat: {outline: outline(inp.seat!), width: r2(sb.hi[0] - sb.lo[0]), depth: r2(sb.hi[1] - sb.lo[1])},
    leg: {outline: outline(inp.leg!), width: r2(lb.hi[0] - lb.lo[0]), height: r2(lb.hi[1] - lb.lo[1])},
    layout: lay,
    locks: d.locks ?? [],
    protect: (inp.protect ?? []).filter(p => p.sig === (p.target === 'seat' ? sigS : sigL)).map(p => ({target: p.target, box: p.box.map(r2)})),
    adds: (inp.adds ?? []).filter(a => a.sig === (a.target === 'seat' ? sigS : sigL)).map(a => ({target: a.target, kind: a.kind, at: a.at.map(r2), r: r2(a.r), amount: r2(a.amount)})),
    cases: res.cases.map(c => ({id: c.id, label: c.label, worst: r2(c.worst), tips: c.tips, hotspots: c.hotspots.slice(0, 10).map(h => {
      const p = b.parts[h.part], w = toPad(b, lay, p, h.at);
      return {part: p.name, role: p.role, where: w.pt.map(r2) as [number, number], frame: w.frame === 'part' ? `${p.name}'s own (inches)` : `${w.frame} pad (inches)`, util: r2(h.util), mode: h.mode, text: h.text.slice(0, 300)};
    })})),
    feedback,
    history: history.slice(-12).map(h => ({role: h.role, text: h.text.slice(0, 2000)})),
    message,
  };
  const r = await fetch('/api/stools', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body), signal});
  const j = await r.json().catch(() => ({error: `The server answered ${r.status}.`}));
  if (!r.ok) throw new Error(j.error ?? `The server answered ${r.status}.`);
  return {adds: j.adds ?? [], layout: j.layout ?? {}, reply: j.reply ?? '', cost: j.cost ?? 0};
}
