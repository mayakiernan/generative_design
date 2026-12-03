import {before, test} from 'node:test';
import assert from 'node:assert/strict';
import {GOLDEN, IN, LBF, parseBrief, sheetOf} from './brief.js';
import {canonicalJSON} from './criteria.js';
import {hardBounds} from './feasibility.js';
import {loadCases} from './loads.js';
import {MACHINES} from './machine.js';
import {nest, placeRegion, usableShape, type NestItem} from './nest.js';
import {area, initKernel, intersect, rectRegion, region, union, type Region} from './region.js';

before(async () => { await initKernel(); });

const laser = MACHINES['laser-6.35'];
const square = (id: number, s: number): NestItem => ({id, name: `part ${id}`, region: rectRegion(0, 0, s, s), grain: 'any'});
const circle = (d: number, n = 96): [number, number][] => Array.from({length: n}, (_, k) => [d / 2 + (d / 2) * Math.cos((2 * Math.PI * k) / n), d / 2 + (d / 2) * Math.sin((2 * Math.PI * k) / n)]);
const placedUnion = (items: NestItem[], r: ReturnType<typeof nest>): Region => union(...r.placements.map(p => placeRegion(items.find(i => i.id === p.id)!.region, p)));

test('a brief without an outline parses exactly as before', () => {
  const b = parseBrief({title: 'T', sheet: {w: 24 * IN, h: 24 * IN}, machine: 'laser-6.35', load: {kind: 'object', N: 15 * LBF, label: '15 lb'}});
  assert.deepEqual(Object.keys(b.sheet).sort(), ['h', 'w']);
  assert.equal(canonicalJSON(b), canonicalJSON(GOLDEN.artDecoLaser).replace('"Art deco plant stool"', '"T"').replace('"art deco"', '""'));
  assert.deepEqual(sheetOf(b), {w: 24 * IN, h: 24 * IN, grain: 'x'});
});

test('an outline must lie inside the sheet bounds', () => {
  const base = {title: 'T', machine: 'laser-6.35' as const, load: {kind: 'object' as const, N: 10, label: 'x'}};
  assert.throws(() => parseBrief({...base, sheet: {w: 100, h: 100, outline: [[0, 0], [150, 0], [0, 100]]}}));
  assert.ok(parseBrief({...base, sheet: {w: 100, h: 100, outline: [[0, 0], [100, 0], [0, 100]], inset: 3}}).sheet.outline);
});

test('on a disc, a part that fits the bounding box but not the disc is left over', () => {
  const sheet = {w: 400, h: 400, outline: circle(400)};
  const big = nest([square(0, 300)], sheet, laser);
  assert.equal(big.fits, false);
  assert.deepEqual(big.unplaced, [0]);
  const plain = nest([square(0, 300)], {w: 400, h: 400}, laser);
  assert.equal(plain.fits, true, 'the same part fits the 400 mm square');
  const small = [square(0, 200), square(1, 90), square(2, 90)];
  const r = nest(small, sheet, laser);
  assert.equal(r.fits, true);
  const usable = usableShape(sheet, laser)!, placed = placedUnion(small, r);
  assert.ok(area(placed) - area(intersect(placed, usable)) < 1e-3, 'every part inside the disc, clear of its edge');
  assert.ok(r.outline && r.outline.length === 96);
});

test('parts stay out of a broken corner', () => {
  // 400 × 400 with the lower-left 220 × 220 broken off: an L.
  const sheet = {w: 400, h: 400, outline: [[220, 0], [400, 0], [400, 400], [0, 400], [0, 220], [220, 220]] as [number, number][]};
  const items = [square(0, 150), square(1, 150), square(2, 150)];
  const r = nest(items, sheet, laser);
  assert.equal(r.fits, true);
  const placed = placedUnion(items, r);
  assert.ok(area(intersect(placed, rectRegion(0, 0, 220, 220))) < 1e-3, 'nothing in the broken corner');
  assert.ok(r.utilization > 0 && r.utilization < 1);
});

test('the measuring inset keeps parts further from the edge', () => {
  const outline = [[0, 0], [300, 0], [300, 300], [0, 300]] as [number, number][];
  const fitsWithout = nest([square(0, 280)], {w: 300, h: 300, outline}, laser).fits;
  const fitsWith = nest([square(0, 280)], {w: 300, h: 300, outline, inset: 10}, laser).fits;
  assert.equal(fitsWithout, true);
  assert.equal(fitsWith, false);
});

test('feasibility counts the usable area of an outlined sheet', () => {
  const brief = (sheet: object) => parseBrief({title: 'T', sheet, machine: 'laser-6.35', load: {kind: 'object', N: 15 * LBF, label: '15 lb'}});
  const loads = loadCases(GOLDEN.artDecoLaser);
  const rect = hardBounds(brief({w: 400, h: 400}), laser, loads)[0], disc = hardBounds(brief({w: 400, h: 400, outline: circle(400)}), laser, loads)[0];
  assert.ok(disc.capacity! < rect.capacity!, 'a disc carries less than its bounding square');
  assert.ok(disc.capacity! > rect.capacity! * 0.6);
});

test('the agent is told about an irregular sheet, and only then', async () => {
  const {firstMessage} = await import('./tools.js');
  const base = {title: 'T', machine: 'laser-6.35' as const, load: {kind: 'object' as const, N: 15 * LBF, label: '15 lb'}};
  const plain = firstMessage({brief: parseBrief({...base, sheet: {w: 400, h: 400}}), source: ''});
  const shaped = firstMessage({brief: parseBrief({...base, sheet: {w: 400, h: 400, outline: circle(400, 12), inset: 6}}), source: ''});
  assert.doesNotMatch(plain, /irregular|outline/i);
  assert.match(shaped, /irregular piece/);
  assert.match(shaped, /Its outline \(mm, y up, 12 points\)/);
  assert.match(shaped, /6 mm clear of its edge/);
});

test('the nester reports the grain axis it used', () => {
  const r = nest([square(0, 100)], {w: 300, h: 400, grain: 'x', outline: [[0, 0], [300, 0], [300, 400], [0, 400]]}, laser);
  assert.equal(r.grain, 'x');
  assert.equal(nest([square(0, 100)], {w: 300, h: 400}, laser).grain, 'y');
});

const dot = (cx: number, cy: number, r: number, n = 16): [number, number][] => Array.from({length: n}, (_, k) => [cx + r * Math.cos((2 * Math.PI * k) / n), cy + r * Math.sin((2 * Math.PI * k) / n)]);

test('a defect kept clear blocks a part that would cover it, on a plain rectangle too', () => {
  const sheet = {w: 300, h: 300};
  assert.equal(nest([square(0, 250)], sheet, laser).fits, true);
  const holed = {...sheet, keepOut: [{kind: 'hole', outline: dot(150, 150, 6), clear: 3}]};
  const r = nest([square(0, 250)], holed, laser);
  assert.equal(r.fits, false, 'the drill hole is under every place the part could go');
  const small = [square(0, 120), square(1, 120)], r2 = nest(small, holed, laser);
  assert.equal(r2.fits, true);
  const placed = placedUnion(small, r2);
  assert.ok(area(intersect(placed, region([dot(150, 150, 9)]))) < 1e-3, 'no part covers the hole or its clearance');
});

test('a defect may sit inside a part’s cut-out', () => {
  // A 250 mm frame with a 100 mm window: placed in the corner, the window lands over the middle of the sheet.
  const frame: NestItem = {id: 0, name: 'frame', region: region([[[0, 0], [250, 0], [250, 250], [0, 250]], [[75, 75], [75, 175], [175, 175], [175, 75]]]), grain: 'any'};
  const r = nest([frame], {w: 300, h: 300, keepOut: [{kind: 'hole', outline: dot(150, 150, 6), clear: 3}]}, laser);
  assert.equal(r.fits, true);
});

test('keep-outs leave a sheet without any exactly as it was', () => {
  const base = {title: 'T', machine: 'laser-6.35' as const, load: {kind: 'object' as const, N: 10, label: 'x'}};
  const b = parseBrief({...base, sheet: {w: 300, h: 300}});
  assert.ok(!('keepOut' in sheetOf(b)));
  assert.equal(usableShape({w: 300, h: 300}, laser), null);
  const withOne = parseBrief({...base, sheet: {w: 300, h: 300, keepOut: [{kind: 'nail', outline: dot(50, 50, 2), clear: 6}]}});
  assert.equal(sheetOf(withOne).keepOut?.length, 1);
  const shape = usableShape(sheetOf(withOne), laser)!;
  assert.ok(Math.abs(area(shape) - ((300 - 2 * laser.edgeMargin) ** 2 - Math.PI * 64)) < 30, `usable ${area(shape).toFixed(0)} mm²`);
});
