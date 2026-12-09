/**
 * Strengthening by measurement (Stools v2, Strength step). The agent used to guess what each change would do, and
 * often guessed wrong (a crossbar up to the seat cuts mortises right under the sitter; a crossed stool has no crossbar
 * at all). Here every change the designer allows is tried on the solver first, and a plan is built from the measured
 * results: the fewest, smallest changes that bring the worst spots down, cheapest first (the minimal-change rule).
 * The agent then chooses from measured options, and the page verifies whatever it picks.
 *
 * Pure: the solver comes in as a callback, so the page (a worker) and the bench (node) run the same search.
 */
import {connectorModeOf, drawSig, IN, materialOf, THICKNESS, type Addition, type Build, type Inputs, type Layout, type Part, type Pt} from './engine.js';
import type {StrengthResult} from './solver.js';

export type Lock = 'spacing' | 'stretcher' | 'keys' | 'seatSize' | 'seatShape' | 'legShape';
export interface Design {inputs: Inputs; layout: Layout}

/** One change from the menu. Cost is how much it changes the design (the minimal-change rule): layout numbers
 * cheapest, material on the drawings next, the seat's size last. Moves in one group replace each other. */
export interface Move {id: string; label: string; cost: number; group: string; apply: (d: Design) => Design}

// ---------------------------------------------------------------- frames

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

// ---------------------------------------------------------------- scoring

/** Tipping is kept per direction (left or right, front or back): a fix for one does nothing for the other. */
const modeKey = (h: {mode: string; text: string}) => (h.mode !== 'tipping' ? h.mode : /toward the (left|right)/.test(h.text) ? 'tipping left or right' : 'tipping front or back');

/** The worst level of each failure mode, over both load cases (tipping as its push-over ratio). */
export function modesOf(r: StrengthResult | null): Record<string, number> {
  const m: Record<string, number> = {};
  if (!r || r.blocked) return m;
  const put = (mode: string, u: number) => { if (u > (m[mode] ?? 0)) m[mode] = u; };
  for (const c of r.cases) { for (const h of c.hotspots) put(modeKey(h), h.util); for (const p of c.perPart) put(p.mode, p.util); }
  return m;
}
/** Lower is better: the worst spot, plus a share of every other spot near or over its strength. */
export function scoreOf(r: StrengthResult | null): number {
  return !r || r.blocked ? Infinity : scoreOfModes(modesOf(r));
}
export const pct = (u: number) => (!Number.isFinite(u) ? '∞' : u >= 10 ? `${Math.round(u)}×` : `${Math.round(u * 100)}%`);
/** As pct, but a mode that dropped out of the report (under a third of its strength) reads as such. */
const lvl = (u: number) => (u <= 0 ? 'under 35%' : pct(u));

/** Modes that changed noticeably, worst first: "crossbar joint 229% → 41%". */
export function modeChanges(before: StrengthResult | null, after: StrengthResult | null, min = 0.03): {mode: string; before: number; after: number}[] {
  const a = modesOf(before), c = modesOf(after), keys = new Set([...Object.keys(a), ...Object.keys(c)]);
  return [...keys].map(mode => ({mode, before: a[mode] ?? 0, after: c[mode] ?? 0}))
    .filter(x => Math.max(x.before, x.after) > 0.35 && Math.abs(x.after - x.before) > min * Math.max(x.before, x.after))
    .sort((p, q) => Math.max(q.before, q.after) - Math.max(p.before, p.after));
}
/** Modes that were within strength and now are not, or were over and got clearly worse. */
export function regressions(before: StrengthResult | null, after: StrengthResult | null): {mode: string; before: number; after: number}[] {
  return modeChanges(before, after).filter(x => x.after > 1 && x.after > x.before * 1.05);
}
export const changeText = (xs: {mode: string; before: number; after: number}[]) => xs.map(x => `${x.mode} ${lvl(x.before)} → ${lvl(x.after)}`).join(', ');

export const errorsOf = (b: Build) => b.issues.filter(i => i.level === 'error').map(i => i.text);

// ---------------------------------------------------------------- the menu

const r2 = (v: number) => Math.round(v * 100) / 100;

/** Where a horizontal line at pad height y crosses the leg drawing: its outermost edges. */
function legEdgesAt(leg: Pt[], y: number): [number, number] | null {
  const xs: number[] = [];
  for (let i = 0; i < leg.length; i++) {
    const [ax, ay] = leg[i], [bx, by] = leg[(i + 1) % leg.length];
    if ((ay <= y && by > y) || (by <= y && ay > y)) xs.push(ax + ((y - ay) * (bx - ax)) / (by - ay));
  }
  return xs.length >= 2 ? [Math.min(...xs), Math.max(...xs)] : null;
}

function addMove(id: string, label: string, cost: number, group: string, target: 'seat' | 'leg', make: (d: Design) => Omit<Addition, 'sig' | 'target'>[]): Move {
  return {id, label, cost, group, apply: d => {
    const sig = drawSig(target === 'seat' ? d.inputs.seat : d.inputs.leg);
    return {inputs: {...d.inputs, adds: [...(d.inputs.adds ?? []), ...make(d).map(a => ({...a, target, sig}))]}, layout: d.layout};
  }};
}

/** Layout numbers the designer has not locked, for this structure (a crossed stool has no crossbar or spread). */
export function layoutMoves(d: Design, locks: Iterable<string>): Move[] {
  const lk = new Set(locks), inp = d.inputs, lay = d.layout, out: Move[] = [];
  const lay2 = (id: string, label: string, cost: number, group: string, f: (l: Layout) => Layout) => out.push({id, label, cost, group, apply: x => ({inputs: x.inputs, layout: f(x.layout)})});
  const H = inp.heightIn, parallel = inp.structure === 'parallel', auto = connectorModeOf(inp) === 'automatic';
  if (parallel && auto) {
    const st = lay.stretcher;
    if (!lk.has('keys') && st.on && !lay.tusk) lay2('keys', 'Keyed tusk tenons on the crossbar (instead of flush)', 1, 'keys', l => ({...l, tusk: true}));
    if (!lk.has('stretcher')) {
      if (!st.on) {
        lay2('crossbar-on', `Add a crossbar between the legs (${st.bottom}–${st.top} in up)`, 1.5, 'crossbar', l => ({...l, stretcher: {...l.stretcher, on: true}}));
        if (!lk.has('keys') && !lay.tusk) lay2('crossbar-on-keyed', `Add a crossbar between the legs (${st.bottom}–${st.top} in up) with keyed tusk tenons`, 2, 'crossbar', l => ({...l, tusk: true, stretcher: {...l.stretcher, on: true}}));
      } else {
        const lower = r2(Math.max(1.5, st.bottom - 2)), higher = r2(st.top + 2);
        if (st.top < H - 0.5) lay2('crossbar-to-seat', `Run the crossbar up to the seat (top ${st.top} → ${r2(H)} in; it then tabs into the seat's middle)`, 1.5, 'crossbar', l => ({...l, stretcher: {...l.stretcher, top: H}}));
        if (st.bottom > 2.5) lay2('crossbar-lower', `Make the crossbar taller downward (bottom ${st.bottom} → ${lower} in)`, 1, 'crossbar', l => ({...l, stretcher: {...l.stretcher, bottom: lower}}));
        if (st.top < H - 2.5) lay2('crossbar-higher', `Make the crossbar taller upward (top ${st.top} → ${higher} in)`, 1, 'crossbar', l => ({...l, stretcher: {...l.stretcher, top: higher}}));
      }
    }
    if (!lk.has('spacing')) for (const dv of [-1, -0.5, 0.5, 1]) {
      const v = r2(lay.spread + dv);
      if (v * IN < inp.tMm + 25) continue;
      lay2(`spread${dv > 0 ? '+' : ''}${dv}`, `Legs ${dv > 0 ? 'further apart' : 'closer together'} (spread ${lay.spread} → ${v} in)`, Math.abs(dv) > 0.6 ? 1.5 : 1, 'spread', l => ({...l, spread: v}));
    }
  }
  if (inp.structure === 'crossed' && !lk.has('spacing')) for (const dv of [-0.5, 0.5]) {
    const v = r2(lay.slide + dv);
    lay2(`cross${dv > 0 ? '+' : ''}${dv}`, `Move where the panes cross (${lay.slide} → ${v} in)`, 1, 'cross', l => ({...l, slide: v}));
  }
  for (const n of [1, 2, 3] as const) if (n !== lay.tabs) lay2(`tabs${n}`, `${n} tab${n === 1 ? '' : 's'} into the seat per leg (was ${lay.tabs})`, 1, 'tabs', l => ({...l, tabs: n}));
  if (!lk.has('seatSize')) for (const sc of [0.95, 0.9]) {
    const v = r2(lay.seatScale * sc);
    lay2(`seat${Math.round(sc * 100)}`, `Seat ${Math.round((1 - sc) * 100)}% smaller (scale ${lay.seatScale} → ${v})`, sc > 0.92 ? 4 : 5, 'seat', l => ({...l, seatScale: v}));
  }
  return out;
}

const WIDEN_COST: Record<number, number> = {0.25: 2, 0.5: 3, 0.75: 3.5, 1: 4};

/**
 * Material on the leg pane where a check found it weak (unless the leg's shape is locked): widen the pane at a weak
 * height, fill an inside corner, or widen the feet against tipping. The engine still clips additions out of protected
 * boxes and refuses ones that change the number of feet.
 */
export function legMoves(d: Design, b: Build, res: StrengthResult, locks: Iterable<string>): Move[] {
  const lk = new Set(locks), inp = d.inputs, out: Move[] = [];
  if (lk.has('legShape') || !inp.leg?.length || res.blocked) return out;
  const leg = inp.leg, under = inp.heightIn - inp.tMm / IN;
  const spots: {y: number; mode: string; at: Pt; u: number}[] = [];
  let tipping = 0;
  for (const c of res.cases) for (const h of c.hotspots) {
    if (h.mode === 'tipping') { tipping = Math.max(tipping, h.util); continue; }
    const p = b.parts[h.part];
    if (p?.role !== 'leg' || h.util < 0.7 || !['sideways bending', 'in-plane stress', 'buckling'].includes(h.mode)) continue;
    const w = toPad(b, d.layout, p, h.at);
    if (w.frame !== 'leg') continue;
    const y = Math.round(Math.min(under - 0.3, Math.max(0.3, w.pt[1])) * 4) / 4;
    if (!spots.some(q => Math.abs(q.y - y) < 1.25 && q.mode === h.mode)) spots.push({y, mode: h.mode, at: [r2(w.pt[0]), y], u: h.util});
  }
  spots.sort((p, q) => q.u - p.u);
  for (const s of spots.slice(0, 3)) {
    const e = legEdgesAt(leg, s.y);
    // A spot well over its strength may need more than half an inch; the cost grows with the amount, so the
    // smallest widening that is enough is the one taken.
    if (e) for (const amt of s.u >= 1.3 ? [0.25, 0.5, 0.75, 1] : [0.25, 0.5]) {
      out.push(addMove(`widen@${s.y}-${amt}`, `Widen the leg pane ${amt} in on each side at ${s.y} in up (${s.mode} there)`, WIDEN_COST[amt], `widen@${s.y}`, 'leg',
        () => [{kind: 'thicken', at: [r2(e[0]), s.y], r: 1.5, amount: amt}, {kind: 'thicken', at: [r2(e[1]), s.y], r: 1.5, amount: amt}]));
    }
    if (s.mode === 'in-plane stress') out.push(addMove(`fill@${s.at[0]},${s.y}`, `Fill the inside corner near (${s.at[0]}, ${s.y}) on the leg pane`, 2, `fill@${s.at[0]},${s.y}`, 'leg', () => [{kind: 'fill', at: s.at, r: 1.5, amount: 0.5}]));
  }
  if (tipping > 0.85) {
    const y0 = Math.min(...leg.map(p => p[1])), low = leg.filter(p => p[1] < y0 + 0.3), xl = Math.min(...low.map(p => p[0])), xr = Math.max(...low.map(p => p[0]));
    for (const amt of [0.25, 0.5]) out.push(addMove(`feet-${amt}`, `Widen the feet ${amt} in outward (both ends of the leg pane)`, amt > 0.3 ? 3 : 2, 'feet', 'leg',
      () => [{kind: 'thicken', at: [r2(xl), r2(y0 + 0.4)], r: 1, amount: amt}, {kind: 'thicken', at: [r2(xr), r2(y0 + 0.4)], r: 1, amount: amt}]));
  }
  return out;
}

/** Every single change the designer allows: layout numbers, then material on the leg pane where it is weak. */
export const movesFor = (d: Design, b: Build, res: StrengthResult, locks: Iterable<string>): Move[] => [...layoutMoves(d, locks), ...legMoves(d, b, res, locks)];

/** Thicker stock of the same material, for a stool the menu cannot fix: a suggestion only, the designer's to make. */
export function thickerStock(inp: Inputs): {label: string; mm: number}[] {
  return THICKNESS[materialOf(inp)].filter(t => t.mm > inp.tMm + 1).slice(0, 2);
}

// ---------------------------------------------------------------- the search

/** Score from per-mode levels (as scoreOf). */
export function scoreOfModes(m: Record<string, number>): number {
  const us = Object.values(m), worst = Math.max(0, ...us), NEAR = 0.9;
  return worst + 0.25 * (us.reduce((s, u) => s + Math.max(0, u - NEAR), 0) - Math.max(0, worst - NEAR));
}
/**
 * The fine check's levels after a change, estimated from a coarse solve: each mode's fine level times how much the
 * coarse mesh says the change moved it. The coarse mesh is about four times faster and gets the direction and size of
 * a change right, but not the level at stress concentrations (a neck can read 60% coarse and 98% fine).
 */
export function predictModes(fineBefore: Record<string, number>, coarseBefore: Record<string, number>, coarseAfter: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {}, LOW = 0.3;
  for (const mode of new Set([...Object.keys(fineBefore), ...Object.keys(coarseAfter)])) {
    const f = fineBefore[mode], cb = coarseBefore[mode] ?? LOW, ca = coarseAfter[mode] ?? LOW;
    out[mode] = f === undefined ? ca : f * (ca / Math.max(0.05, cb));
  }
  return out;
}

export interface Change {mode: string; before: number; after: number}
export interface Probe {id: string; label: string; cost: number; worst: number; changes: Change[]; error?: string}
export interface Plan {moves: Move[]; d: Design; res: StrengthResult; score: number}
export interface SearchOpts {
  d: Design; b: Build; res: StrengthResult; locks: Iterable<string>;
  /** Build a design (for its errors). */
  build: (d: Design) => Build;
  /** Solve a design on the coarse mesh (to rank changes) or the fine one (the real check). */
  solve: (d: Design, coarse: boolean) => Promise<StrengthResult>;
  /** Stop once the worst spot is this low. */
  target?: number; maxSteps?: number;
  onProgress?: (done: number, total: number) => void;
  signal?: AbortSignal;
}

/**
 * Try each allowed change alone (coarse), then build a plan greedily: at each step rank the changes by their
 * estimated fine score; if some reach the target, take the cheapest of those (the smallest change that is enough),
 * else the cheapest within a hair of the best. Check it on the fine mesh and keep it only if the real check improves.
 * A bigger change of a kind already taken replaces it. Weak spots are re-read after each step, so new leg additions
 * follow them. A change that breaks a rule the design kept before (an engine error) is never taken.
 */
export async function searchPlan(o: SearchOpts): Promise<{probes: Probe[]; plan: Plan; moves: Move[]}> {
  const target = o.target ?? 0.95, maxSteps = o.maxSteps ?? 4;
  const baseErr = new Set(errorsOf(o.b));
  const all = new Map<string, Move>();
  const learn = (ms: Move[]) => { for (const m of ms) if (!all.has(m.id)) all.set(m.id, m); };
  learn(movesFor(o.d, o.b, o.res, o.locks));
  const compose = (ms: Move[]) => ms.reduce((d, m) => m.apply(d), o.d);
  let done = 0, total = all.size + 1;
  const tick = () => o.onProgress?.(++done, Math.max(total, done));
  const check = () => { if (o.signal?.aborted) throw new DOMException('Stopped.', 'AbortError'); };
  check();
  let coarseBase = await o.solve(o.d, true); tick();
  // A coarse mesh too coarse for a narrow part: use the fine one throughout.
  const coarseOk = !coarseBase.blocked;
  if (!coarseOk) coarseBase = o.res;
  const failed = new Set<string>();
  // After the first round, only changes that eased a spot near or over its strength (or new leg spots) are tried
  // again: a change that helped nothing alone rarely helps later, and each try costs a solve.
  let useful: Set<string> | null = null;
  const probeOne = async (m: Move, d: Design, fineFrom: StrengthResult, coarseFrom: StrengthResult) => {
    check();
    const fresh = errorsOf(o.build(d)).filter(e => !baseErr.has(e));
    if (fresh.length) { tick(); return {m, d, pred: Infinity, modes: {} as Record<string, number>, error: fresh[0] as string | undefined, coarse: undefined as StrengthResult | undefined}; }
    let r = await o.solve(d, coarseOk);
    if (r.blocked && coarseOk) r = await o.solve(d, false);
    tick();
    if (r.blocked) return {m, d, pred: Infinity, modes: {}, error: r.blocked, coarse: undefined};
    const modes = coarseOk ? predictModes(modesOf(fineFrom), modesOf(coarseFrom), modesOf(r)) : modesOf(r);
    return {m, d, pred: scoreOfModes(modes), modes, error: undefined, coarse: r};
  };

  let cur: Plan & {coarse: StrengthResult} = {moves: [], d: o.d, res: o.res, score: scoreOf(o.res), coarse: coarseBase};
  let probes: Probe[] = [];
  for (let step = 0; step < maxSteps; step++) {
    if (step > 0 && cur.res.worst <= target) break;
    const from = cur;
    const cands = [...all.values()].filter(m => !from.moves.includes(m) && !failed.has(m.id) && (!useful || useful.has(m.id)));
    if (step > 0) total += cands.length;
    const tried = await Promise.all(cands.map(m => probeOne(m, compose([...from.moves.filter(c => c.group !== m.group), m]), from.res, from.coarse)));
    for (const x of tried) if (x.error) failed.add(x.m.id);
    if (step === 0) {
      const fb = modesOf(o.res);
      probes = tried.map(x => ({id: x.m.id, label: x.m.label, cost: x.m.cost, worst: x.error ? Infinity : Math.max(0, ...Object.values(x.modes)),
        changes: Object.keys({...fb, ...x.modes}).map(mode => ({mode, before: fb[mode] ?? 0, after: x.modes[mode] ?? 0}))
          .filter(c => Math.max(c.before, c.after) > 0.35 && Math.abs(c.after - c.before) > 0.03 * Math.max(c.before, c.after))
          .sort((p, q) => Math.max(q.before, q.after) - Math.max(p.before, p.after)),
        ...(x.error ? {error: x.error} : {})}));
      useful = new Set(tried.filter(x => !x.error && (x.pred < from.score || Object.entries(fb).some(([mode, u]) => u >= 0.8 && (x.modes[mode] ?? 0) < u * 0.97))).map(x => x.m.id));
      // Already within strength: report the menu, change nothing.
      if (cur.res.worst <= target) break;
    }
    const ranked = tried.filter(x => x.pred < from.score * 0.99).sort((p, q) => p.pred - q.pred);
    if (!ranked.length) break;
    const worstOf = (x: (typeof ranked)[number]) => Math.max(0, ...Object.values(x.modes));
    const enough = ranked.filter(x => worstOf(x) <= target).sort((p, q) => p.m.cost - q.m.cost || p.pred - q.pred);
    const best = ranked[0].pred, near = ranked.filter(x => x.pred <= best + 0.03 * from.score).sort((p, q) => p.m.cost - q.m.cost || p.pred - q.pred);
    const order = [...new Set([...enough, ...near, ...ranked])];
    // Check the top two on the fine mesh side by side (the first usually holds), then a third if neither does.
    const fineOf = async (x: (typeof order)[number]) => { check(); total++; const fine = await o.solve(x.d, false); tick(); return {x, fine, sc: scoreOf(fine)}; };
    let checked = await Promise.all(order.slice(0, 2).map(fineOf));
    let hit = checked.find(c => c.sc < from.score * 0.99);
    if (!hit && order[2]) { checked = [await fineOf(order[2])]; hit = checked.find(c => c.sc < from.score * 0.99); }
    if (!hit) break;
    cur = {moves: [...from.moves.filter(c => c.group !== hit.x.m.group), hit.x.m], d: hit.x.d, res: hit.fine, score: hit.sc, coarse: hit.x.coarse ?? hit.fine};
    // New weak spots on the leg: new places to add material.
    for (const m of legMoves(cur.d, o.build(cur.d), cur.res, o.locks)) if (!all.has(m.id)) { all.set(m.id, m); useful?.add(m.id); }
  }
  o.onProgress?.(total, total);
  return {probes, plan: {moves: cur.moves, d: cur.d, res: cur.res, score: cur.score}, moves: [...all.values()]};
}

/** Apply menu moves by id, in the order given (unknown ids and a second move from one group are skipped). */
export function applyMoves(d: Design, all: Move[], ids: string[]): {d: Design; used: Move[]; unknown: string[]} {
  const used: Move[] = [], unknown: string[] = [];
  let cur = d;
  for (const id of ids) {
    const m = all.find(x => x.id === id);
    if (!m) { unknown.push(id); continue; }
    if (used.some(u => u.group === m.group)) continue;
    cur = m.apply(cur); used.push(m);
  }
  return {d: cur, used, unknown};
}
