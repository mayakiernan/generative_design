/**
 * The agents for asymmetrical stools (survey only): Assemble moves or turns legs (their placement lines), sets tabs and
 * scales the seat; Strength adds wood to the seat or a leg drawing, or moves legs. The page measures the drawings and
 * sends numbers; answers are clamped, locks are enforced here, and the stool is rebuilt and re-checked before it is
 * kept (as for the other structures).
 */
import {bounds} from '../../flatpack/region';
import {applyAdds, asymmetricalLegs, build, drawnRegion, drawSig, errors, flatEdges, IN, legPt, prepareDrawnPanel, simplifyLine, sheetsOf, materialOf, methodOf, bitOf, type Addition, type Build, type Inputs, type Layout, type Pt} from '../../stools2/engine';
import type {StrengthResult} from '../../stools2/solver';
import {speciesOf} from '../../stools2/materials';
import type {ChatLine, Design2} from './store';

type Line = [Pt, Pt];
type LineOut = {from: {x: number; y: number}; to: {x: number; y: number}};

const r2 = (v: number) => Math.round(v * 100) / 100;
const inch = (iv: [number, number][]) => iv.slice(0, 12).map(([a, b]) => [r2(a / IN), r2(b / IN)] as [number, number]);
const clamp = (v: number, lo: number, hi: number) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : lo);
const outline = (pts: Pt[]) => simplifyLine([...pts, pts[0]], 0.04).slice(0, 200).map(([x, y]) => [r2(x), r2(y)] as [number, number]);
const under = (inp: Inputs) => inp.heightIn * IN - inp.tMm;

/** Each leg as it will be cut: its prepared panel (with any additions to its drawing), and its frame. */
function legPanels(inp: Inputs) {
  const all = asymmetricalLegs(inp);
  return all.map(({profile, line}, i) => {
    const panel = prepareDrawnPanel(profile.outline, under(inp), 1, profile.holes);
    const region = panel && applyAdds(panel.region, 'leg', inp, p => legPt(panel.tf, p), IN * panel.tf.xScale, drawSig(profile.outline), [0, under(inp)]).region;
    return {name: `Leg ${i + 1}`, profile, line, panel, region, shared: all.filter(o => o.profile.outline === profile.outline).length > 1};
  });
}

function context(inp: Inputs, layout: Layout) {
  const seat = drawnRegion(inp.seat, IN, inp.seatHoles)!, sb = bounds(seat);
  const legs = legPanels(inp).map(l => {
    const r = l.region ?? [], lb = r.length ? bounds(r) : {lo: [0, 0], hi: [0, 0]};
    const big = r.reduce((a, loop) => (loop.length > a.length ? loop : a), r[0] ?? []);
    return {name: l.name, outline: outline(big.map(([x, y]) => [x / IN, y / IN] as Pt)), width: r2((lb.hi[0] - lb.lo[0]) / IN), height: r2((lb.hi[1] - lb.lo[1]) / IN),
      feet: inch(flatEdges(r, 0)), topContacts: inch(flatEdges(r, under(inp))), sharedDrawing: l.shared};
  });
  return {
    material: {material: materialOf(inp), species: materialOf(inp) === 'hardwood' ? speciesOf(inp) : undefined, method: methodOf(inp), bitMm: bitOf(inp), tMm: inp.tMm, heightIn: inp.heightIn, fullSize: inp.fullSize, sheetW: inp.sheetW, sheetH: inp.sheetH, sheets: sheetsOf(inp)},
    seat: {outline: outline(inp.seat!), width: r2((sb.hi[0] - sb.lo[0]) / IN), depth: r2((sb.hi[1] - sb.lo[1]) / IN), centre: [r2((sb.lo[0] + sb.hi[0]) / 2 / IN), r2((sb.lo[1] + sb.hi[1]) / 2 / IN)] as Pt},
    legs,
    current: {lines: linesOf(inp).map(l => l.map(p => p.map(r2)) as Line), tabs: layout.tabs, seatScale: layout.seatScale},
  };
}

const linesOf = (inp: Inputs): Line[] => asymmetricalLegs(inp).map(l => l.line as Line);

/** The agent's lines, one per leg: an entry that is missing, not a number, or shorter than 1/2 in keeps the old line. */
function sanitizeLines(raw: LineOut[] | null | undefined, old: Line[]): Line[] {
  return old.map((o, i) => {
    const l = raw?.[i], a: Pt = [Number(l?.from?.x), Number(l?.from?.y)], b: Pt = [Number(l?.to?.x), Number(l?.to?.y)];
    if (![...a, ...b].every(Number.isFinite)) return o;
    const p: Line = [[clamp(a[0], -30, 30), clamp(a[1], -30, 30)], [clamp(b[0], -30, 30), clamp(b[1], -30, 30)]];
    return Math.hypot(p[1][0] - p[0][0], p[1][1] - p[0][1]) < 0.5 ? o : p;
  });
}
const withLines = (inp: Inputs, lines: Line[]): Inputs => ({...inp, asymmetrical: {...inp.asymmetrical!, lines}});

async function call<T>(body: unknown, signal?: AbortSignal): Promise<T & {cost: number}> {
  const res = await fetch('/api/stools', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body), signal});
  const j = await res.json().catch(() => ({error: `The server answered ${res.status}.`}));
  if (!res.ok) throw new Error(j.error ?? `The server answered ${res.status}.`);
  return {...j, cost: j.cost ?? 0};
}

// ---------------------------------------------------------------- Assemble

export interface AsymDesignAnswer {inputs: Inputs; layout: Layout; reply: string; cost: number}

/** Ask for a layout; if the rebuilt stool has errors, tell the agent once and keep whichever has fewer. */
export async function askAsymDesign(inp: Inputs, layout: Layout, history: ChatLine[], message: string, signal?: AbortSignal): Promise<AsymDesignAnswer> {
  type A = {lines: LineOut[]; tabs: 1 | 2 | 3; seatScale: number; reply: string};
  const hist = history.slice(-12).map(h => ({role: h.role, text: h.text.slice(0, 2000)}));
  const issuesOf = (i: Inputs, l: Layout) => build(i, l).issues.map(x => `${x.level}: ${x.text}`).slice(0, 20);
  const apply = (i: Inputs, l: Layout, a: A) => ({
    inputs: withLines(i, sanitizeLines(a.lines, linesOf(i))),
    layout: {...l, tabs: ([1, 2, 3] as const).includes(a.tabs) ? a.tabs : l.tabs, seatScale: clamp(a.seatScale, 0.5, 2)},
  });
  const first = await call<A>({op: 'asymDesign', ...context(inp, layout), issues: issuesOf(inp, layout), history: hist, message}, signal);
  let out = {...apply(inp, layout, first), reply: first.reply, cost: first.cost};
  const errs = errors(build(out.inputs, out.layout));
  if (errs.length) {
    const again = await call<A>({op: 'asymDesign', ...context(out.inputs, out.layout), issues: errs.slice(0, 20).map(e => `error: ${e.text}`),
      history: [...hist, {role: 'agent', text: first.reply}].slice(-12), message: 'The engine rebuilt your layout and found the problems listed. Fix them while keeping what the designer asked for.'}, signal);
    const next = apply(out.inputs, out.layout, again);
    out.cost += again.cost;
    if (errors(build(next.inputs, next.layout)).length <= errs.length) out = {...next, reply: again.reply, cost: out.cost};
  }
  return out;
}

// ---------------------------------------------------------------- Strength

export interface AsymFortifyAnswer {
  adds: {target: string; kind: 'thicken' | 'fill'; at: {x: number; y: number}; r: number; amount: number}[];
  lines: LineOut[] | null; tabs: 1 | 2 | 3 | null; reply: string; cost: number;
}

/** A hotspot's place in its drawing's frame: the seat's, a leg drawing's, or the part's own. */
function hotspotWhere(b: Build, lay: Layout, inp: Inputs, part: number, [u, z]: [number, number]): {where: Pt; frame: string} {
  const p = b.parts[part];
  if (p?.role === 'seat') { const k = IN * lay.seatScale; return {where: [r2(u / k), r2(z / k)], frame: 'seat (inches)'}; }
  const leg = p?.role === 'leg' ? legPanels(inp).find(l => l.name === p.name) : undefined;
  if (leg?.panel) { const tf = leg.panel.tf; return {where: [r2(u / (IN * tf.xScale)), r2((z / tf.scale + tf.lo) / IN)], frame: `${leg.name} drawing (inches)`}; }
  return {where: [r2(u / IN), r2(z / IN)], frame: `${p?.name ?? 'part'}'s own (inches)`};
}

/** The fingerprints of every drawing on this stool, so additions for any of them count as live. */
export function liveSigs(inp: Inputs): Set<string> {
  return new Set([drawSig(inp.seat), drawSig(inp.leg), ...(inp.structure === 'asymmetrical' ? asymmetricalLegs(inp).map(l => drawSig(l.profile.outline)) : [])]);
}

export async function askAsymFortify(d: Design2, b: Build, res: StrengthResult, history: ChatLine[], message: string, feedback: string[], signal?: AbortSignal): Promise<AsymFortifyAnswer> {
  const inp = d.inputs, lay = d.layout!, c = res.cases[0];
  const live = liveSigs(inp);
  const names = new Map(legPanels(inp).map(l => [drawSig(l.profile.outline), l.name]));
  const body = {
    op: 'asymFortify', ...context(inp, lay),
    material: {...context(inp, lay).material, stock: res.stock},
    weightLb: Math.round(res.weightN / 4.44822),
    locks: (d.locks ?? []).filter(k => ['spacing', 'seatSize', 'seatShape', 'legShape'].includes(k)),
    adds: (inp.adds ?? []).filter(a => live.has(a.sig)).map(a => ({target: a.target === 'seat' ? 'seat' : names.get(a.sig) ?? 'Leg 1', kind: a.kind, at: a.at.map(r2), r: r2(a.r), amount: r2(a.amount)})),
    check: {worst: r2(c?.worst ?? 0), tips: !!c?.tips, hotspots: (c?.hotspots ?? []).slice(0, 10).map(h => ({part: b.parts[h.part]?.name ?? '?', ...hotspotWhere(b, lay, inp, h.part, h.at), util: r2(h.util), mode: h.mode, text: h.text.slice(0, 300)}))},
    feedback, history: history.slice(-12).map(h => ({role: h.role, text: h.text.slice(0, 2000)})), message,
  };
  const j = await call<Omit<AsymFortifyAnswer, 'cost'>>(body, signal);
  return {adds: j.adds ?? [], lines: j.lines ?? null, tabs: j.tabs ?? null, reply: j.reply ?? '', cost: j.cost};
}

/** Apply an answer: locked aspects are refused, sizes clamped; each addition goes on the drawing it names. */
export function applyAsymAnswer(d: Design2, a: AsymFortifyAnswer): {inputs: Inputs; layout: Layout; refused: string[]} {
  const locks = new Set(d.locks ?? []), refused: string[] = [];
  let inputs = d.inputs;
  const layout = {...d.layout!};
  if (a.lines) {
    if (locks.has('spacing')) refused.push('left the legs where they are (leg spacing is kept)');
    else inputs = withLines(inputs, sanitizeLines(a.lines, linesOf(inputs)));
  }
  if (a.tabs && ([1, 2, 3] as const).includes(a.tabs)) layout.tabs = a.tabs;
  const legs = legPanels(d.inputs);
  const adds: Addition[] = [...(inputs.adds ?? [])];
  for (const x of a.adds) {
    const seat = x.target === 'seat', leg = legs.find(l => l.name === x.target);
    if (!seat && !leg) continue;
    if (seat && locks.has('seatShape')) { refused.push('no additions to the seat (its shape is kept)'); continue; }
    if (!seat && locks.has('legShape')) { refused.push('no additions to the legs (their shape is kept)'); continue; }
    const ax = Number(x.at?.x), ay = Number(x.at?.y);
    if (!Number.isFinite(ax) || !Number.isFinite(ay)) continue;
    adds.push({target: seat ? 'seat' : 'leg', kind: x.kind === 'fill' ? 'fill' : 'thicken', at: [ax, ay], r: clamp(x.r, 0.5, 4), amount: clamp(x.amount, 0.1, 1.5),
      sig: drawSig(seat ? inputs.seat : leg!.profile.outline)});
  }
  return {inputs: {...inputs, adds}, layout, refused: [...new Set(refused)]};
}
