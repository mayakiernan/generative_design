import {before, test} from 'node:test';
import assert from 'node:assert/strict';
import {initKernel, rectRegion} from '../flatpack/region.js';
import {PLY} from '../flatpack/machine.js';
import {build, defaultLayout, seatShapePoints, THICKNESS, type Inputs, type Layout, type Pt} from './engine.js';
import {hardwoodStock, layup, plywoodAt, plywoodStock, stockOf, WOOD_IDS} from './materials.js';
import {planeStress, seatGrillage, strength, type StrengthOpts} from './solver.js';

before(async () => { await initKernel(); });

test('seat grid: a strip resting on two lines matches beam theory, and reactions add up', () => {
  const t = 6, P = 400;
  const r = rectRegion(-150, -50, 150, 50);
  // Nodes sit at cell centres (x = ±5, ±15, … ±145); rest the strip on the columns at x = ±135.
  const sup = [{part: 1, test: ([x]: [number, number]) => Math.abs(x + 135) < 1}, {part: 2, test: ([x]: [number, number]) => Math.abs(x - 135) < 1}];
  const loads = [{at: [0, 0] as [number, number], radius: 60, N: P}];
  const s = seatGrillage(r, t, sup, loads, 10);
  assert.ok(s.ok);
  const R = s.reactions.reduce((a, x) => a + x.R, 0);
  assert.ok(Math.abs(R - P) < 1e-6 * P, `reactions ${R}`);
  const row = s.pts.map((q, k) => ({q, s: s.sigma[k]})).filter(o => Math.abs(o.q[1] - 5) < 1);
  const left = row.find(o => Math.abs(o.q[0] + 5) < 1)!.s, right = row.find(o => Math.abs(o.q[0] - 5) < 1)!.s;
  assert.ok(Math.abs(left - right) / right < 0.02, 'symmetric');
  const xs = [-55, -45, -35, -25, -15, -5, 5, 15, 25, 35, 45, 55], each = P / xs.length, Rl = P / 2;
  const M = Rl * (5 + 135) - xs.filter(x => x < 5).reduce((a, x) => a + each * (5 - x), 0);
  const expect = (6 * M) / (100 * t * t);
  assert.ok(Math.abs(right - expect) / expect < 0.12, `σ ${right.toFixed(1)} vs ${expect.toFixed(1)}`);
});

test('seat grid: with an isotropic twisting stiffness it matches plate theory (simply supported square, uniform load)', () => {
  const a = 400, t = 19, P = 4000, h = 10, edge = a / 2 - h / 2, E = 8000;
  const s = seatGrillage(rectRegion(-a / 2, -a / 2, a / 2, a / 2), t, [{part: 1, test: ([x, y]) => Math.abs(Math.abs(x) - edge) < 0.5 || Math.abs(Math.abs(y) - edge) < 0.5}],
    [{at: [0, 0], radius: 1e4, N: P}], h, {Ex: E, Ey: E, G: E / 2, fx: 1, fy: 1}, false);
  const centre = Math.max(...s.pts.map((p, k) => (Math.hypot(p[0], p[1]) < h ? s.sigma[k] : 0)));
  const coeff = (centre * t * t) / 6 / P; // M / (q a²), Poisson's ratio 0: 0.0368
  assert.ok(Math.abs(coeff / 0.0368 - 1) < 0.06, `M coefficient ${coeff.toFixed(4)}`);
});

test('seat grid: supports only push; one that would pull lets go, and the rest still carry the load', () => {
  // A strip over three lines with the load in the right-hand span: as a continuous strip the left line pulls down.
  const r = rectRegion(-150, -50, 150, 50), P = 300;
  const sup = [-95, 5, 95].map((x0, i) => ({part: i + 1, test: ([x]: [number, number]) => Math.abs(x - x0) < 1}));
  const both = seatGrillage(r, 12, sup, [{at: [55, 0], radius: 30, N: P}], 10, undefined, false);
  assert.ok(both.reactions.filter(x => x.part === 1).reduce((a, x) => a + x.R, 0) < -1, 'two-way supports pull down on the far line');
  const press = seatGrillage(r, 12, sup, [{at: [55, 0], radius: 30, N: P}], 10);
  assert.ok(press.ok && press.released > 0 && !press.tipsOff);
  assert.ok(press.reactions.every(x => x.R > -1e-6 * P), 'no support pulls');
  assert.ok(Math.abs(press.reactions.reduce((a, x) => a + x.R, 0) - P) < 1e-6 * P);
  // Past the last line it would tip off: reported, with finite numbers.
  const off = seatGrillage(r, 12, sup.slice(0, 2), [{at: [130, 0], radius: 15, N: P}], 10);
  assert.ok(off.tipsOff && !off.ok);
  assert.ok(off.reactions.every(x => Number.isFinite(x.R) && Math.abs(x.R) < 10 * P));
});

test('triangle mesh: a cantilever matches beam theory', () => {
  const t = 6, L = 300, d = 40, F = 50;
  const s = planeStress(rectRegion(0, 0, L, d), t, ([u]) => u < 0.5, [{at: [L, d / 2], F: [0, -F]}], 4);
  assert.ok(s.ok);
  assert.equal(s.pieces, 1);
  assert.ok(Math.abs(s.reactions[1] - F) < 1e-6 * F, `reaction ${s.reactions[1]}`);
  const x = 100, expect = (6 * F * (L - x)) / (t * d * d);
  const got = Math.max(...s.pts.map((q, k) => (Math.abs(q[0] - x) < 2.1 && (q[1] < 0.1 || q[1] > d - 0.1) ? s.vm[k] : 0)));
  assert.ok(Math.abs(got - expect) / expect < 0.2, `σ ${got.toFixed(2)} vs ${expect.toFixed(2)}`);
});

test('triangle mesh: a load spread along an edge gives the same answer on a finer mesh; a point load does not', () => {
  // A post standing on the floor, loaded down on its top edge over 40 mm.
  const post = rectRegion(-60, 0, 60, 400), top = (h: number, spread?: number) => {
    const s = planeStress(post, 18, ([, z]) => z < 0.5, [{at: [0, 400], F: [0, -2000], ...(spread ? {spread} : {})}], h);
    return Math.max(...s.vm);
  };
  const spreadRatio = top(6, 40) / top(3, 40), pointRatio = top(6) / top(3);
  assert.ok(Math.abs(spreadRatio - 1) < 0.25, `spread load: ${spreadRatio.toFixed(2)}`);
  assert.ok(pointRatio < 0.75, `a point load grows as the mesh refines: ${pointRatio.toFixed(2)}`);
});

test('triangle mesh: a neck thinner than the grid splits the mesh into pieces', () => {
  const r = [[[0, 0], [60, 0], [60, 100], [32, 100], [32, 130], [60, 130], [60, 200], [0, 200], [0, 130], [28, 130], [28, 100], [0, 100]]] as [number, number][][];
  const s = planeStress(r, 6, ([, z]) => z < 0.5, [{at: [30, 200], F: [0, -10]}], 6);
  assert.ok(s.pieces > 1);
});

// ---------------------------------------------------------------- materials

test('plywood figures: the handbook rows at 6.5 and 12 mm, smooth between, never stronger than the nearest row', () => {
  for (const [t, row] of [[6.5, PLY['6.5']], [12, PLY['12']]] as const) {
    const p = plywoodAt(t);
    assert.deepEqual([p.fm, p.fc, p.ft, p.Em], [row.fm, row.fc, row.ft, row.Em]);
  }
  // Layup shares follow the handbook trend between its rows (along-grain bending stiffness 12 mm / 6.5 mm = 0.842).
  assert.ok(Math.abs(layup(9).bendAlong / layup(5).bendAlong - 10719 / 12737) < 0.01);
  let prev = plywoodAt(6.5);
  for (let t = 7; t <= 24; t += 0.5) {
    const p = plywoodAt(t);
    assert.ok(p.fm[0] <= prev.fm[0] + 1e-9 && p.Em[0] <= prev.Em[0] + 1e-9, `along the grain does not rise at ${t}`);
    assert.ok(p.fm[1] >= prev.fm[1] - 1e-9 && p.fm[1] <= PLY['12'].fm[1] + 1e-9, `across the grain rises to the 12 mm row at ${t}`);
    prev = p;
  }
  assert.ok(plywoodAt(18).derived && !plywoodAt(9).derived);
  // Thin three-ply loses most of its strength across the grain.
  assert.ok(plywoodAt(4).fm[1] < 0.5 * PLY['6.5'].fm[1]);
  const presets = [...THICKNESS.plywood.map(x => stockOf({material: 'plywood', tMm: x.mm})), ...THICKNESS.hardwood.map(x => stockOf({material: 'hardwood', tMm: x.mm}))];
  assert.equal(new Set(presets.map(s => s.label)).size, presets.length);
  for (const s of presets) for (const v of [...s.bend, ...s.comp, ...s.tens, ...s.Em, s.shear, s.G]) assert.ok(Number.isFinite(v) && v > 0);
});

test('hardwood figures: strong along the grain, weak across it, by species', () => {
  for (const id of WOOD_IDS) {
    const s = hardwoodStock(id, 19.05);
    assert.ok(s.bend[0] > 8 * s.bend[1], `${id}: bending along ${s.bend[0].toFixed(1)}, across ${s.bend[1].toFixed(1)}`);
    assert.ok(s.Em[0] > 5 * s.Em[1]);
  }
  assert.ok(hardwoodStock('black-cherry', 19).bend[0] < hardwoodStock('white-oak', 19).bend[0]);
  // Plywood is far more even.
  const p = plywoodStock(18);
  assert.ok(p.bend[0] < 2 * p.bend[1]);
});

// ---------------------------------------------------------------- whole stools

const circle = (r: number, n = 72): Pt[] => Array.from({length: n}, (_, k) => [r * Math.cos((2 * Math.PI * k) / n), r * Math.sin((2 * Math.PI * k) / n)]);
const arch = (w: number, h: number): Pt[] => {
  const r = w / 2, pts: Pt[] = [[-r, 0], [r, 0], [r, h - r]];
  for (let k = 1; k < 24; k++) { const a = (Math.PI * k) / 24; pts.push([r * Math.cos(a), h - r + r * Math.sin(a)]); }
  pts.push([-r, h - r]);
  return pts;
};
const slab = (w: number, h: number): Pt[] => [[-w / 2, 0], [w / 2, 0], [w / 2, h], [-w / 2, h]];
const thin: Inputs = {sheetW: 24, sheetH: 48, tMm: 6, kerfMm: 0.2, fitMm: 0, heightIn: 17, structure: 'parallel', seat: circle(7), leg: arch(9, 17)};
const full: Inputs = {sheetW: 48, sheetH: 96, tMm: 18, kerfMm: 0.2, fitMm: 0, heightIn: 17, fullSize: true, structure: 'parallel', material: 'plywood', seat: seatShapePoints({kind: 'circle', size: 14, radius: 0}), leg: slab(10, 16.25)};
const W = 240 * 4.44822;
const check = (inp: Inputs, tweak: (l: Layout) => Layout = l => l, o: Partial<StrengthOpts> = {}) => {
  const b = build(inp, tweak(defaultLayout(inp)));
  return {b, r: strength(b, {weightN: W, stock: stockOf(inp), ...o})};
};
const caseOf = (r: ReturnType<typeof strength>, id: 'sit' | 'push') => r.cases.find(c => c.id === id)!;
const top = (r: ReturnType<typeof strength>, id: 'sit' | 'push', mode: string) => Math.max(0, ...caseOf(r, id).hotspots.filter(h => h.mode === mode).map(h => h.util));

test('a whole stool: sitting and pushed, quickly, with the sitter\'s weight reaching the legs', () => {
  const t0 = performance.now();
  const {b, r} = check(thin);
  const ms = performance.now() - t0;
  assert.deepEqual(r.cases.map(c => c.id), ['sit', 'push']);
  for (const c of r.cases) { assert.ok(c.worst > 0); assert.ok(c.heats.length >= 3); }
  assert.ok(ms < 8000, `${ms.toFixed(0)} ms`);
  // A parallel stool pushed across its legs bends them sideways and loads the tabs and the crossbar joints.
  const push = caseOf(r, 'push');
  assert.ok(push.hotspots.some(h => ['sideways bending', 'tab bending', 'crossbar joint'].includes(h.mode)));
  assert.ok(b.parts.some(p => p.role === 'stretcher'));
  // Crossed: a push is in-plane for one of the two panes, so nothing bends sideways.
  const ci: Inputs = {...thin, structure: 'crossed'};
  const rc = check(ci, l => l, {cases: ['push']}).r;
  assert.ok(!rc.cases[0].hotspots.some(h => h.mode === 'sideways bending' || h.mode === 'tab bending'));
});

test('thickness and material change the answer', () => {
  const seatAt = (inp: Inputs) => caseOf(check(inp, l => ({...l, tusk: true})).r, 'sit').perPart.find(p => p.mode === 'seat bending')!.util;
  const ply = THICKNESS.plywood.map(x => seatAt({...full, tMm: x.mm}));
  assert.ok(ply[0] > 2 * ply[1] && ply[1] > 1.5 * ply[2], `plywood seats ${ply.map(u => u.toFixed(2)).join(', ')}`);
  const oak = THICKNESS.hardwood.map(x => seatAt({...full, material: 'hardwood', tMm: x.mm}));
  assert.ok(oak[0] > oak[1] && oak[1] > oak[2], `oak seats ${oak.map(u => u.toFixed(2)).join(', ')}`);
  assert.ok(seatAt({...full, material: 'hardwood', species: 'black-cherry', tMm: 19.05}) > seatAt({...full, material: 'hardwood', species: 'white-oak', tMm: 19.05}));
});

test('hardwood: the seat spans with its grain, and a part turned across the grain is much weaker', () => {
  const hw: Inputs = {...full, material: 'hardwood', tMm: 19.05};
  const {b} = check(hw);
  assert.equal(b.parts[0].grain, b.parts[1].normal === 'x' ? 0 : 1);
  assert.equal(b.parts.find(p => p.role === 'stretcher')!.grain, 0);
  assert.equal(build(full, defaultLayout(full)).parts[0].grain, 'any');
  const seat = (o: Partial<StrengthOpts>) => caseOf(check(hw, l => ({...l, tusk: true}), o).r, 'sit').perPart[0].util;
  assert.ok(seat({across: [0]}) > 3 * seat({}), 'seat across the grain');
  const legs = b.parts.filter(p => p.role === 'leg').map(p => p.id);
  const sway = (o: Partial<StrengthOpts>) => caseOf(check(hw, l => ({...l, tusk: true}), o).r, 'push').perPart.filter(p => legs.includes(p.part)).reduce((a, p) => Math.max(a, p.util), 0);
  assert.ok(sway({across: legs}) > 3 * sway({}), 'legs across the grain');
  assert.ok(check(hw, l => l, {across: legs}).r.notes.some(n => n.includes('grain turned across')));
});

test('results hold still as the mesh is refined', () => {
  const sq: Inputs = {...full, seat: seatShapePoints({kind: 'square', size: 18, radius: 1})};
  const a = check(sq, l => l, {mesh: {seat: 10, plane: 6}}).r, c = check(sq, l => l, {mesh: {seat: 5, plane: 3}}).r;
  for (const id of ['sit', 'push'] as const) {
    const x = caseOf(a, id).worst, y = caseOf(c, id).worst;
    assert.ok(Math.abs(x / y - 1) < 0.15, `${id}: ${x.toFixed(2)} vs ${y.toFixed(2)}`);
  }
  // No upright reports a stress spike from the seat resting on it.
  for (const r of [a, c]) assert.ok(caseOf(r, 'sit').perPart.filter(p => p.mode !== 'seat bending').every(p => p.util < 0.2));
});

test('pushed sideways: a narrow base tips, a wide one does not', () => {
  const narrow = caseOf(check(full, l => ({...l, spread: 7})).r, 'push'), wide = caseOf(check(full, l => ({...l, spread: 11})).r, 'push');
  assert.ok(narrow.tips && narrow.hotspots.some(h => h.mode === 'tipping' && h.util > 1.1));
  assert.ok(!wide.tips);
  assert.ok(!caseOf(check(full, l => ({...l, spread: 7})).r, 'sit').tips);
});

test('pushed sideways: a crossbar holds the legs, keyed tenons hold it far better than flush ones', () => {
  const none = check(full, l => ({...l, stretcher: {...l.stretcher, on: false}})).r;
  const flush = check(full, l => ({...l, tusk: false})).r, keyed = check(full, l => ({...l, tusk: true})).r;
  const legSway = (r: ReturnType<typeof strength>) => Math.max(top(r, 'push', 'sideways bending'), top(r, 'push', 'tab bending'));
  assert.ok(legSway(keyed) < 0.6 * legSway(none), `legs: ${legSway(keyed).toFixed(2)} with a crossbar, ${legSway(none).toFixed(2)} without`);
  assert.ok(top(flush, 'push', 'crossbar joint') > 2 * top(keyed, 'push', 'crossbar joint'));
});

test('pushed sideways: the push loads the downwind leg, so it is nearer buckling than when just sitting', () => {
  const {r} = check(thin, l => ({...l, stretcher: {...l.stretcher, on: false}}));
  assert.ok(top(r, 'push', 'buckling') > 1.5 * top(r, 'sit', 'buckling'));
});

test('a part that comes apart, or is too thin for the mesh, is reported instead of checked', () => {
  const waisted = (neck: number): Pt[] => [[-5, 0], [5, 0], [5, 1.5], [neck / 2, 3.75], [neck / 2, 4.25], [5, 6.5], [5, 16.25], [-5, 16.25], [-5, 6.5], [-neck / 2, 4.25], [-neck / 2, 3.75], [-5, 1.5]];
  const {r} = check({...full, structure: 'crossed', leg: waisted(0.75)});
  assert.ok(r.blocked && /Leg A/.test(r.blocked), r.blocked);
  assert.equal(r.cases.length, 0);
  assert.ok(!r.notes.some(n => /\d{4,}×/.test(n)));
});

test('asymmetrical supports follow rotated leg poses for sitting, pushing, and tipping', () => {
  const inp: Inputs = {...full, structure: 'asymmetrical',
    seat: [[-9, -9], [9, -9], [9, 9], [-9, 9]],
    leg: [[-2.75, 0], [2.75, 0], [2.75, 16.25], [-2.75, 16.25]],
    asymmetrical: {count: 3, identical: true, profiles: [],
      lines: [[[-2, -5], [2, -5]], [[-5.5, 0], [-3.2, 4]], [[3.5, 4], [5.4, 0.4]]]}};
  const b = build(inp, defaultLayout(inp));
  const r = strength(b, {weightN: 750});
  assert.equal(r.blocked, undefined);
  const sit = caseOf(r, 'sit'), push = caseOf(r, 'push');
  assert.ok(!sit.notes.some(note => note.includes('carries none') || note.includes('did not settle')), sit.notes.join(' '));
  for (const leg of b.parts.filter(part => part.legPose)) {
    assert.ok(sit.heats.find(heat => heat.part === leg.id)?.util.some(u => Number.isFinite(u) && u > 0));
    assert.ok(push.heats.find(heat => heat.part === leg.id)?.util.some(u => Number.isFinite(u) && u > 0));
  }
  assert.ok(push.hotspots.some(h => h.mode === 'tipping' && h.text.includes('least stable direction')));
});

test('custom crossbar checks retain the cut legs and exclude flush and keyed bars from load paths', () => {
  const inp: Inputs = {...full, tMm: 19.05, seat: slab(18, 18),
    connector: {mode: 'custom', line: [[-1, 7], [1, 7.5]], outline: [[-5, -1.5], [5, -1.5], [5, 1.5], [-5, 1.5]]}};
  for (const tusk of [false, true]) {
    const b = build(inp, {...defaultLayout(inp), spread: 8, cy: 9, tusk});
    const bar = b.parts.find(p => p.role === 'stretcher')!;
    assert.ok(bar.connectorFrame);
    assert.equal(b.joints.filter(j => j.a === bar.id && j.kind === (tusk ? 'tusk' : 'tenon')).length, 2);
    const parts = b.parts.filter(p => p.role === 'seat' || p.role === 'leg');
    const opts: StrengthOpts = {weightN: 800};
    const limited = strength(b, opts);
    const withoutBar = strength({...b, parts, joints: b.joints.filter(j => j.a !== bar.id)}, opts);
    assert.equal(limited.blocked, undefined);
    assert.equal(limited.seatAndLegsOnly, true);
    assert.equal(limited.cases.length, 2);
    assert.deepEqual(limited.cases, withoutBar.cases);
  }
});
