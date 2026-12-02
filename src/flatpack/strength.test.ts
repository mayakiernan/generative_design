import {before, test} from 'node:test';
import assert from 'node:assert/strict';
import {groundSupport} from '../slots/stability.js';
import {ARCHETYPES} from './archetypes.js';
import {GOLDEN, machineFor} from './brief.js';
import {loadCases} from './loads.js';
import {MACHINES} from './machine.js';
import {material, toPanel} from './part.js';
import {contains, initKernel} from './region.js';
import {buildDesign, type Design, type Kit} from './sdk.js';
import {GRAVITY, buildModel, mechanisms, reactions, solve, support, type Model, type PointLoad} from './stiffness.js';
import {rigidCapRatio, strength} from './strength.js';
import type {V2} from '../slots/math.js';

before(async () => { await initKernel(); });

const laser = MACHINES['laser-6.35'];

/** A load spread over a disc on the seat top. */
function seatPad(m: Model, at: V2, N: number, r = 60): PointLoad[] {
  const seat = m.bodies.find(b => b.part.role === 'seat')!, top = seat.part.offset + seat.part.t / 2, mat = material(seat.part), pts: V2[] = [];
  for (let x = -r; x <= r; x += r / 4) for (let y = -r; y <= r; y += r / 4) if (x * x + y * y <= r * r && contains(mat, [at[0] + x, at[1] + y])) pts.push([at[0] + x, at[1] + y]);
  return pts.map(p => ({body: seat.idx, p: [p[0], p[1], top], f: [0, 0, -N / pts.length]}));
}

const footSums = (m: Model, sol: ReturnType<typeof solve>) => {
  const out = new Map<number, number>();
  for (const r of reactions(m, sol)) { const f = m.contacts[r.contact].foot; out.set(f, (out.get(f) ?? 0) + r.fz); }
  return out;
};

/** Three point feet: a long upright with a V foot at each end, a short one with a V foot at its far end. */
const pointyTripod = (fp: Kit) => {
  const {shape: s, t} = fp, H = 280;
  const long = fp.plate('long', {plane: 'xz', at: 60, outline: s.poly([[-170, 0], [-150, 40], [150, 40], [170, 0], [120, H], [-120, H]]), role: 'support', grain: 1});
  const short = fp.plate('short', {plane: 'yz', at: 0, outline: s.poly([[-170, 0], [-150, 40], [60 + t / 2, 40], [60 + t / 2, H], [-140, H]]), role: 'support', grain: 1});
  const seat = fp.plate('seat', {plane: 'xy', at: H - t / 2, outline: s.circle(150, 0, 0, 72), role: 'seat'});
  fp.tab(short, long, {tabs: 2});
  fp.tab(long, seat, {tabs: 2});
  fp.tab(short, seat, {tabs: 1});
};

test('equilibrium: loads, weight and floor reactions balance on every reference stool, any number of feet', () => {
  for (const [name, {build}] of Object.entries(ARCHETYPES)) for (const brief of [GOLDEN.artDecoLaser, GOLDEN.seatedLaser]) {
    const s = strength(buildDesign(build, machineFor(brief)), loadCases(brief));
    assert.ok(s.guards.equilibrium < 1e-6, `${name}: residual ${s.guards.equilibrium}`);
    assert.ok(s.feet.length >= 1);
  }
});

test('feet are found, not assumed: 3, 2, 4, 1 and 5', () => {
  const want: Record<string, number> = {tripodT: 3, trestleTusk: 2, eggCrateStool: 4, pedestalBase: 1, fiveFootAsym: 5};
  for (const [name, n] of Object.entries(want)) assert.equal(buildModel(buildDesign(ARCHETYPES[name].build, laser)).feet.length, n, name);
});

test('determinate: three point feet carry the closed-form statics, whatever the joint stiffness', () => {
  const d = buildDesign(pointyTripod, laser);
  assert.deepEqual(d.issues.filter(i => i.level === 'error').map(i => i.text), []);
  const results: number[][] = [];
  for (const k of [0.3, 1, 3]) {
    const m = buildModel(d, {jointScale: {'through-tab': k, 'seat-capture': k}});
    assert.equal(m.feet.length, 3);
    assert.ok(m.feet.every(f => f.kind === 'point'), 'V feet are points');
    const loads = seatPad(m, [10, -5], 500);
    const sol = solve(m, loads);
    assert.ok(sol.ok, sol.reason);
    // Closed form: R1 + R2 + R3 = P, Σ R x = Σ P x, Σ R y = Σ P y.
    let P = 0, Px = 0, Py = 0;
    for (const b of m.bodies) { const w = b.mass * GRAVITY; P += w; Px += w * b.c[0]; Py += w * b.c[1]; }
    for (const l of loads) { P -= l.f[2]; Px -= l.f[2] * l.p[0]; Py -= l.f[2] * l.p[1]; }
    const f = m.feet, A = [[1, 1, 1], f.map(x => x.center[0]), f.map(x => x.center[1])], rhs = [P, Px, Py];
    const det = (M: number[][]) => M[0][0] * (M[1][1] * M[2][2] - M[1][2] * M[2][1]) - M[0][1] * (M[1][0] * M[2][2] - M[1][2] * M[2][0]) + M[0][2] * (M[1][0] * M[2][1] - M[1][1] * M[2][0]);
    const D = det(A), sums = footSums(m, sol);
    const R = [0, 1, 2].map(c => det(A.map((row, i) => row.map((v, j) => (j === c ? rhs[i] : v)))) / D);
    f.forEach((ft, i) => assert.ok(Math.abs(sums.get(ft.id)! - R[i]) < 1e-6 * P, `foot ${i}: ${sums.get(ft.id)} vs ${R[i]}`));
    results.push(f.map(ft => sums.get(ft.id)!));
  }
  assert.ok(results.every(r => r.every((v, i) => Math.abs(v - results[0][i]) < 1e-6 * 500)), 'independent of joint stiffness');
});

test('rigid cap: with a very stiff frame, foot reactions match the hand calculation for any number of feet', () => {
  for (const name of ['tripodT', 'eggCrateStool', 'fiveFootAsym', 'trestleTusk']) {
    const d = buildDesign(ARCHETYPES[name].build, laser);
    const stiff = Object.fromEntries(['cross-lap', 'through-tab', 'seat-capture', 'tusk-tenon'].map(k => [k, 1e4]));
    const m = buildModel(d, {jointScale: stiff});
    const seat = m.bodies.find(b => b.part.role === 'seat')!;
    const loads = seatPad(m, [seat.c[0], seat.c[1]], 300);
    const sol = solve(m, loads);
    assert.ok(sol.ok, `${name}: ${sol.reason}`);
    const r = rigidCapRatio(m, sol, loads);
    assert.ok(r !== null && r < 1.01, `${name}: ratio ${r}`);
  }
});

test('symmetry: the egg-crate under a centred load bears equally on mirrored feet', () => {
  const d = buildDesign(ARCHETYPES.eggCrateStool.build, laser);
  const m = buildModel(d), sol = solve(m, seatPad(m, [0, 0], 400, 80));
  assert.ok(sol.ok);
  const sums = footSums(m, sol);
  const at = (x: number, y: number) => m.feet.find(f => Math.abs(f.center[0] - x) < 5 && Math.abs(f.center[1] - y) < 5)!;
  const right = m.feet.find(f => f.center[0] > 50)!, left = at(-right.center[0], right.center[1]);
  const front = m.feet.find(f => f.center[1] > 50)!, back = at(front.center[0], -front.center[1]);
  assert.ok(Math.abs(sums.get(right.id)! - sums.get(left.id)!) < 1e-6 * 400, 'x mirror');
  assert.ok(Math.abs(sums.get(front.id)! - sums.get(back.id)!) < 1e-6 * 400, 'y mirror');
});

/** The trestle without its upright web: every joint in the frame hinges about y. */
const trestleNoWeb = (fp: Kit) => {
  const {shape: s, t} = fp, H = 300, X = 115, Ry = 140, Zs = 70;
  const leg = s.profile([[Ry, 0], [Ry, 16], [Ry - 70, 50], [Ry - 80, H]]);
  const legA = fp.plate('upright-left', {plane: 'yz', at: -X, outline: leg, role: 'support', grain: 1});
  const legB = fp.plate('upright-right', {plane: 'yz', at: X, outline: leg, role: 'support', grain: 1});
  const stretcher = fp.plate('stretcher', {plane: 'xy', at: Zs, outline: s.rect(-X - t / 2, -35, X + t / 2, 35), role: 'stretcher', grain: 0});
  const seat = fp.plate('seat', {plane: 'xy', at: H - t / 2, outline: s.roundedBox(2 * X + 90, 2 * (Ry - 80) + 60, 40), role: 'seat'});
  fp.tusk(stretcher, legA); fp.tusk(stretcher, legB);
  fp.tab(legA, seat, {tabs: 2}); fp.tab(legB, seat, {tabs: 2});
};

test('mechanisms: without its web the trestle racks; with it, it does not', () => {
  const pushes = (d: Design) => { const m = buildModel(d), seat = m.bodies.find(b => b.part.role === 'seat')!; return [[{body: seat.idx, p: [0, 0, 300] as [number, number, number], f: [100, 0, 0] as [number, number, number]}]]; };
  const bare = buildDesign(trestleNoWeb, laser);
  assert.deepEqual(bare.issues.filter(i => i.level === 'error'), []);
  const mb = mechanisms(bare, pushes(bare));
  assert.ok(mb.modes.length >= 1 && mb.modes.some(x => x.driven), 'a driven fold');
  assert.ok(mb.modes.some(x => x.hinges.some(h => h.axis === 'y')), 'named: hinges about y');
  assert.ok(mb.modes[0].text.length > 20);
  const full = buildDesign(ARCHETYPES.trestleTusk.build, laser);
  assert.equal(mechanisms(full, pushes(full)).modes.length, 0, 'the web braces it');
  const s = strength(bare, loadCases(GOLDEN.artDecoLaser));
  assert.ok(s.gates.some(g => g.name === 'folds' && !g.passed), 'reported as a failing gate');
});

test('uplift: a growing push unloads the feet it comes from first, and tips where the rigid calculation says', () => {
  const d = buildDesign(ARCHETYPES.eggCrateStool.build, laser);
  const stiff = Object.fromEntries(['cross-lap', 'through-tab', 'seat-capture', 'tusk-tenon'].map(k => [k, 100]));
  const m = buildModel(d, {jointScale: stiff});
  const seat = m.bodies.find(b => b.part.role === 'seat')!, top = seat.part.offset + seat.part.t / 2;
  // Tipping force from the existing slot engine's ground support, toward its weakest edge.
  const gs = groundSupport(d.parts.filter(p => p.role !== 'wedge').map(p => toPanel(p, 'exact')));
  const a = gs.hull[gs.tipEdge], b = gs.hull[(gs.tipEdge + 1) % gs.hull.length], l = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const dir: V2 = [(b[1] - a[1]) / l, -(b[0] - a[0]) / l];
  const W = support(m).mass * GRAVITY, h = top;
  const expected = (W * gs.margin) / h;
  const push = (F: number): PointLoad[] => [{body: seat.idx, p: [seat.c[0], seat.c[1], top], f: [F * dir[0], F * dir[1], 0]}];
  let lo = 0, hi = expected * 3;
  for (let k = 0; k < 40; k++) { const mid = (lo + hi) / 2; if (solve(m, push(mid)).ok) lo = mid; else hi = mid; }
  assert.ok(Math.abs(lo - expected) / expected < 0.05, `tips at ${lo.toFixed(2)} N, rigid ${expected.toFixed(2)} N`);
  // Below that, the windward feet carry less as the push grows.
  const windward = m.feet.filter(f => (f.center[0] - gs.com[0]) * dir[0] + (f.center[1] - gs.com[1]) * dir[1] < 0);
  const at = (F: number) => { const s = solve(m, push(F)); const sums = footSums(m, s); return windward.reduce((t, f) => t + (sums.get(f.id) ?? 0), 0); };
  assert.ok(at(0.2 * expected) > at(0.6 * expected) && at(0.6 * expected) > at(0.9 * expected), 'windward feet unload');
});

test('golden (c): a seated adult on 1/4 in plywood fails every reference stool on physics, with reasons', () => {
  const brief = GOLDEN.seatedLaser;
  for (const [name, {build}] of Object.entries(ARCHETYPES)) {
    const s = strength(buildDesign(build, machineFor(brief)), loadCases(brief));
    assert.equal(s.ok, false, name);
    const physics = s.gates.filter(g => !g.passed && g.level !== 'warn' && !['model equilibrium', 'could not settle'].includes(g.name));
    assert.ok(physics.length > 0 && physics.every(g => (g.detail ?? '').length > 0), `${name} has a physical reason`);
    // Not only invented joint capacities: a check that rests on plywood values or geometry fails too.
    assert.ok(physics.some(g => g.calibrated), `${name} fails a check that does not rest on joint estimates`);
    assert.equal(s.estimated, true, 'joints are uncalibrated');
  }
});

test('golden (a): a reference stool meets the 15 lb art deco brief on the laser, end to end', () => {
  const brief = GOLDEN.artDecoLaser;
  const d = buildDesign(ARCHETYPES.pedestalBase.build, machineFor(brief));
  assert.deepEqual(d.issues.filter(i => i.level === 'error'), []);
  const s = strength(d, loadCases(brief));
  assert.equal(s.ok, true, s.gates.filter(g => !g.passed).map(g => `${g.name}: ${g.detail}`).join('; '));
  assert.equal(s.estimated, true, 'an estimated pass until joints are calibrated');
});

test('worst cases are labelled by the run that sets them: a tie goes to the estimated stiffness', () => {
  const brief = GOLDEN.seatedLaser;
  const s = strength(buildDesign(ARCHETYPES.pedestalBase.build, machineFor(brief)), loadCases(brief));
  const base = s.joints.filter(j => j.between.startsWith('base–'));
  assert.ok(base.length === 2);
  for (const j of base) {
    assert.equal(j.critical, 'hinge moment');
    assert.match(j.worstUnder, /joints as estimated/, 'the same moment at every stiffness is not caused by the ×3 run');
    assert.ok(Math.abs(j.demandNoStiffer['hinge moment'] - j.demand['hinge moment']) < 1e-3 * j.demand['hinge moment']);
  }
  assert.ok(s.gates.filter(g => g.name.startsWith('joint base–')).every(g => !g.passed && !g.dependsOnStiffness && g.level === 'error'));
});

test('a joint that fails only when joints are assumed stiffer is reported as resting on the stiffness guess', () => {
  const brief = GOLDEN.seatedLaser, d = buildDesign(ARCHETYPES.trestleTusk.build, machineFor(brief));
  const first = strength(d, loadCases(brief));
  const pick = first.joints.flatMap(j => Object.keys(j.demand).map(k => ({j, k}))).find(({j, k}) => j.demand[k] > 1.05 * (j.demandNoStiffer[k] ?? Infinity));
  assert.ok(pick, 'some joint demand grows when its type is stiffened');
  // Put this mode's capacity between its demand at the estimated stiffness (or softer) and its demand when stiffer.
  const joint = d.joints.find(x => x.id === pick.j.id)!;
  for (const c of joint.capacity) c.value = c.mode === pick.k ? (pick.j.demand[pick.k] + pick.j.demandNoStiffer[pick.k]) / 2 : 1e9;
  const second = strength(d, loadCases(brief));
  const g = second.gates.find(x => x.name === `joint ${pick.j.between} (${pick.j.type}): ${pick.k}`)!;
  assert.equal(g.passed, false);
  assert.equal(g.dependsOnStiffness, true);
  assert.equal(g.level, 'warn', 'not a plain failure');
  assert.match(g.detail ?? '', /depends on the stiffness guess/);
  // The same joint with its capacity below even the estimated-stiffness demand is a plain failure.
  for (const c of joint.capacity) if (c.mode === pick.k) c.value = pick.j.demandNoStiffer[pick.k] * 0.5;
  const third = strength(d, loadCases(brief)).gates.find(x => x.name === g.name)!;
  assert.equal(third.dependsOnStiffness, undefined);
  assert.equal(third.level, 'error');
});
