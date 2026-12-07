/**
 * Strength and stability of a built design under a brief's load cases.
 *
 *   loads      each case becomes concrete loads on the seat top: at its centre, at 16 points round the seat inset
 *              from its edge (the worst wins), or a push at the seat's top edge in 8 directions with the vertical
 *              load on. A push is reduced to the force that just tips the stool; if even the case's floor tips it,
 *              that is a stability failure.
 *   envelope   every load runs with joint stiffnesses as estimated, and with each joint type ×0.3 and ×3, since
 *              they are not calibrated; demands are the worst over all of these.
 *   gates      nothing free to move; no fold (mechanism) any load drives; settles; does not tip or slide; every
 *              joint's demand within its capacity; every plate section and upright within its strength; and two
 *              guards on the model itself (equilibrium, and floor reactions against a rigid-body hand calculation).
 *
 * Joint capacities and stiffnesses are UNCALIBRATED until coupons are tested, and gates that rest on them say so.
 */
import type {V2, V3} from '../slots/math.js';
import type {Gate} from './gates.js';
import type {Joint} from './joints.js';
import type {LoadCase} from './loads.js';
import {bearingStrength, calibrated, plyFor, type JointTypeId} from './machine.js';
import {edgeOf} from './joints.js';
import {material} from './part.js';
import {checkPlate, preparePlate} from './plates.js';
import {area, contains, offset, outers} from './region.js';
import type {Design} from './sdk.js';
import {GRAVITY, MU, actions, buildModel, hullMargin, mechanisms, reactions, residual, solve, support, tipForce, type Foot, type Mechanism, type Model, type PointLoad, type Solution} from './stiffness.js';

export interface CaseRun {id: LoadCase['id']; note: string; detail: string; tipped: boolean; slid: boolean; unstable: boolean}
export interface JointResult {
  id: number; type: JointTypeId; between: string;
  /** Worst demand per mode over every run. */
  demand: Record<string, number>;
  /** Worst demand per mode over the runs that make no joint stiffer than estimated (as estimated, and ×0.3). */
  demandNoStiffer: Record<string, number>;
  capacity: Record<string, number>; margin: number; critical: string;
  /** Load and stiffness run that set the critical demand ('as estimated' when that run is within 1% of the worst). */
  worstUnder: string;
}
/** flat: the worst section is governed by bending flatwise or twisting (stresses that go with thickness squared). */
export interface PlateResult {name: string; util: number; where: string; buckling: number; flat: boolean; /** Worst utilisation in each way of failing, over every run. */ modes: Record<string, number>}

export interface StrengthResult {
  ok: boolean;
  /** True when the verdict leans on uncalibrated joint numbers. */
  estimated: boolean;
  gates: Gate[];
  feet: Foot[];
  mechanisms: Mechanism[];
  free: string[];
  cases: CaseRun[];
  joints: JointResult[];
  plates: PlateResult[];
  guards: {equilibrium: number; rigidCap: number | null};
  notes: string[];
  ms: number;
}

const DIRS: V2[] = Array.from({length: 8}, (_, k) => [Math.cos((k * Math.PI) / 4), Math.sin((k * Math.PI) / 4)] as V2);

interface Seat {body: number; top: number; center: V2; outline: V2[]; name: string}

/** The seat: the largest part marked 'seat' (else the highest horizontal plate). */
function seatOf(d: Design, m: Model): Seat | null {
  const flat = m.bodies.filter(b => b.part.normal === 'z');
  const seats = flat.filter(b => b.part.role === 'seat');
  const pick = (seats.length ? seats : flat).sort((a, b) => (seats.length ? b.area - a.area : b.part.offset - a.part.offset))[0];
  if (!pick) return null;
  const mat = material(pick.part), out = outers(mat).sort((a, b) => area([b]) - area([a]))[0];
  return {body: pick.idx, top: pick.part.offset + pick.part.t / 2, center: [pick.c[0], pick.c[1]], outline: out, name: pick.part.name};
}

function ringPoints(outline: V2[], inset: number, n: number): V2[] {
  const ring = outers(offset([outline], -inset, 'Round'))[0] ?? outline;
  const segs = ring.map((a, i) => [a, ring[(i + 1) % ring.length]] as [V2, V2]), lens = segs.map(([a, b]) => Math.hypot(b[0] - a[0], b[1] - a[1]));
  const total = lens.reduce((s, l) => s + l, 0), out: V2[] = [];
  for (let k = 0; k < n; k++) {
    let s = (total * k) / n, i = 0;
    while (i < segs.length - 1 && s > lens[i]) { s -= lens[i]; i++; }
    const [a, b] = segs[i], f = lens[i] ? s / lens[i] : 0;
    out.push([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]);
  }
  return out;
}

const m0 = (m: Model, b: number) => m.bodies[b].part;

/** Demands on a joint from its springs' forces in one solution. */
function jointDemand(j: Joint, m: Model, sol: Solution): Record<string, number> {
  const v = new Map<string, number>();
  m.springs.forEach((s, si) => { if (s.src.kind === 'joint' && s.src.joint === j.id) v.set(s.src.dof, (v.get(s.src.dof) ?? 0) + sol.force[si]); });
  const F = (a: string) => v.get(`t${a}`) ?? 0, M = (a: string) => v.get(`r${a}`) ?? 0;
  if (j.type === 'cross-lap') return {'side bearing': Math.max(Math.abs(F(j.nH)), Math.abs(F(j.nG))), 'slit-bottom bearing': Math.abs(F(j.l)), 'hinge moment': Math.abs(M(j.l)) / 1000};
  const sIns = Math.sign(j.insertion[{x: 0, y: 1, z: 2}[j.nH]]) || 1;
  const along = F(j.nH), press = j.type === 'tusk-tenon' ? Math.max(0, along * sIns) : Math.abs(along);
  const out: Record<string, number> = {'shoulder bearing': press, 'tab shear': Math.hypot(F(j.nG), F(j.l)), 'tab bearing': Math.abs(F(j.nG)), 'hinge moment': Math.abs(M(j.l)) / 1000};
  if (j.type === 'tusk-tenon') { const pull = Math.max(0, -along * sIns); out['tusk shear-out'] = pull; out['wedge crush'] = pull; }
  return out;
}

/** `envelope: false` runs only the estimated joint stiffness (quick, for search); the report always runs it. */
export function strength(d: Design, cases: LoadCase[], opts: {envelope?: boolean} = {}): StrengthResult {
  const t0 = performance.now();
  const gates: Gate[] = [], notes: string[] = [], runs: CaseRun[] = [];
  // Calibrated only when the sheet was measured and every joint capacity the design leans on came from test cuts.
  const cal = calibrated(d.machine) && d.joints.every(j => j.capacity.every(c => c.source === 'coupon')), ply = plyFor(d.machine);
  const base = buildModel(d);
  const seat = seatOf(d, base);
  const sup = support(base);
  const W = sup.mass * GRAVITY;
  const empty = (why: string): StrengthResult => ({ok: false, estimated: !cal, gates: [{stage: 'strength', name: 'model', passed: false, detail: why, calibrated: true}], feet: base.feet, mechanisms: [], free: [], cases: [], joints: [], plates: [], guards: {equilibrium: 0, rigidCap: null}, notes: [why], ms: performance.now() - t0});
  if (!seat) return empty('no horizontal plate to load: a stool needs a seat');
  if (!base.contacts.length) return empty('nothing touches the floor (z = 0)');
  if (d.parts.some(p => p.role === 'wedge')) notes.push('Wedges are left out of the joint model; each tusk tenon is treated as locked against withdrawal, with the wedge checked in crushing and the tenon end in shear-out.');

  // Concrete loads for every case. Each entry: the loads, which case, and a label.
  const jobs: {loads: PointLoad[]; cas: LoadCase; label: string; push?: {dir: V2; F: number; floor: number}}[] = [];
  const at = (q: V2): V3 => [q[0], q[1], seat.top];
  // A seat load comes through a pad, not a point: EN 1728's 200 mm disc for a sitter, a 100 mm footprint for an object.
  const seatMat = material(m0(base, seat.body));
  const pad = (q: V2, N: number, r: number, label: string): PointLoad[] => {
    const pts: V2[] = [];
    for (let x = -r; x <= r + 1e-9; x += r / 4) for (let y = -r; y <= r + 1e-9; y += r / 4) if (x * x + y * y <= r * r + 1e-9 && contains(seatMat, [q[0] + x, q[1] + y])) pts.push([q[0] + x, q[1] + y]);
    if (!pts.length) pts.push(q);
    return pts.map(p => ({body: seat.body, p: at(p), f: [0, 0, -N / pts.length] as V3, label}));
  };
  for (const c of cases) {
    const padR = c.vertical.pad ?? (c.basis === 'project' ? 50 : 100);
    const Vc = pad(seat.center, c.vertical.N, padR, 'seat');
    if (c.push) {
      const comb: V2 = [(sup.com[0] * W + seat.center[0] * c.vertical.N) / (W + c.vertical.N), (sup.com[1] * W + seat.center[1] * c.vertical.N) / (W + c.vertical.N)];
      let worstTip = Infinity, tippedAtFloor = false;
      for (const dir of DIRS) {
        const tip = tipForce(sup.hull, comb, W + c.vertical.N, seat.top, dir);
        worstTip = Math.min(worstTip, tip);
        if (tip < c.push.floorN) { tippedAtFloor = true; continue; }
        const F = Math.min(c.push.N, tip * 0.97);
        if (F <= 0) continue;
        // The push acts at the middle of the seat edge facing it: the edge's furthest extent along dir, centred
        // across it (a straight edge has vertices only at its ends), so it does not also twist the stool.
        const proj = (q: V2) => (q[0] - seat.center[0]) * dir[0] + (q[1] - seat.center[1]) * dir[1];
        const side = (q: V2) => -(q[0] - seat.center[0]) * dir[1] + (q[1] - seat.center[1]) * dir[0];
        const far = Math.max(...seat.outline.map(proj)), front = seat.outline.filter(q => proj(q) > far - 0.5).map(side);
        const across = (Math.min(...front) + Math.max(...front)) / 2;
        const edge: V2 = [seat.center[0] + far * dir[0] - across * dir[1], seat.center[1] + far * dir[1] + across * dir[0]];
        jobs.push({loads: [...Vc, {body: seat.body, p: at(edge), f: [F * dir[0], F * dir[1], 0], label: 'push'}], cas: c, label: `${F.toFixed(0)} N push toward (${dir[0].toFixed(2)}, ${dir[1].toFixed(2)})`, push: {dir, F, floor: c.push.floorN}});
      }
      runs.push({id: c.id, note: c.note, detail: Number.isFinite(worstTip) ? `tips at ${worstTip.toFixed(0)} N in its weakest direction (with ${c.vertical.N.toFixed(0)} N on the seat)` : 'cannot tip', tipped: tippedAtFloor, slid: false, unstable: false});
      if (tippedAtFloor) gates.push({stage: 'stability', name: `${c.id}: tips`, passed: false, value: worstTip, limit: c.push.floorN, units: 'N', margin: worstTip / c.push.floorN, detail: `a ${c.push.floorN} N push at the seat edge tips it over (it tips at ${worstTip.toFixed(0)} N); widen the footprint or lower the seat`, calibrated: true});
      continue;
    }
    const pts = c.vertical.at === 'center' ? [seat.center] : ringPoints(seat.outline, c.vertical.inset, 16);
    let tipped = false, worst = Infinity;
    for (const q0 of pts) {
      // Tipping and structure use the same load: the pad, clipped to the seat, about its own centre.
      const pl = pad(q0, c.vertical.N, padR, 'seat'), q: V2 = [pl.reduce((s2, l) => s2 + l.p[0], 0) / pl.length, pl.reduce((s2, l) => s2 + l.p[1], 0) / pl.length];
      const comb: V2 = [(sup.com[0] * W + q[0] * c.vertical.N) / (W + c.vertical.N), (sup.com[1] * W + q[1] * c.vertical.N) / (W + c.vertical.N)];
      const mg = hullMargin(sup.hull, comb);
      worst = Math.min(worst, mg);
      if (mg <= 0) { tipped = true; continue; }
      jobs.push({loads: pl, cas: c, label: `${c.vertical.N.toFixed(0)} N at (${q[0].toFixed(0)}, ${q[1].toFixed(0)})`});
    }
    runs.push({id: c.id, note: c.note, detail: tipped ? `tips: the load ${c.vertical.at === 'center' ? 'at the centre' : `${c.vertical.inset} mm in from the edge`} falls ${(-worst).toFixed(0)} mm outside the feet` : `the combined centre of mass stays ${worst.toFixed(0)} mm inside the feet`, tipped, slid: false, unstable: false});
    if (tipped) gates.push({stage: 'stability', name: `${c.id}: tips`, passed: false, value: -worst, limit: 0, units: 'mm', margin: Math.max(0, 1 + worst / 50), detail: `with ${c.vertical.N.toFixed(0)} N ${c.vertical.at === 'center' ? 'on the seat centre' : `${c.vertical.inset} mm in from the seat edge`}, the weight falls outside the feet; the seat overhangs its footprint`, calibrated: true});
  }

  // Mechanisms first: a stool that can fold has no meaningful forces.
  const mech = mechanisms(d, jobs.map(j => j.loads));
  if (mech.free.length) {
    gates.push({stage: 'strength', name: 'free parts', passed: false, offenders: mech.free.slice(0, 8), detail: `${mech.free.join(', ')} can move with nothing holding them; join them to the rest`, calibrated: true});
    return {...empty('free parts'), gates: [...gates], free: mech.free, cases: runs, feet: base.feet};
  }
  for (const mo of mech.modes) gates.push({stage: 'strength', name: 'folds', passed: !mo.driven, level: mo.driven ? 'error' : 'warn', offenders: mo.parts.slice(0, 8), detail: mo.driven ? `${mo.text}; the loads drive it, so it would rack or fold. Add a plate or joint that crosses that line at 90°` : `${mo.text}; no load case drives it, but a knock would`, calibrated: true});
  const folds = mech.modes.some(m => m.driven);

  // Stiffness envelope.
  const types = [...new Set(d.joints.map(j => j.type))];
  const variants: {scale: Partial<Record<JointTypeId, number>>; label: string}[] = [{scale: {}, label: 'as estimated'}];
  if (opts.envelope !== false) for (const ty of types) for (const k of [0.3, 3]) variants.push({scale: {[ty]: k}, label: `${ty} ×${k}`});
  const footLoad = new Map<number, number>();
  // For each joint mode: the worst over every run, the worst in the as-estimated run, and the worst over runs that
  // stiffen no joint type. Labels prefer the as-estimated run when it is within 1% of the worst (a tie, not a cause).
  const worstAll = new Map<string, {x: number; at: string}>(), worstEst = new Map<string, {x: number; at: string}>(), worstSoft = new Map<string, number>();
  const plateModes = new Map<number, Record<string, number>>();
  const demand = new Map<number, Record<string, number>>(), plateWorst = new Map<number, {util: number; where: string; flat: boolean}>(), plateEst = new Map<number, {util: number; where: string}>(), buckle = new Map<number, number>();
  let maxResidual = 0, unsettled = 0, unstable = 0, slides = 0, rigidCap: number | null = null;
  const failedAt: string[] = [], tipsBelowFloor = new Set<string>();
  const preps = new Map(base.bodies.map(b => [b.idx, preparePlate(b.part, d.joints, b.mass * GRAVITY)]));
  if (!folds) for (const v of variants) {
    const m = v.label === 'as estimated' ? base : buildModel(d, {jointScale: v.scale});
    for (const job0 of jobs) {
      let job = job0, sol = solve(m, job.loads);
      // A flexible stool tips a little before a rigid one would. EN reduces the push to the force that just holds,
      // so find it (never below the case's floor) instead of calling the stool unstable.
      const pu = job0.push;
      if (!sol.ok && pu) {
        const withF = (F: number) => ({...job0, loads: job0.loads.map(l => (l.label === 'push' ? {...l, f: [F * pu.dir[0], F * pu.dir[1], 0] as V3} : l)), label: `${F.toFixed(0)} N push toward (${pu.dir[0].toFixed(2)}, ${pu.dir[1].toFixed(2)}) (reduced: it tips beyond)`});
        let lo = pu.floor, hi = pu.F, best: {job: typeof job0; sol: Solution} | null = null;
        const atFloor = solve(m, withF(lo).loads);
        if (atFloor.ok) {
          best = {job: withF(lo), sol: atFloor};
          for (let k = 0; k < 6; k++) { const mid = (lo + hi) / 2, sj = withF(mid), r = solve(m, sj.loads); if (r.ok) { lo = mid; best = {job: sj, sol: r}; } else hi = mid; }
          job = best.job; sol = best.sol;
        } else if (lo > 0) {
          tipsBelowFloor.add(`${job0.cas.id} toward (${pu.dir[0].toFixed(2)}, ${pu.dir[1].toFixed(2)}) with joints ${v.label}`);
          continue;
        }
      }
      if (!sol.ok) {
        if (sol.reason === 'unstable') unstable++; else unsettled++;
        if (failedAt.length < 8) failedAt.push(`${job.cas.id}, ${job.label}, joints ${v.label}${sol.loose?.length ? `: ${sol.loose.join(', ')} left with nothing pressing on it` : ''}: ${sol.reason}`);
        continue;
      }
      const res = residual(m, sol, job.loads);
      maxResidual = Math.max(maxResidual, (res.force + res.moment / 1000) / Math.max(1, res.scale));
      const R = reactions(m, sol), Vt = R.reduce((s, r) => s + r.fz, 0);
      const perFoot = new Map<number, number>();
      for (const r of R) { const f = m.contacts[r.contact].foot; perFoot.set(f, (perFoot.get(f) ?? 0) + r.fz); }
      for (const [f, v2] of perFoot) footLoad.set(f, Math.max(footLoad.get(f) ?? 0, v2));
      const Ht = Math.hypot(R.reduce((s, r) => s + r.fx, 0), R.reduce((s, r) => s + r.fy, 0));
      if (Ht > MU * Vt + 1e-6) slides++;
      for (const j of d.joints) {
        const dm = jointDemand(j, m, sol), prev = demand.get(j.id) ?? {};
        const at = `${job.cas.id}, ${job.label}, joints ${v.label}`, stiffer = Object.values(v.scale).some(x => (x ?? 1) > 1);
        for (const [k, x] of Object.entries(dm)) {
          const key = `${j.id}:${k}`;
          if (x > (prev[k] ?? 0)) prev[k] = x;
          if (x > (worstAll.get(key)?.x ?? -1)) worstAll.set(key, {x, at});
          if (v.label === 'as estimated' && x > (worstEst.get(key)?.x ?? -1)) worstEst.set(key, {x, at});
          if (!stiffer) worstSoft.set(key, Math.max(worstSoft.get(key) ?? 0, x));
        }
        demand.set(j.id, prev);
      }
      const acts = actions(m, sol);
      for (const b of m.bodies) {
        const mine = acts.filter(a => a.body === b.idx).map(a => ({p: a.p, f: a.f, mo: a.mo}));
        for (const l of job.loads) if (l.body === b.idx) mine.push({p: l.p, f: l.f, mo: l.m ?? [0, 0, 0]});
        const r = checkPlate(preps.get(b.idx)!, mine, ply);
        const where = r.worst ? `${r.worst.mode} where its ${r.worst.cut === 'a' ? 'first' : 'second'} drawing coordinate is ${r.worst.at.toFixed(0)} mm: ${r.worst.detail} (${job.cas.id}, ${job.label}, joints ${v.label})` : '';
        if (r.worst && r.worst.util > (plateWorst.get(b.idx)?.util ?? -1)) plateWorst.set(b.idx, {util: r.worst.util, where, flat: r.worst.flat});
        if (r.worst && v.label === 'as estimated' && r.worst.util > (plateEst.get(b.idx)?.util ?? -1)) plateEst.set(b.idx, {util: r.worst.util, where});
        buckle.set(b.idx, Math.max(buckle.get(b.idx) ?? 0, r.buckling));
        const pm = plateModes.get(b.idx) ?? {};
        for (const [k, u] of Object.entries(r.modes)) pm[k] = Math.max(pm[k] ?? 0, u);
        plateModes.set(b.idx, pm);
      }
      // Guard: floor reactions against a rigid-body hand calculation, for the plain centre load.
      if (v.label === 'as estimated' && job.cas.vertical.at === 'center' && !job.cas.push && rigidCap === null) rigidCap = rigidCapRatio(m, sol, job.loads);
    }
  }

  if (!folds) {
    if (tipsBelowFloor.size) gates.push({stage: 'stability', name: 'tips under the minimum push', passed: false, value: tipsBelowFloor.size, offenders: [...tipsBelowFloor].slice(0, 8), detail: `allowing for how much its joints give, it tips under less than the case's minimum push (${[...tipsBelowFloor][0]})`, calibrated: cal});
    if (unstable) gates.push({stage: 'stability', name: 'unstable', passed: false, value: unstable, offenders: failedAt.filter(f => f.endsWith('unstable')).slice(0, 8), detail: `${unstable} load position(s) cannot be held without a joint pulling: a part levers off its tabs or the stool rocks (${failedAt.find(f => f.endsWith('unstable')) ?? ''}). Tabs hold nothing against lifting, so keep loads over the supports or lock the part`, calibrated: !types.length || cal});
    if (unsettled) gates.push({stage: 'strength', name: 'could not settle', passed: false, value: unsettled, offenders: failedAt.filter(f => f.endsWith('no-settle')).slice(0, 8), detail: `the contact solver did not settle for ${unsettled} load position(s) (${failedAt.find(f => f.endsWith('no-settle')) ?? ''})`, calibrated: true});
    if (slides) notes.push(`Under ${slides} load(s) the sideways push is more than floor friction (μ ${MU}) can hold, so it would slide before it tipped; test rigs stop the feet, as this model does.`);
    gates.push({stage: 'strength', name: 'model equilibrium', passed: maxResidual < 1e-6, value: maxResidual, limit: 1e-6, detail: 'loads, weight and floor reactions balance', calibrated: true});
    if (rigidCap !== null) gates.push({stage: 'strength', name: 'floor reactions vs hand calculation', passed: rigidCap <= 5, level: rigidCap > 5 ? 'error' : 'warn', value: rigidCap, limit: 2, detail: rigidCap <= 2 ? `the largest foot reaction is within ${rigidCap.toFixed(2)}× of a rigid-stool hand calculation` : `the largest foot reaction differs ${rigidCap.toFixed(1)}× from a rigid-stool hand calculation${rigidCap > 5 ? '; the model is suspect here' : ' (flexible joints share load unevenly)'}`, calibrated: true});
  }

  if (!folds) {
    // Feet bear on the floor through their edge: crushing, if the foot is small.
    for (const f of base.feet) {
      if (f.kind === 'face') continue;
      // A foot bears on the floor through an edge of its plate, vertically: along or across that plate's grain.
      const fcd = Math.min(...f.bodies.map(b => bearingStrength(ply, edgeOf(base.bodies[b].part, 'z'))));
      const load = footLoad.get(f.id) ?? 0, t = Math.max(...f.bodies.map(b => base.bodies[b].part.t));
      const cap = fcd * t * Math.max(t, f.extent);
      if (load <= 0) continue;
      gates.push({stage: 'strength', name: `foot at (${f.center[0].toFixed(0)}, ${f.center[1].toFixed(0)}): bearing`, passed: load <= cap, value: load, limit: cap, units: 'N', margin: cap / load, offenders: f.bodies.map(b => base.bodies[b].part.name), detail: `${load.toFixed(0)} N through ${Math.max(t, f.extent).toFixed(0)} × ${t.toFixed(1)} mm of edge (${f.kind} foot) against ${cap.toFixed(0)} N${load > cap ? '; the edge would crush: lengthen the foot' : ''}`, calibrated: true});
    }
  }

  const name = new Map(d.parts.map(p => [p.id, p.name]));
  const joints: JointResult[] = d.joints.map(j => {
    const dm = demand.get(j.id) ?? {}, cap = Object.fromEntries(j.capacity.map(c => [c.mode, c.value]));
    let margin = Infinity, critical = '';
    for (const [k, x] of Object.entries(dm)) if (cap[k] !== undefined && x > 1e-9) { const mg = cap[k] / x; if (mg < margin) { margin = mg; critical = k; } }
    const key = `${j.id}:${critical}`, all = worstAll.get(key), est = worstEst.get(key);
    const worstUnder = est && all && est.x >= 0.99 * all.x ? est.at : all?.at ?? '';
    const demandNoStiffer = Object.fromEntries(Object.keys(dm).map(k => [k, worstSoft.get(`${j.id}:${k}`) ?? 0]));
    return {id: j.id, type: j.type, between: `${name.get(j.host)}–${name.get(j.guest)}`, demand: dm, demandNoStiffer, capacity: cap, margin, critical, worstUnder};
  });
  if (!folds) for (const j of joints) if (j.critical) {
    const unit = j.critical === 'hinge moment' ? 'N·m' : 'N', dp = j.critical === 'hinge moment' ? 2 : 0;
    const x = j.demand[j.critical], cap = j.capacity[j.critical], soft = j.demandNoStiffer[j.critical] ?? x;
    // A failure that appears only when a joint type is assumed 3× stiffer than estimated, with its capacity left at
    // the estimate: a stiffer joint is usually also stronger, so this is reported as resting on the stiffness guess.
    const guess = x > cap && soft <= cap;
    const fix = j.critical === 'hinge moment' ? '; it leans on a slot joint to stop turning, which slot joints barely do' : '; enlarge or add tabs, or spread the load';
    gates.push({
      stage: 'strength', name: `joint ${j.between} (${j.type}): ${j.critical}`, passed: j.margin >= 1, level: guess ? 'warn' : 'error', dependsOnStiffness: guess || undefined,
      value: x, limit: cap, units: unit, margin: j.margin, offenders: [j.between],
      detail: guess
        ? `depends on the stiffness guess: ${x.toFixed(dp)} ${unit} against ${cap.toFixed(dp)} ${unit} only if joints are stiffer than estimated (worst under ${j.worstUnder}); at the estimated stiffness or softer it carries at most ${soft.toFixed(dp)} ${unit}`
        : `${x.toFixed(dp)} ${unit} against ${cap.toFixed(dp)} ${unit} (worst under ${j.worstUnder})${j.margin < 1 ? fix : ''}`,
      calibrated: cal,
    });
  }
  const plates: PlateResult[] = base.bodies.map(b => {
    const all = plateWorst.get(b.idx), est = plateEst.get(b.idx);
    return {name: b.part.name, util: all?.util ?? 0, where: (est && all && est.util >= 0.99 * all.util ? est : all)?.where ?? '', buckling: buckle.get(b.idx) ?? 0, flat: all?.flat ?? false, modes: plateModes.get(b.idx) ?? {}};
  });
  if (!folds) for (const p of plates) {
    gates.push({stage: 'strength', name: `plate ${p.name}: stress`, passed: p.util <= 1, value: p.util, limit: 1, margin: p.util ? 1 / p.util : Infinity, offenders: [p.name], detail: p.where || 'unloaded', calibrated: true});
    if (p.buckling > 0) gates.push({stage: 'strength', name: `plate ${p.name}: buckling`, passed: p.buckling <= 1, value: p.buckling, limit: 1, margin: 1 / p.buckling, offenders: [p.name], detail: `compression at ${(p.buckling * 100).toFixed(0)}% of its buckling stress ÷ ${2}`, calibrated: true});
  }
  const ok = gates.every(g => g.passed || g.level === 'warn');
  return {ok, estimated: !cal, gates, feet: base.feet, mechanisms: mech.modes, free: [], cases: runs, joints, plates, guards: {equilibrium: maxResidual, rigidCap}, notes, ms: performance.now() - t0};
}

/**
 * Rigid-stool hand calculation of floor reactions with equal contact springs: vertical displacement w = w0 + a·x + b·y,
 * solved from the three equilibrium equations. Returns max(model/hand, hand/model) of the largest foot reaction, or
 * null if the hand calculation would need a contact to pull.
 */
export function rigidCapRatio(m: Model, sol: Solution, loads: PointLoad[]): number | null {
  const used = new Set<number>();
  m.springs.forEach(s => { if (s.src.kind === 'floor' && s.src.axis === 'z') used.add(s.src.contact); });
  const pts = [...used].map(ci => m.contacts[ci]);
  if (pts.length < 3) return null;
  let P = 0, Px = 0, Py = 0;
  for (const b of m.bodies) { const w = b.mass * GRAVITY; P += w; Px += w * b.c[0]; Py += w * b.c[1]; }
  for (const l of loads) { P += -l.f[2]; Px += -l.f[2] * l.p[0]; Py += -l.f[2] * l.p[1]; }
  const n = pts.length, cx = pts.reduce((s, c) => s + c.p[0], 0) / n, cy = pts.reduce((s, c) => s + c.p[1], 0) / n;
  let Sxx = 0, Syy = 0, Sxy = 0;
  for (const c of pts) { const x = c.p[0] - cx, y = c.p[1] - cy; Sxx += x * x; Syy += y * y; Sxy += x * y; }
  const mx = Px - P * cx, my = Py - P * cy, det = Sxx * Syy - Sxy * Sxy;
  if (Math.abs(det) < 1e-9) return null;
  const a = (mx * Syy - my * Sxy) / det, b = (my * Sxx - mx * Sxy) / det, w0 = P / n;
  const hand = new Map<number, number>(), model = new Map<number, number>();
  for (const c of pts) {
    const r = w0 + a * (c.p[0] - cx) + b * (c.p[1] - cy);
    if (r < -1e-6 * P) return null;
    hand.set(c.foot, (hand.get(c.foot) ?? 0) + r);
  }
  for (const r of reactions(m, sol)) { const c = m.contacts[r.contact]; if (used.has(r.contact)) model.set(c.foot, (model.get(c.foot) ?? 0) + r.fz); }
  const hMax = Math.max(...hand.values()), mMax = Math.max(...model.values());
  if (hMax <= 0 || mMax <= 0) return null;
  return Math.max(hMax / mMax, mMax / hMax);
}
