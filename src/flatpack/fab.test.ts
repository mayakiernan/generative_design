import {before, test} from 'node:test';
import assert from 'node:assert/strict';
import {ARCHETYPES} from './archetypes.js';
import {GOLDEN, IN} from './brief.js';
import {cutSheet, parseDXFLoops, parseSVGLoops} from './export.js';
import {feasibility, nestDesign} from './feasibility.js';
import {MACHINES} from './machine.js';
import {nest, placeRegion, type NestItem} from './nest.js';
import {area, bounds, initKernel, intersect, offset, rectRegion, region, type Region} from './region.js';
import {buildDesign} from './sdk.js';
import type {V2} from '../slots/math.js';

before(async () => { await initKernel(); });

const laser = MACHINES['laser-6.35'];

function gapsOk(items: NestItem[], placements: {id: number; rot: 0 | 90 | 180 | 270; dx: number; dy: number}[], gap: number) {
  const placed = placements.map(p => placeRegion(items.find(i => i.id === p.id)!.region, p));
  for (let i = 0; i < placed.length; i++) for (let j = i + 1; j < placed.length; j++) {
    const a = offset(placed[i], gap / 2 - 0.01, 'Round'), b = offset(placed[j], gap / 2 - 0.01, 'Round');
    assert.ok(area(intersect(a, b)) < 1e-6, `parts ${i} and ${j} keep at least ${gap} mm apart`);
  }
}

test('nesting: nine squares fill a sheet made for exactly nine', () => {
  const s = 180, grow = (laser.kerf + laser.partGap) / 2;
  const side = 3 * s + 6 * grow + 2 * laser.edgeMargin + 4;
  const items: NestItem[] = Array.from({length: 9}, (_, i) => ({id: i, name: `sq${i}`, region: rectRegion(0, 0, s, s), grain: 'any'}));
  const n = nest(items, {w: side, h: side}, laser);
  assert.equal(n.fits, true, `all placed (unplaced ${n.unplaced})`);
  gapsOk(items, n.placements, laser.kerf + laser.partGap);
});

test('nesting: a part drops into another part’s hole', () => {
  const frame: Region = [[[0, 0], [300, 0], [300, 300], [0, 300]], [[40, 40], [40, 260], [260, 260], [260, 40]]];
  const items: NestItem[] = [{id: 0, name: 'frame', region: region(frame), grain: 'any'}, {id: 1, name: 'square', region: rectRegion(0, 0, 150, 150), grain: 'any'}];
  const n = nest(items, {w: 320, h: 320}, laser);
  assert.equal(n.fits, true);
  const sq = n.placements.find(p => p.id === 1)!, b = bounds(placeRegion(items[1].region, sq));
  const fr = n.placements.find(p => p.id === 0)!, fb = bounds(placeRegion(items[0].region, fr));
  assert.ok(b.lo[0] > fb.lo[0] + 40 && b.hi[0] < fb.hi[0] - 40, 'the square sits inside the frame’s opening');
  gapsOk(items, n.placements, laser.kerf + laser.partGap);
});

test('nesting: grain-bound parts only turn with the grain', () => {
  const items: NestItem[] = [{id: 0, name: 'leg', region: rectRegion(0, 0, 60, 400), grain: 1}, {id: 1, name: 'rail', region: rectRegion(0, 0, 400, 60), grain: 0}];
  const n = nest(items, {w: 600, h: 300, grain: 'x'}, laser);
  assert.equal(n.fits, true);
  assert.ok([90, 270].includes(n.placements.find(p => p.id === 0)!.rot), 'a leg with grain along its height lies along the sheet grain');
  assert.ok([0, 180].includes(n.placements.find(p => p.id === 1)!.rot));
});

const near = (a: V2[][], b: V2[][], tol: number) => {
  assert.equal(a.length, b.length, 'same number of loops');
  a.forEach((l, i) => { assert.equal(l.length, b[i].length); l.forEach((q, k) => assert.ok(Math.abs(q[0] - b[i][k][0]) <= tol && Math.abs(q[1] - b[i][k][1]) <= tol, `point ${k} of loop ${i}`)); });
};

for (const machine of Object.values(MACHINES)) {
  test(`cut files round-trip and every part stays on the sheet (${machine.id})`, () => {
    const d = buildDesign(ARCHETYPES.pedestalBase.build, machine, {height: 240, base: 260});
    assert.deepEqual(d.issues.filter(i => i.level === 'error'), []);
    const sheet = {w: 24 * IN, h: 24 * IN};
    const n = nestDesign(d, sheet);
    assert.equal(n.fits, true, `nests (unplaced ${n.unplaced})`);
    const cs = cutSheet(d, n, 'test');
    near(parseSVGLoops(cs.svg), cs.loops, 0.006);
    near(parseDXFLoops(cs.dxf, cs.height), cs.loops, 0.0006);
    for (const l of cs.loops) for (const [x, y] of l) assert.ok(x >= 0 && y >= 0 && x <= sheet.w && y <= sheet.h, 'inside the sheet');
    // Re-nest the parts exactly as they will be cut: they still fit.
    const items: NestItem[] = cs.parts.map(p => ({id: p.id, name: p.name, region: region(p.loops.map(l => l.map(([x, y]) => [x, cs.height - y] as V2))), grain: d.parts[p.id].grain}));
    assert.equal(nest(items, sheet, {...machine, kerf: 0}).fits, true, 're-nest from the cut loops fits');
    if (machine.process === 'cnc') assert.ok(cs.notes.some(s => s.includes('relief')), 'router notes mention relief');
  });
}

test('cnc slot widths include fit; dogbones clear the corners', () => {
  const d = buildDesign(ARCHETYPES.eggCrateStool.build, MACHINES['cnc-12.7'], {height: 260});
  const n = nestDesign(d, {w: 24 * IN, h: 24 * IN});
  assert.equal(n.fits, true);
  const cs = cutSheet(d, n);
  const nominal = d.parts.reduce((s, p) => s + area(region(p.outline)), 0);
  const cut = cs.parts.reduce((s, p) => s + area(region(p.loops)), 0);
  assert.ok(cut < nominal, 'cut parts lose material to slits, holes and reliefs');
});

test('feasibility: the art deco laser brief passes and reports how tall it can go', () => {
  const f = feasibility(GOLDEN.artDecoLaser);
  assert.equal(f.ok, true);
  assert.ok(f.hMax !== null && f.hMax >= 300, `hMax ${f.hMax}`);
  for (const s of f.shapes) for (const r of s.reasons) assert.ok(['physics', 'standard', 'brief', 'policy'].includes(r.source));
});

test('feasibility: a seated-adult brief on uncalibrated joints says so', () => {
  const f = feasibility(GOLDEN.seatedLaser);
  assert.ok(f.reasons.some(r => r.source === 'policy' && /UNCALIBRATED/.test(r.text)));
  assert.equal(f.loads[0].vertical.N, 2000);
});

test('feasibility: reference shapes that cannot reach a height band make a brief doubtful, not infeasible', () => {
  const b = {...GOLDEN.artDecoLaser, sheet: {w: 12 * IN, h: 12 * IN}, seat: {minWidth: null, heightBand: [430, 480] as [number, number]}};
  const f = feasibility(b);
  assert.equal(f.ok, true, 'no hard bound fails');
  assert.equal(f.verdict, 'doubtful');
  const failed = f.shapes.flatMap(s => s.reasons).filter(r => !r.passed);
  assert.ok(failed.length > 0 && failed.every(r => r.severity === 'evidence'));
});

test('feasibility: a seat wider than the sheet is a hard failure', () => {
  const b = {...GOLDEN.artDecoLaser, seat: {minWidth: 700, heightBand: null}};
  const f = feasibility(b);
  assert.equal(f.ok, false);
  assert.equal(f.verdict, 'infeasible');
  assert.ok(f.reasons.some(r => r.severity === 'hard' && !r.passed && r.source === 'brief'));
});

test('feasibility: a shape that reaches the top of its range says the sheet does not limit it', () => {
  const f = feasibility(GOLDEN.artDecoLaser);
  const capped = f.shapes.filter(s => s.atCap);
  for (const s of capped) assert.ok(s.reasons.some(r => /top of its height range/.test(r.text)));
});
