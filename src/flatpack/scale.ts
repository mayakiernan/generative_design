/**
 * 1:4 test models.
 *
 * A test model is cut on the laser from 1/4 in birch plywood at a quarter of the size of the stool it stands for,
 * which is cut on the CNC router from 1/2 in solid hardwood. The judge never weighs the model: it rebuilds the stool
 * the model stands for (the same design log with every length ×4, in hardwood) and checks that under the full load.
 * The model is still what gets cut, so the sheet, cutting and assembly checks run on the model.
 *
 * What weight on the model is fair is not one ratio. Lengths scale by 1/4 but thickness only by 1/2, so each way of
 * failing scales with how many of its lengths are the thickness (t × length, t², t³ ÷ length); and the material
 * changes too, from cross-laminated plywood to solid wood that is strong along its grain and weak across it, so the
 * ratio also depends on each part's grain. So testPlan() works it out per design: it builds both stools at mean
 * strength (what a test meets, not the design values the checks use), loads both at the seat centre, matches every
 * check by part and mode, and for each finds the model weight (from a load sweep, so nothing assumes linearity) that
 * puts the model as close to breaking that way as the full-size stool is under its stated load.
 *
 * The full-size stool is the model ×4, not a fresh design at full size: its tabs are pinned to the model's tabs ×4,
 * where a fresh build would size them from its own thickness. Plates are scaled about their mid-planes, except that
 * a horizontal plate keeps its top face (so the seat height is exactly ×4) and one standing on the floor stays on it.
 */
import type {V2} from '../slots/math.js';
import {LBF, machineFor, type Brief} from './brief.js';
import type {Gate} from './gates.js';
import type {LoadCase} from './loads.js';
import {DESIGN_SHARE, GAMMA_BUCKLING, MACHINES, WOODS, plyFor, plyMean, thickness, woodPly, type MachineProfile, type WoodId} from './machine.js';
import {replayBuild, type BuildLog, type LogEntry} from './replay.js';
import {buildDesign, type Design, type KitContext} from './sdk.js';
import {strength, type StrengthResult} from './strength.js';

export const MODEL_SCALE = 4;
export const FULL_MACHINE = 'cnc-12.7' as const;
export const DEFAULT_WOOD: WoodId = 'white-oak';
export const isModel = (b: Pick<Brief, 'scale'>) => b.scale === MODEL_SCALE;
export const woodOf = (b: Pick<Brief, 'fullWood'>): WoodId => b.fullWood ?? DEFAULT_WOOD;

/** The brief for the full-size stool a 1:4 model stands for: every length ×4, cut on the CNC router, the same load. */
export function fullBrief(b: Brief): Brief {
  if (!isModel(b)) return b;
  const k = MODEL_SCALE, s = b.sheet, pts = (o: [number, number][]) => o.map(([x, y]) => [x * k, y * k] as [number, number]);
  const {scale: _scale, ...rest} = b;
  return {
    ...rest,
    machine: FULL_MACHINE, tMeasured: null, calibration: null,
    sheet: {
      w: s.w * k, h: s.h * k,
      ...(s.grain ? {grain: s.grain} : {}),
      ...(s.outline ? {outline: pts(s.outline)} : {}),
      // Clamped to the brief's own caps, so the full-size brief parses again (a page sends it back to a worker).
      ...(s.inset ? {inset: Math.min(200, s.inset * k)} : {}),
      ...(s.keepOut ? {keepOut: s.keepOut.map(o => ({kind: o.kind, outline: pts(o.outline), clear: Math.min(100, o.clear * k)}))} : {}),
    },
    seat: {minWidth: b.seat.minWidth === null ? null : b.seat.minWidth * k, heightBand: b.seat.heightBand ? [b.seat.heightBand[0] * k, b.seat.heightBand[1] * k] : null},
  };
}

/** The full-size stool's machine: the CNC router, cutting 1/2 in solid hardwood (characteristic values for checks, mean for tests). */
export function fullMachine(b: Pick<Brief, 'fullWood'>, basis: 'characteristic' | 'mean' = 'characteristic'): MachineProfile {
  const m = structuredClone(MACHINES[FULL_MACHINE]) as MachineProfile, w = woodOf(b);
  return {...m, label: `CNC router, 1/2 in ${WOODS[w].label}`, material: woodPly(w, basis, m.tNominal)};
}

/* ---------- Scaling a design log ---------- */

type Reg = V2[] | V2[][];
const isLoop = (r: Reg): r is V2[] => typeof (r as V2[])[0]?.[0] === 'number';

/**
 * A design's log with every length ×k, for a sheet of tTo (from.t is the sheet it was built on): plates, cut-outs,
 * copies and mirrors scaled; each tab and tusk pinned to the tabs `from` actually got, ×k (matched by guest and host,
 * since a join that failed logs nothing). With solid: true, plates whose grain was 'any' take the default (along
 * their longer side), since a board has a grain.
 */
export function scaleLog(log: BuildLog, from: Design, k: number, tTo: number, opts: {solid?: boolean} = {}): BuildLog {
  const tf = from.t;
  const P = (q: V2): V2 => [q[0] * k, q[1] * k];
  const R = (r: Reg): Reg => (isLoop(r) ? r.map(P) : r.map(l => l.map(P)));
  // Horizontal plates keep their top face, or stay on the floor; upright ones scale about their mid-plane.
  const at = (plane: string, a: number) => (plane !== 'xy' ? a * k : Math.abs(a - tf / 2) < 0.01 ? tTo / 2 : k * (a + tf / 2) - tTo / 2);
  const used = new Set<number>();
  const pinned = (guest: number, host: number, tusk: boolean) => {
    const j = from.joints.find(x => !used.has(x.id) && x.guest === guest && x.host === host && x.type !== 'cross-lap' && (x.type === 'tusk-tenon') === tusk);
    if (j) used.add(j.id);
    return j;
  };
  const entries = log.entries.map((e): LogEntry => {
    switch (e.op) {
      case 'plate': {
        const {grain, ...spec} = e.spec;
        return {...e, spec: {...spec, ...(grain === undefined || (opts.solid && grain === 'any') ? {} : {grain}), at: at(e.spec.plane, e.spec.at), outline: R(e.spec.outline as Reg) as never}};
      }
      case 'cutOut': return {...e, region: R(e.region as Reg) as never};
      case 'tab':
      case 'tusk': {
        const j = pinned(e.guest, e.host, e.op === 'tusk'), o = e.opts;
        if (!j || !j.tabs.length) return {...e, opts: {...o, ...(o.width !== undefined ? {width: o.width * k} : {}), ...(o.at ? {at: o.at.map(c => c * k)} : {}), ...(o.tusk !== undefined ? {tusk: o.tusk * k} : {}), ...(o.wedgeWidth !== undefined ? {wedgeWidth: o.wedgeWidth * k} : {})}};
        const pin = {at: j.tabs.map(tb => tb.c * k), width: j.tabs[0].w * k};
        // The tusk's end and wedge width as `from` built them (joints.ts defaults), ×k.
        return e.op === 'tusk'
          ? {...e, opts: {...pin, tusk: (o.tusk ?? 1.5 * tf) * k, wedgeWidth: (o.wedgeWidth ?? Math.max(1.5 * tf, 12)) * k}}
          : {...e, opts: pin};
      }
      case 'copy': return {...e, opts: {...e.opts, ...(e.opts.mirrorAt !== undefined ? {mirrorAt: e.opts.mirrorAt * k} : {}), ...(e.opts.move ? {move: [e.opts.move[0] * k, e.opts.move[1] * k, e.opts.move[2] * k] as [number, number, number]} : {})}};
      case 'mirror': return {...e, at: e.at * k};
      default: return e;
    }
  });
  return {version: 1, entries, error: log.error};
}

/** The model's log as the full-size stool's: ×4, onto a sheet of tFull, solid wood. */
export const fullSizeLog = (log: BuildLog, model: Design, tFull = MACHINES[FULL_MACHINE].tNominal) => scaleLog(log, model, MODEL_SCALE, tFull, {solid: true});

export interface Scaled {
  design: Design | null;
  /** The scaled stool did not build as the original ×k: why (an error, or a joint it lost). */
  problems: string[];
  /** Joints whose tabs changed in count between the two. */
  lostTabs: string[];
}

/** Build a design's log scaled ×k on machine m, and say what did not carry over. */
export function scaledDesign(log: BuildLog, from: Design, k: number, m: MachineProfile, ctx: KitContext = {}, opts: {solid?: boolean} = {}): Scaled {
  const problems: string[] = [], lostTabs: string[] = [];
  let design: Design;
  try {
    design = buildDesign(replayBuild(scaleLog(log, from, k, thickness(m), opts)), m, {}, ctx);
  } catch (e) {
    return {design: null, problems: [e instanceof Error ? e.message : String(e)], lostTabs};
  }
  for (const i of design.issues) if (i.level === 'error') problems.push(i.text);
  const name = (d: Design, id: number) => d.parts.find(p => p.id === id)?.name ?? `part ${id}`;
  const key = (d: Design, j: Design['joints'][number]) => `${j.type} ${name(d, j.guest)}–${name(d, j.host)}`;
  const at = new Map<string, number[]>();
  for (const j of design.joints) at.set(key(design, j), [...(at.get(key(design, j)) ?? []), j.tabs.length]);
  for (const j of from.joints) {
    const got = at.get(key(from, j));
    if (!got?.length) { problems.push(`the ${key(from, j)} joint does not form at the other size`); continue; }
    const n = got.shift()!;
    if (j.type !== 'cross-lap' && n !== j.tabs.length) lostTabs.push(`${key(from, j)}: ${j.tabs.length} tab${j.tabs.length === 1 ? '' : 's'}, then ${n}`);
  }
  return {design, problems, lostTabs};
}

/** The full-size stool a model stands for, in its hardwood (design values, or mean ones for a test). */
export const fullSizeDesign = (log: BuildLog, model: Design, brief: Brief, ctx: KitContext = {}, basis: 'characteristic' | 'mean' = 'characteristic'): Scaled =>
  scaledDesign(log, model, MODEL_SCALE, fullMachine(brief, basis), ctx, {solid: true});

/** The gate that says strength was judged at full size, or why it could not be. */
export function fullSizeGate(f: Scaled, brief: Pick<Brief, 'fullWood'>): Gate {
  const d = f.design, wood = WOODS[woodOf(brief)].label;
  if (!d || f.problems.length) return {stage: 'strength', name: 'full-size stool builds', passed: false, offenders: [], detail: `the stool this model stands for (×4, 1/2 in ${wood}) does not build: ${f.problems.slice(0, 4).join('; ')} (full-size mm; divide by 4 for the model). Plates stacked face to face or butted flush come apart at full size, because the wood is only twice as thick there`, calibrated: true};
  const s = sizeOf(d);
  return {stage: 'strength', name: 'full-size stool builds', passed: true, detail: `strength and stability are judged on the full-size stool: ${Math.round(s.w)} × ${Math.round(s.d)} × ${Math.round(s.h)} mm in 1/2 in solid ${wood}${f.lostTabs.length ? `; it has different tabs from the model (${f.lostTabs.join('; ')})` : ''}`, calibrated: true};
}

/** Overall size of a design, mm. */
export function sizeOf(d: Design): {w: number; d: number; h: number} {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  const ax = {x: 0, y: 1, z: 2}, pl = {z: ['x', 'y'], y: ['x', 'z'], x: ['y', 'z']} as const;
  for (const p of d.parts) for (const l of p.outline) for (const q of l) for (const h of [-p.t / 2, p.t / 2]) {
    const w = [0, 0, 0], [a, b] = pl[p.normal];
    w[ax[a]] = q[0]; w[ax[b]] = q[1]; w[ax[p.normal]] = p.offset + h;
    for (let i = 0; i < 3; i++) { lo[i] = Math.min(lo[i], w[i]); hi[i] = Math.max(hi[i], w[i]); }
  }
  return {w: hi[0] - lo[0], d: hi[1] - lo[1], h: hi[2] - lo[2]};
}

/* ---------- What a weight on the model can show ---------- */

/** A seat-centre load through a pad of radius padR (mm): the test a model gets, and its full-size counterpart. */
export const centreLoad = (N: number, padR: number): LoadCase[] => [{id: 'seat-center', basis: 'project', vertical: {N, at: 'center', inset: 0, pad: padR}, factor: 1, note: `${N.toFixed(0)} N at the seat centre through a ${(2 * padR).toFixed(0)} mm pad`}];

/**
 * Every check's utilisation in one strength result, keyed by what it is and how it fails (part names carry over
 * between sizes; a plate is one check per way of failing, so a seat bending flat is never weighed against a seat in
 * shear). expected: against the strength itself rather than the design value (buckling without its factor of 2).
 */
export function checkUtils(r: StrengthResult, expected = false): Map<string, {util: number; label: string}> {
  const out = new Map<string, {util: number; label: string}>(), k = expected ? DESIGN_SHARE : 1, kb = expected ? 1 / GAMMA_BUCKLING : 1;
  const put = (key: string, util: number, label: string) => { if (Number.isFinite(util) && util > (out.get(key)?.util ?? -1)) out.set(key, {util, label}); };
  for (const j of r.joints) for (const [mode, x] of Object.entries(j.demand)) {
    const cap = j.capacity[mode];
    if (cap) put(`joint|${j.type}|${j.between}|${mode}`, (x / cap) * k, `${j.between} joint: ${mode}`);
  }
  for (const p of r.plates) {
    for (const [mode, u] of Object.entries(p.modes)) put(`plate|${p.name}|${mode}`, u * k, `${p.name}: ${mode === 'in-plane' ? 'stress in its own plane' : mode}`);
    if (p.buckling > 0) put(`buckling|${p.name}`, p.buckling * kb, `${p.name}: buckling`);
  }
  for (const g of r.gates) if (g.name.startsWith('foot at') && g.margin && Number.isFinite(g.margin)) put(`foot|${(g.offenders ?? []).join(',')}`, k / g.margin, `foot of ${(g.offenders ?? []).join(', ')}: bearing`);
  return out;
}

/** Where a curve through (x, y) points reaches y = target, by straight lines between them and beyond the last two. */
export function crossing(xs: number[], ys: number[], target: number): number | null {
  for (let i = 0; i + 1 < xs.length; i++) {
    const [x0, x1, y0, y1] = [xs[i], xs[i + 1], ys[i], ys[i + 1]];
    if ((y0 - target) * (y1 - target) <= 0 && y1 !== y0) return x0 + ((target - y0) * (x1 - x0)) / (y1 - y0);
  }
  const n = xs.length;
  if (n >= 2 && target < ys[0] && ys[0] > 0) return (xs[0] * target) / ys[0];
  if (n >= 2 && ys[n - 1] > ys[n - 2]) return xs[n - 1] + ((target - ys[n - 1]) * (xs[n - 1] - xs[n - 2])) / (ys[n - 1] - ys[n - 2]);
  return null;
}

export interface TestCheck {
  key: string; label: string;
  /** The share of its expected strength the full-size stool uses this way under the stated load. */
  fullUtil: number;
  /** The model weight that makes the model use the same share of its strength this way (lb), and that ÷ the full-size load. */
  modelLb: number | null; share: number | null;
  /** A weight on the model can stand for the full-size load this way: under half the full load, and before the model breaks some other way. */
  testable: boolean;
}
export interface TestPlan {
  wood: string;
  /** The stated full-size load, lb. */
  fullLb: number;
  /** Pad to load the model through, mm across (the full-size pad ÷ 4). */
  padMm: number;
  /** The full-size stool's weakest point under the stated load (the check using most of its strength). */
  weakest: TestCheck | null;
  /** The check the test weight is for: the weakest point if the model can test it, else the weakest one it can. */
  governs: TestCheck | null;
  testLb: number | null;
  /** Where the model and the full-size stool are expected to break at the seat centre, and how. */
  modelBreaks: {lb: number; how: string} | null;
  fullBreaks: {lb: number; how: string} | null;
  /** Every matched check, closest to breaking at full size first. */
  checks: TestCheck[];
  /** Checks that matter at full size (at least half the weakest point's share) that the model cannot test. */
  untestable: TestCheck[];
  /** Largest departure from straight proportion over the load sweeps (0 = exactly linear). */
  nonlinearity: number;
}

const SWEEP = [1 / 32, 1 / 16, 1 / 8, 1 / 4, 1 / 2, 1];
/**
 * Past this share of the full load a weight on the model is not a scaled-down test: the model's material, not its
 * size, is carrying it (as for a plywood seat standing in for a solid seat bent across its grain).
 */
export const MAX_SHARE = 0.5;

/**
 * The model's test plan. Both stools are built at mean strength (the model in its plywood, with any calibration of
 * its machine; the full-size stool in its hardwood), each loaded at the seat centre through its pad (a sitter's
 * 200 mm disc or an object's 100 mm footprint, ÷4 for the model). The model is swept from 1/32 to 1× the full load
 * so each check's fair weight comes from its own curve, not from assuming proportion.
 */
export function testPlan(log: BuildLog, model: Design, brief: Brief, ctx: KitContext = {}): TestPlan {
  const W = brief.load.N, fullLb = W / LBF, padFull = brief.load.kind === 'seated-adult' ? 100 : 50, padModel = padFull / MODEL_SCALE;
  const wood = WOODS[woodOf(brief)].label;
  const base: TestPlan = {wood, fullLb, padMm: 2 * padModel, weakest: null, governs: null, testLb: null, modelBreaks: null, fullBreaks: null, checks: [], untestable: [], nonlinearity: 0};
  const mm = machineFor(brief), meanModel = buildDesign(replayBuild(log), {...mm, material: plyMean(plyFor(mm))}, {}, ctx);
  const full = fullSizeDesign(log, model, brief, ctx, 'mean').design;
  if (!full || meanModel.issues.some(i => i.level === 'error')) return base;
  const fu = checkUtils(strength(full, centreLoad(W, padFull), {envelope: false}), true), fu2 = checkUtils(strength(full, centreLoad(2 * W, padFull), {envelope: false}), true);
  const loads = SWEEP.map(s => s * W), curves = loads.map(N => checkUtils(strength(meanModel, centreLoad(N, padModel), {envelope: false}), true));
  let nonlinearity = 0;
  for (const [key, {util}] of fu) if (util > 0.01 && fu2.has(key)) nonlinearity = Math.max(nonlinearity, Math.abs(fu2.get(key)!.util / (2 * util) - 1));
  let modelBreaks: TestPlan['modelBreaks'] = null;
  const raw: Omit<TestCheck, 'testable'>[] = [];
  for (const key of new Set([...fu.keys(), ...curves[curves.length - 1].keys()])) {
    const ys = curves.map(c => c.get(key)?.util ?? 0), label = fu.get(key)?.label ?? curves[curves.length - 1].get(key)!.label;
    if (ys[ys.length - 1] > 0.01) {
      const r = ys.map((y, i) => y / loads[i]), last = r[r.length - 1];
      for (let i = 2; i < r.length; i++) nonlinearity = Math.max(nonlinearity, Math.abs(r[i] / last - 1));
      const brk = crossing(loads, ys, 1);
      if (brk !== null && (!modelBreaks || brk / LBF < modelBreaks.lb)) modelBreaks = {lb: brk / LBF, how: label};
    }
    const U = fu.get(key)?.util;
    if (U === undefined || U <= 1e-4) continue;
    const N = ys[ys.length - 1] > 1e-6 ? crossing(loads, ys, U) : null;
    raw.push({key, label, fullUtil: U, modelLb: N === null ? null : N / LBF, share: N === null ? null : N / W});
  }
  const checks: TestCheck[] = raw.sort((a, b) => b.fullUtil - a.fullUtil).map(c => ({...c, testable: c.share !== null && c.share <= MAX_SHARE && (modelBreaks === null || c.modelLb! <= modelBreaks.lb * 1.001)}));
  const weakest = checks[0] ?? null, governs = checks.find(c => c.testable) ?? null;
  const fullBreaks = weakest ? {lb: fullLb / weakest.fullUtil, how: weakest.label} : null;
  const untestable = weakest ? checks.filter(c => !c.testable && c.fullUtil >= 0.5 * weakest.fullUtil) : [];
  return {...base, weakest, governs, testLb: governs?.modelLb ?? null, modelBreaks, fullBreaks, checks, untestable, nonlinearity};
}

/** Note for the agent and the report: what was judged where. */
export const fullSizeNote = (brief: Brief) =>
  `This is a 1:4 test model, cut on the laser from 1/4 in plywood. Strength and stability are judged on the full-size stool it stands for (every length ×4, 1/2 in solid ${WOODS[woodOf(brief)].label} on the CNC router) under the full load, ${brief.load.label}; forces and sizes in those checks are full size (divide lengths by 4 for the model). Solid wood is strong along its grain and weak across it: a plate bent flat across its grain, or pulled across it at a slot, splits. The sheet, cutting and assembly checks are the model's own.`;
