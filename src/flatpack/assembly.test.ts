import {before, test} from 'node:test';
import assert from 'node:assert/strict';
import {ARCHETYPES} from './archetypes.js';
import {assemblyGates, assemblyShifts, closure, explodeShifts, planAssembly, type Relation} from './assembly.js';
import {MACHINES} from './machine.js';
import {machinability} from './machinability.js';
import * as shape from './ornament.js';
import {initKernel} from './region.js';
import {buildDesign, type Kit} from './sdk.js';

before(async () => { await initKernel(); });

const laser = MACHINES['laser-6.35'];

for (const machine of Object.values(MACHINES)) {
  test(`every reference stool goes together and stays locked (${machine.id})`, () => {
    for (const [name, {build}] of Object.entries(ARCHETYPES)) {
      const d = buildDesign(build, machine), plan = planAssembly(d), gates = assemblyGates(d, plan);
      assert.ok(plan.ok, `${name}: ${plan.locked.map(l => l.join(',')).join(';')}`);
      assert.equal(plan.steps.length, d.parts.length - plan.steps.filter(s => s.parts.length > 1).reduce((t, s) => t + s.parts.length - 1, 0), `${name}: every part placed once`);
      assert.deepEqual(gates.filter(g => !g.passed).map(g => g.detail), [], name);
      assert.ok(plan.loose.every(l => l.hold === 'seated'), `${name}: only lifting off`);
    }
  });
}

/** Two crossed pairs: each pair cross-laps upright, and each pair tabs sideways into the other pair. No single part can
 * come out, but either pair slides away from the other as a unit. */
const twoPairs = (fp: Kit) => {
  const {shape: s, t} = fp;
  const A = fp.plate('a', {plane: 'yz', at: -60, outline: s.rect(-80, 0, 80, 200), role: 'support'});
  const B = fp.plate('b', {plane: 'xz', at: 0, outline: s.rect(-140, 0, 60 + t / 2, 200), role: 'support'});
  const D = fp.plate('d', {plane: 'yz', at: 60, outline: s.rect(-80, 0, 80, 200), role: 'support'});
  const C = fp.plate('c', {plane: 'xz', at: 40, outline: s.rect(-60 - t / 2, 0, 140, 200), role: 'support'});
  fp.crossLap(A, B);
  fp.crossLap(D, C);
  fp.tab(B, D, {tabs: 2});
  fp.tab(C, A, {tabs: 2});
};

test('a structure no single part can leave is built from units moved in together', () => {
  const d = buildDesign(twoPairs, laser);
  assert.deepEqual(d.issues.filter(i => i.level === 'error').map(i => i.text), []);
  const plan = planAssembly(d);
  assert.ok(plan.ok);
  const group = plan.steps.find(s => s.parts.length >= 2);
  assert.ok(group, 'a group move');
  assert.equal(group!.parts.length, 2);
  assert.match(group!.text, /the unit of/);
});

test('a cycle of three joints sliding three different ways is locked: no cut splits it', () => {
  const x = [1, 0, 0] as [number, number, number], y = [0, 1, 0] as [number, number, number], z = [0, 0, 1] as [number, number, number];
  const n = (v: [number, number, number]) => v.map(c => -c || 0) as [number, number, number];
  const rels: Relation[] = [
    {a: 0, b: 1, free: [z]}, {a: 1, b: 0, free: [n(z)]},
    {a: 1, b: 2, free: [y]}, {a: 2, b: 1, free: [n(y)]},
    {a: 2, b: 0, free: [x]}, {a: 0, b: 2, free: [n(x)]},
  ];
  const all = new Set([0, 1, 2]);
  for (const seed of all) for (const d of [x, n(x), y, n(y), z, n(z)]) assert.equal(closure(all, rels, seed, d).size, 3);
});

test('trestle: the wedges drop in from above once the frame is together, and the stool ends up locked', () => {
  const d = buildDesign(ARCHETYPES.trestleTusk.build, laser), plan = planAssembly(d);
  const wedges = new Set(d.parts.filter(p => p.role === 'wedge').map(p => p.id));
  const idx = (pred: (s: typeof plan.steps[number]) => boolean) => plan.steps.findIndex(pred);
  const wedgeSteps = plan.steps.map((s, i) => (s.parts.some(p => wedges.has(p)) ? i : -1)).filter(i => i >= 0);
  const frame = plan.steps.map((s, i) => (s.parts.some(p => d.parts[p].role === 'support' || d.parts[p].role === 'stretcher') ? i : -1)).filter(i => i >= 0);
  assert.equal(wedgeSteps.length, 2);
  assert.ok(Math.min(...wedgeSteps) > Math.max(...frame), 'wedges after the frame');
  for (const i of wedgeSteps) assert.deepEqual(plan.steps[i].travel, [0, 0, -1]);
  const seat = idx(s => s.parts.some(p => d.parts[p].role === 'seat'));
  assert.ok(seat > Math.max(...wedgeSteps), 'the seat covers the wedges, so it goes on after them');
  assert.ok(assemblyGates(d, plan).every(g => g.passed));
});

test('a wedge that goes in sideways leaves its tenon not locked (friction-only)', () => {
  const d = buildDesign((fp: Kit) => {
    const post = fp.plate('post', {plane: 'yz', at: 0, outline: shape.rect(-60, 0, 60, 200), role: 'support'});
    const rail = fp.plate('rail', {plane: 'xz', at: 0, outline: shape.rect(-200, 60, fp.t / 2, 140), role: 'stretcher'});
    fp.tusk(rail, post);
  }, laser);
  const gates = assemblyGates(d, planAssembly(d));
  const g = gates.find(x => x.name.startsWith('not locked (friction-only)'));
  assert.ok(g && !g.passed, gates.map(x => x.name).join('; '));
  assert.match(g!.detail ?? '', /wedge/);
});

test('machinability: a sunburst with 4 mm rays is too narrow for a 6.35 mm bit, fine on the laser', () => {
  const seatWith = (fp: Kit) => {
    const seat = fp.plate('seat', {plane: 'xy', at: 200, outline: shape.circle(150), role: 'seat'});
    // Rays about 4 mm wide: 24 rays filling a third of their slots at radius ~30–110 mm.
    fp.cutOut(seat, shape.sunburst({r0: 40, r1: 110, rays: 24, fill: 0.2, taper: 0}));
  };
  const router = {...MACHINES['cnc-12.7'], bitDiameter: 6.35, kerf: 6.35};
  const r = machinability(buildDesign(seatWith, router));
  assert.ok(r.offenders.length >= 24, `${r.offenders.length} offenders`);
  assert.ok(r.gates.some(g => !g.passed));
  const l = machinability(buildDesign(seatWith, laser));
  assert.equal(l.offenders.length, 0);
});

test('the assembly guide carries the parts, the cut sheet and every step', async () => {
  const {assemblyGuide, cutSheet} = await import('./export.js');
  const {nestDesign} = await import('./feasibility.js');
  const d = buildDesign(ARCHETYPES.trestleTusk.build, laser), plan = planAssembly(d);
  const n = nestDesign(d, {w: 609.6, h: 609.6});
  assert.ok(n.fits);
  const html = assemblyGuide({title: 'Test trestle', design: d, sheet: cutSheet(d, n), steps: plan.steps, verdict: 'holds its loads (estimated)'});
  for (const s of plan.steps) assert.ok(html.includes(s.text.replace(/&/g, '&amp;')), s.text);
  for (const p of d.parts) assert.ok(html.includes(p.name));
  assert.match(html, /<svg[\s\S]*id="cut"/);
});

test('the exploded view follows the plan: each part backs out the way it goes in, past what it joins', () => {
  const D = 50;
  const at = explodeShifts([
    {parts: [1], travel: [0, 0, -1], onto: [], text: ''},
    {parts: [2], travel: [0, 0, -1], onto: [1], text: ''},
    {parts: [3], travel: [0, 0, -2], onto: [1, 2], text: ''},
    {parts: [4, 5], travel: [1, 0, 0], onto: [3], text: ''},
  ], D);
  assert.deepEqual(at[1], [0, 0, 0], 'the first part stays put');
  assert.deepEqual(at[2], [0, 0, D], 'dropped in from above, so lifted back out');
  assert.deepEqual(at[3], [0, 0, 2 * D], 'from the part it joins that moved furthest that way');
  assert.deepEqual(at[4], [-D, 0, 2 * D]);
  assert.deepEqual(at[5], at[4], 'a unit moves together');
  // On a real stool every part is placed, and no two parts are left on top of each other.
  const d = buildDesign(ARCHETYPES.trestleTusk.build, laser), shifts = assemblyShifts(d, D), plan = planAssembly(d);
  assert.equal(Object.keys(shifts).length, d.parts.length);
  for (const s of plan.steps.slice(1)) for (const p of s.parts) assert.ok(Math.hypot(...shifts[p]) >= D - 1e-9, `${d.parts.find(x => x.id === p)!.name} moves`);
});
