import {before, test} from 'node:test';
import assert from 'node:assert/strict';
import {area, bounds, difference, initKernel, intersect, offset} from '../flatpack/region.js';
import {parseSVGLoops} from '../flatpack/export.js';
import {build, defaultLayout, errors, feetOf, IN, material, prepareLeg, selfCrosses, type Inputs, type Pt} from './engine.js';
import {cutFiles, fabRegion, fitStrip} from './fab.js';

before(async () => { await initKernel(); });

const circle = (r: number, n = 72): Pt[] => Array.from({length: n}, (_, k) => [r * Math.cos((2 * Math.PI * k) / n), r * Math.sin((2 * Math.PI * k) / n)]);
/** A slab with a round top, w wide, standing from the floor to h. */
const arch = (w: number, h: number): Pt[] => {
  const r = w / 2, pts: Pt[] = [[-r, 0], [r, 0], [r, h - r]];
  for (let k = 1; k < 24; k++) { const a = (Math.PI * k) / 24; pts.push([r * Math.cos(a), h - r + r * Math.sin(a)]); }
  pts.push([-r, h - r]);
  return pts;
};
/** A piece with two feet: a slab with an arch cut from below. */
const twoFoot = (w: number, h: number, gap: number, gh: number): Pt[] => {
  const pts: Pt[] = [[-w / 2, 0], [-gap / 2, 0]];
  for (let k = 0; k <= 16; k++) { const a = Math.PI - (Math.PI * k) / 16; pts.push([(gap / 2) * Math.cos(a), gh - gap / 2 + (gap / 2) * Math.sin(a)]); }
  pts.push([gap / 2, 0], [w / 2, 0], [w / 2, h], [-w / 2, h]);
  return pts.map(([x, y], i) => (i >= 2 && i <= 18 ? [x, Math.max(0, y)] : [x, y]) as Pt);
};

const base: Inputs = {sheetW: 24, sheetH: 48, tMm: 6, kerfMm: 0.2, fitMm: 0, heightIn: 17, legCount: 2, seat: circle(7), leg: arch(9, 17)};

test('a two-leg arch stool builds with a stretcher, tabs and no errors', () => {
  const lay = defaultLayout(base);
  assert.equal(lay.arrangement, 'parallel');
  const b = build(base, lay);
  assert.deepEqual(errors(b), []);
  assert.equal(b.feetCount, 2);
  assert.equal(b.parts.length, 4);
  assert.ok(b.joints.filter(j => j.kind === 'tenon').length === 2);
  assert.ok(b.parts[0].cuts.length >= 2, 'seat has a mortise per tab');
});

test('the seat is cut exactly as drawn, apart from its mortises', () => {
  const b = build(base, defaultLayout(base));
  const seat = b.parts[0];
  // Body equals the drawing; cuts are all inside it.
  assert.ok(Math.abs(area(seat.body) - area(seat.drawn)) < 1e-6);
  for (const c of seat.cuts) assert.ok(area(difference(c, seat.body)) < 1e-6);
});

test('a leg is the drawing plus tabs: removing the tabs and joint cuts leaves the drawing untouched', () => {
  const b = build(base, defaultLayout(base));
  const leg = b.parts[1], under = b.heightMm - b.t;
  // Below the seat line the body is the drawing (shoulders are only cut on stretchers).
  const below = (r: typeof leg.body) => intersect(r, [[[-1e5, -1], [1e5, -1], [1e5, under - 0.01], [-1e5, under - 0.01]]]);
  assert.ok(Math.abs(area(below(leg.body)) - area(below(leg.drawn))) < 1);
});

test('slots are exactly thickness + fit, and the tabs fill them', () => {
  const inp = {...base, fitMm: -0.05};
  const b = build(inp, defaultLayout(inp));
  const seat = b.parts[0];
  for (const c of seat.cuts) {
    const bb = bounds(offset(c, inp.fitMm / 2, 'Miter'));
    const narrow = Math.min(bb.hi[0] - bb.lo[0], bb.hi[1] - bb.lo[1]);
    assert.ok(Math.abs(narrow - (inp.tMm + inp.fitMm)) < 1e-6, `slot ${narrow}`);
  }
});

test('heights outside 16-18 in are refused', () => {
  assert.ok(errors(build({...base, heightIn: 19}, defaultLayout(base))).length);
});

test('two two-foot pieces make a four-leg cross with a cross-lap', () => {
  const inp: Inputs = {...base, legCount: 4, leg: twoFoot(12, 17, 6, 9)};
  const lay = defaultLayout(inp);
  assert.equal(lay.arrangement, 'cross');
  const b = build(inp, lay);
  assert.deepEqual(errors(b), []);
  assert.equal(b.feetCount, 4);
  assert.ok(b.joints.some(j => j.kind === 'cross-lap'));
});

test('a two-foot piece with 2 legs asked is explained, not built silently', () => {
  const inp: Inputs = {...base, legCount: 2, leg: twoFoot(12, 17, 6, 9)};
  assert.match(errors(build(inp, defaultLayout(inp)))[0].text, /two feet/);
});

test('four single-foot legs in pairs with stretchers', () => {
  const inp: Inputs = {...base, legCount: 4, seat: circle(8), leg: arch(4, 17)};
  const lay = defaultLayout(inp);
  assert.equal(lay.arrangement, 'sides4');
  const b = build(inp, lay);
  assert.deepEqual(errors(b), []);
  assert.equal(b.feetCount, 4);
});

test('a leg that stops short of the seat is scaled evenly, never stretched', () => {
  const under = 17 * IN - 6;
  const r = prepareLeg(arch(6, 15), under)!;
  const bb = bounds(r.region);
  assert.ok(Math.abs(bb.hi[1] - under) < 0.5 && Math.abs(bb.lo[1]) < 0.5);
  assert.ok(Math.abs((bb.hi[0] - bb.lo[0]) / (bb.hi[1] - bb.lo[1]) - 6 / 15) < 0.01);
  assert.equal(feetOf(r.region).length, 1);
});

test('crossing strokes are caught', () => {
  assert.ok(selfCrosses([[0, 0], [1, 1], [1, 0], [0, 1]]));
  assert.ok(!selfCrosses(circle(3, 12)));
});

test('cut files nest on the sheet and the fit strip writes', () => {
  const b = build(base, defaultLayout(base));
  const c = cutFiles(b, base);
  assert.equal(c.unplaced.length, 0);
  assert.equal(c.sheets.length, 1);
  assert.ok(parseSVGLoops(c.sheets[0].svg).length >= b.parts.length);
  assert.ok(c.sheets[0].dxf.includes('LWPOLYLINE'));
  const k = fabRegion(b.parts[0], base);
  assert.ok(area(k) > area(material(b.parts[0])));
  assert.ok(fitStrip(base).includes('<g id="cut">'));
});
