import {before, test} from 'node:test';
import assert from 'node:assert/strict';
import {area, bounds, difference, initKernel, intersect, offset, rectRegion} from '../flatpack/region.js';
import {parseSVGLoops} from '../flatpack/export.js';
import {build, defaultLayout, drawSig, drawnRegion, errors, feetOf, IN, material, migrateInputs, scaleModel, seatShapePoints, prepareLeg, selfCrosses, type Inputs, type Pt} from './engine.js';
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

const base: Inputs = {sheetW: 24, sheetH: 48, tMm: 6, kerfMm: 0.2, fitMm: 0, heightIn: 17, structure: 'parallel', seat: circle(7), leg: arch(9, 17)};

test('parallel: the pane and its mirror, a stretcher with keyed tusk tenons and two keys', () => {
  const lay = defaultLayout(base);
  assert.equal(lay.arrangement, 'parallel');
  assert.equal(lay.tusk, true);
  const b = build(base, lay);
  assert.deepEqual(errors(b), []);
  assert.equal(b.feetCount, 2);
  assert.equal(b.parts.filter(p => p.role === 'key').length, 2);
  assert.equal(b.joints.filter(j => j.kind === 'tusk').length, 2);
  const str = b.parts.find(p => p.role === 'stretcher')!;
  // Each tenon has its key slot, exactly the key's thickness (plus fit, added at export) tall.
  assert.equal(str.cuts.length, 2);
  for (const c of str.cuts) { const bb = bounds(c); assert.ok(Math.abs(bb.hi[1] - bb.lo[1] - base.tMm) < 1e-6); }
  // The tenons stick out past both legs.
  const legs = b.parts.filter(p => p.role === 'leg'), sb = bounds(str.body);
  assert.ok(sb.lo[0] < Math.min(...legs.map(l => l.offset)) - base.tMm / 2 - 10 && sb.hi[0] > Math.max(...legs.map(l => l.offset)) + base.tMm / 2 + 10);
});

test('keys off gives flush tenons and no keys', () => {
  const b = build(base, {...defaultLayout(base), tusk: false});
  assert.deepEqual(errors(b), []);
  assert.equal(b.parts.filter(p => p.role === 'key').length, 0);
  assert.equal(b.joints.filter(j => j.kind === 'tenon').length, 2);
  assert.ok(b.parts[0].cuts.length >= 2, 'a mortise for each leg');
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

test('crossed: two of the pane slot into a cross with a cross-lap, any number of feet', () => {
  for (const leg of [twoFoot(12, 17, 6, 9), arch(8, 17)]) {
    const inp: Inputs = {...base, structure: 'crossed', leg};
    const lay = defaultLayout(inp);
    assert.equal(lay.arrangement, 'cross');
    const b = build(inp, lay);
    assert.deepEqual(errors(b), []);
    assert.equal(b.feetCount, 2 * feetOf(b.parts[1].drawn).length);
    assert.ok(b.joints.some(j => j.kind === 'cross-lap'));
  }
});

test('old saves with a leg count load as a structure', () => {
  assert.equal(migrateInputs({...base, structure: undefined as never, legCount: 4} as never).structure, 'crossed');
  assert.equal(migrateInputs({...base, structure: undefined as never, legCount: 2} as never).structure, 'parallel');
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

test('seat presets: a rounded square keeps its width and loses exactly its corners', () => {
  const s = 12, r = 2, pts = seatShapePoints({kind: 'square', size: s, radius: r});
  const xs = pts.map(p => p[0]);
  assert.ok(Math.abs(Math.max(...xs) - Math.min(...xs) - s) < 1e-9);
  const a = area(drawnRegion(pts, 1)!);
  assert.ok(Math.abs(a - (s * s - (4 - Math.PI) * r * r)) < 0.05, `${a}`);
  assert.ok(!selfCrosses(pts));
  for (const kind of ['circle', 'triangle'] as const) {
    const q = seatShapePoints({kind, size: 13, radius: 1.5});
    const b = build({...base, seat: q}, defaultLayout({...base, seat: q}));
    assert.ok(b.parts[0].body.length > 0 && !selfCrosses(q));
  }
  // An oversized radius is held under the shape's inradius.
  assert.ok(!selfCrosses(seatShapePoints({kind: 'triangle', size: 12, radius: 50})));
});

test('a 1:4 model builds at a quarter size from the same sheet, slots still the sheet thickness', () => {
  const lay = {...defaultLayout(base), tusk: false};
  const m = scaleModel(base, lay, 0.25, base.tMm);
  const b = build(m.inp, m.lay, {k: 0.25});
  assert.deepEqual(errors(b), []);
  assert.equal(b.parts.length, build(base, lay).parts.length);
  const full = bounds(build(base, lay).parts[1].drawn), small = bounds(b.parts[1].drawn);
  // The stool is exactly a quarter as tall; with the same 6 mm seat the legs are a touch less than a quarter.
  assert.ok(Math.abs(b.heightMm / build(base, lay).heightMm - 0.25) < 1e-9);
  assert.ok(Math.abs((small.hi[0] - small.lo[0]) / (full.hi[0] - full.lo[0]) - 0.25) < 0.02);
  for (const c of b.parts[0].cuts) { const bb = bounds(c); assert.ok(Math.abs(Math.min(bb.hi[0] - bb.lo[0], bb.hi[1] - bb.lo[1]) - base.tMm) < 1e-6); }
  assert.equal(cutFiles(b, m.inp, 'T', '1:4').unplaced.length, 0);
  const ci: Inputs = {...base, structure: 'crossed', leg: twoFoot(12, 17, 6, 9)};
  const cm = scaleModel(ci, defaultLayout(ci), 0.25, ci.tMm);
  assert.deepEqual(errors(build(cm.inp, cm.lay, {k: 0.25})), []);
});

test('strengthening adds material near its point, never inside a protected box, and never changes the feet', () => {
  const lay = defaultLayout(base), sig = drawSig(base.leg);
  const plain = build(base, lay);
  // Thicken the leg near the floor on its right edge.
  const thick: Inputs = {...base, adds: [{target: 'leg', kind: 'thicken', at: [4.5, 2], r: 2, amount: 0.5, sig}]};
  const t1 = build(thick, lay);
  assert.ok(area(t1.added.leg) > 100, 'added material');
  assert.ok(area(t1.parts[1].body) > area(plain.parts[1].body));
  // Protect that corner: nothing may be added inside the box.
  const box: [number, number, number, number] = [3, 0, 6, 4];
  const prot = build({...thick, protect: [{target: 'leg', box, sig}]}, lay);
  const inBox = intersect(prot.added.leg, rectRegion(box[0] * IN, box[1] * IN, box[2] * IN, box[3] * IN));
  assert.ok(area(inBox) < 1e-6);
  // Growing the feet together at the floor would turn two feet into one: refused.
  const ci: Inputs = {...base, structure: 'crossed', leg: twoFoot(12, 17, 6, 9)};
  const join = build({...ci, adds: [{target: 'leg', kind: 'thicken', at: [0, 0.5], r: 4, amount: 3.5, sig: drawSig(ci.leg)}]}, defaultLayout(ci));
  assert.equal(join.feetCount, 4);
  assert.ok(join.added.rejected.some(r => /feet/.test(r)));
  // A redrawn leg leaves old additions stale.
  const stale = build({...thick, leg: arch(9.5, 17)}, lay);
  assert.equal(stale.added.stale, 1);
});
