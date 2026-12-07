import {before, test} from 'node:test';
import assert from 'node:assert/strict';
import {area, bounds, difference, initKernel, intersect, offset, rectRegion, stripIntervals} from '../flatpack/region.js';
import {parseSVGLoops} from '../flatpack/export.js';
import {build, connectorModeOf, defaultLayout, drawSig, drawnRegion, edgeLength, errors, estimatePanel, feetOf, findStretcherPosition, flatEdges, simplifyLine, IN, MIN_SEAT_SLOT_WOOD_IN, legPt, material, migrateInputs, scaleModel, seatShapePoints, prepareDrawnPanel, prepareLeg, selfCrosses, type Inputs, type Pt} from './engine.js';
import {connectOutlines, mirroredIndices} from './outline.js';
import {cncInstructions, cutFiles, fabRegion, fitStrip, moveCutPart, nestParts} from './fab.js';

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

test('¾ in panels can meet the finished-part rules in either structure', () => {
  for (const structure of ['parallel', 'crossed'] as const) {
    const inp: Inputs = {...base, fullSize: true, tMm: 0.75 * IN, structure,
      seat: [[-9, -9], [9, -9], [9, 9], [-9, 9]],
      leg: [[-6, 0], [6, 0], [6, 16.25], [-6, 16.25]]};
    assert.deepEqual(errors(build(inp, defaultLayout(inp))), []);
  }
});

test('finished panels exclude the cross slot from floor contact and seat overhang from bearing', () => {
  const inp: Inputs = {...base, fullSize: true, tMm: 0.75 * IN, structure: 'crossed',
    leg: [[-1.75, 0], [1.75, 0], [1.75, 16.25], [-1.75, 16.25]]};
  assert.ok(errors(build(inp, defaultLayout(inp))).some(e => e.text.startsWith('Leg A has 2.75 in of floor contact')));
  assert.ok(errors(build(inp, defaultLayout(inp))).some(e => e.text.includes('foot with less than 1.5 in')));
  const layout = {...defaultLayout(inp), cx: 6.75};
  assert.ok(errors(build(inp, layout)).some(e => e.text.includes('of seat contact')));
});

test('only flat edge on the specified plane counts, and split feet are added', () => {
  const outline = drawnRegion([[-5, 0], [-3, 0], [-1, 2], [1, 2], [3, 0], [5, 0], [6, 1], [6, 12], [-6, 12], [-6, 1]])!;
  assert.ok(Math.abs(edgeLength(flatEdges(outline, 0)) - 4 * IN) < 0.001);
  assert.equal(edgeLength(flatEdges(outline, 11)), 0);
  const short = prepareLeg([[-5, 1], [5, 1], [5, 12], [-5, 12]], 16.25 * IN, false)!;
  assert.equal(edgeLength(flatEdges(short.region, 0)), 0);
});

test('scalloped feet count their flat contact patches together within each solid foot', () => {
  const inp: Inputs = {...base, fullSize: true, structure: 'crossed',
    seat: [[-9, -9], [9, -9], [9, 9], [-9, 9]],
    leg: [[-6, 0], [-5, 0], [-4.75, 0.7], [-4.5, 0], [-3.5, 0], [-3, 4], [3, 4],
      [3.5, 0], [4.5, 0], [4.75, 0.7], [5, 0], [6, 0], [6, 16.25], [-6, 16.25]]};
  const b = build(inp, defaultLayout(inp));
  assert.ok(!errors(b).some(issue => issue.text.includes('at the floor') || issue.text.includes('of floor contact')));
});

test('simplifying a stroke that returns to its start preserves the loop', () => {
  const loop: Pt[] = [[0, 0], [0, 2], [2, 2], [2, 0], [0, 0]];
  assert.deepEqual(simplifyLine(loop, 0.02), loop);
});

test('slightly curved ends are interpreted from the sketch even when the outline misses both guides', () => {
  const outline: Pt[] = [
    [-4, 2.4], [-2, 2.08], [0, 2], [2, 2.08], [4, 2.4],
    [4, 14.6], [2, 14.92], [0, 15], [-2, 14.92], [-4, 14.6],
  ];
  const original = structuredClone(outline);
  const estimate = estimatePanel(outline)!;
  assert.ok(estimate.floor >= 3 * IN && estimate.top >= 3 * IN);
  const height = 16.25 * IN;
  const prepared = prepareDrawnPanel(outline, height)!;
  assert.deepEqual(outline, original);
  assert.ok(edgeLength(flatEdges(prepared.region, 0)) >= 3 * IN);
  assert.ok(edgeLength(flatEdges(prepared.region, height)) >= 3 * IN);
  assert.ok(Math.abs(bounds(prepared.region).hi[0] - 4 * IN) < 0.001);
});

test('a steeply pointed end still falls short of the estimated contact target', () => {
  const estimate = estimatePanel([[-5, 12], [0, 2], [5, 12], [5, 15], [-5, 15]])!;
  assert.ok(estimate.floor < 3 * IN);
  assert.ok(estimate.top >= 3 * IN);
});

test('cross-slot tips use a 0.5 in minimum while the rest of the finished leg uses 1.5 in', () => {
  const archPanel = (bridge: number, rightFoot = 6): Inputs => ({...base, fullSize: true, tMm: 0.75 * IN, structure: 'crossed',
    seat: [[-9, -9], [9, -9], [9, 9], [-9, 9]],
    leg: [[-6, 0], [-3, 0], [-3, 16.25 - bridge], [3, 16.25 - bridge], [3, 0], [rightFoot, 0],
      [rightFoot, 16.25], [-6, 16.25]]});
  const buildWith = (bridge: number, rightFoot?: number) => {
    const input = archPanel(bridge, rightFoot);
    return build(input, defaultLayout(input));
  };
  const passes = buildWith(2.4);
  assert.deepEqual(errors(passes), []);
  assert.ok(passes.issues.some(issue => issue.level === 'warn' && issue.text.includes('overlap only')));
  assert.ok(errors(buildWith(1.9)).every(issue => !issue.text.includes('beyond the cross-slot tip')));
  const tooShallow = errors(buildWith(0.9));
  assert.equal(tooShallow.filter(issue => issue.text.includes('beyond the cross-slot tip')).length, 2);
  const thinElsewhere = errors(buildWith(2.4, 4.2));
  assert.ok(thinElsewhere.some(issue => issue.text.includes('Minimum wood width is 1.5 in')));
  assert.ok(thinElsewhere.every(issue => !issue.text.includes('beyond the cross-slot tip')));
});

test('stretcher can move sideways to join solid material beside a panel opening', () => {
  const inp: Inputs = {...base, fullSize: true, tMm: 0.75 * IN, structure: 'parallel',
    seat: [[-9,-9],[9,-9],[9,9],[-9,9]],
    leg: [[-8,0],[-3,0],[-3,13],[3,13],[3,0],[8,0],[8,16.25],[-8,16.25]]};
  const lay = defaultLayout(inp);
  assert.ok(errors(build(inp, lay)).some(issue => issue.text.includes('crossbar passes through an opening')));
  const fitted = findStretcherPosition(inp, lay)!;
  assert.ok(Math.abs(fitted.along ?? 0) > 3);
  const b = build(inp, {...lay, stretcher: fitted});
  assert.equal(b.joints.filter(j => j.kind === 'tenon').length, 2);
  assert.deepEqual(errors(b), []);
});

test('parallel legs keep a 0.5 in allowance around stretcher slots', () => {
  const inp: Inputs = {...base, fullSize: true, tMm: 0.75 * IN, structure: 'parallel',
    seat: [[-9,-9],[9,-9],[9,9],[-9,9]],
    leg: [[-5,0],[5,0],[5,16.25],[-5,16.25]]};
  const lay = defaultLayout(inp);
  const withWeb = (width: number) => build(inp, {...lay, stretcher: {...lay.stretcher, along: 5 - 0.375 - width}});
  const passes = withWeb(0.75);
  assert.equal(passes.joints.filter(j => j.kind === 'tenon').length, 2);
  assert.deepEqual(errors(passes), []);
  assert.equal(errors(withWeb(0.4)).filter(issue => issue.text.includes('around a crossbar slot')).length, 2);
});

test('full-size legs take the tabs asked for: a tab counts as edge connection, so it never costs seat contact', () => {
  const inp: Inputs = {...base, fullSize: true, tMm: 0.75 * IN, structure: 'parallel',
    seat: circle(6),
    leg: [[-2.475,0],[2.475,0],[2.475,16.25],[-2.475,16.25]]};
  const lay = defaultLayout(inp);
  const b = build(inp, {...lay, tabs: 2, stretcher: {...lay.stretcher, on: false}});
  assert.deepEqual(errors(b), []);
  assert.equal(b.parts[0].cuts.length, 4, 'two tab slots per panel');
  assert.equal(b.seatContacts.length, 2);
  assert.ok(b.seatContacts.every(contact => Math.abs(contact.length / IN - 4.95) < 0.001), 'the whole top edge, tabs included');
  assert.equal(b.t, 0.75 * IN);
  for (const slot of b.parts[0].cuts) {
    const {lo, hi} = bounds(slot);
    assert.ok(Math.abs(Math.min(hi[0] - lo[0], hi[1] - lo[1]) - 0.75 * IN) < 0.001);
  }
  for (const part of b.parts.filter(p => p.role === 'leg')) {
    const tabTop = bounds(part.body).hi[1];
    assert.ok(Math.abs(tabTop - (b.heightMm - b.t) - 0.75 * IN) < 0.001);
  }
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

test('strength additions follow full-size leg sketches fitted vertically to the stool', () => {
  const inp: Inputs = {...base, fullSize: true, tMm: 0.75 * IN,
    leg: [[-5, 2], [5, 2], [5, 14], [-5, 14]]};
  const lay = defaultLayout(inp);
  const built = build(inp, lay);
  const at: Pt = [5, 8];
  const [x, y] = legPt(built.legTf!, at);
  assert.ok(Math.abs(x / IN - 5) < 0.001 && Math.abs(y / IN - 8.125) < 0.001);
  const thick = build({...inp, adds: [{kind: 'thicken', target: 'leg', at, r: 1, amount: 0.5, sig: drawSig(inp.leg)}]}, lay);
  assert.ok(area(thick.added.leg) > 1);
  const grown = bounds(thick.added.leg);
  assert.ok(grown.lo[1] < y && y < grown.hi[1]);
});

test('rectangle seat preserves independent width and depth with square or rounded corners', () => {
  for (const radius of [0, 2, 50]) {
    const points = seatShapePoints({kind: 'rectangle', size: 16, depth: 10, radius});
    assert.ok(!selfCrosses(points));
    const seat = drawnRegion(points)!;
    const {lo, hi} = bounds(seat);
    assert.ok(Math.abs((hi[0] - lo[0]) / IN - 16) < 0.001);
    assert.ok(Math.abs((hi[1] - lo[1]) / IN - 10) < 0.001);
    if (radius === 0) assert.equal(points.length, 4);
    else assert.ok(area(seat) < 16 * 10 * IN * IN);
  }
});

test('stretcher fitting can reduce its height to fit a solid band above a large opening', () => {
  const inp: Inputs = {...base, fullSize: true, tMm: 0.75 * IN, structure: 'parallel',
    seat: [[-9,-9],[9,-9],[9,9],[-9,9]],
    leg: [[-5,0],[-3.5,0],[-3.5,13.1],[3.5,13.1],[3.5,0],[5,0],[5,16.25],[-5,16.25]]};
  const lay = defaultLayout(inp);
  const fitted = findStretcherPosition(inp, lay)!;
  assert.ok(fitted);
  assert.ok(fitted.top - fitted.bottom < lay.stretcher.top - lay.stretcher.bottom);
  assert.ok(fitted.top - fitted.bottom >= 2.5 - 0.001);
  assert.equal(build(inp, {...lay, stretcher: fitted}).joints.filter(j => j.kind === 'tenon').length, 2);
  const without = build(inp, {...lay, stretcher: {...fitted, on: false}});
  assert.ok(without.parts.every(p => p.role !== 'stretcher'));
  assert.ok(without.parts.filter(p => p.role === 'leg').every(p => p.cuts.length === 0));
});

test('crossed legs reserve room for both tabs on a round seat before placing extras', () => {
  const inp: Inputs = {...base, fullSize: true, tMm: 0.75 * IN, structure: 'crossed',
    seat: seatShapePoints({kind: 'circle', size: 14.8, radius: 0}),
    leg: [[-8,0],[-3,0],[-3,11],[3,11],[3,0],[8,0],[2.5,16.25],[-2.5,16.25]]};
  const b = build(inp, {...defaultLayout(inp), slide: -1});
  assert.deepEqual(b.joints.filter(j => j.kind === 'tab').map(j => j.a), [1, 2]);
  const [a, c] = b.parts[0].cuts.map(bounds);
  const clearance = Math.max(c.lo[0] - a.hi[0], a.lo[0] - c.hi[0], c.lo[1] - a.hi[1], a.lo[1] - c.hi[1]);
  assert.ok(clearance >= MIN_SEAT_SLOT_WOOD_IN * IN - 0.001);
  // With tabs counted as edge connection both legs keep their 3 in of seat contact.
  assert.ok(!errors(b).some(issue => issue.text.includes('of seat contact')));
  assert.ok(b.seatContacts.every(({length}) => length >= 3 * IN - 0.001));
});

test('crossed legs with room for two tabs each get two each, whichever way they are slotted', () => {
  const inp: Inputs = {...base, fullSize: true, tMm: 0.75 * IN, structure: 'crossed',
    seat: seatShapePoints({kind: 'circle', size: 14, radius: 0}),
    leg: [[-5, 0], [-3.5, 0], [-1, 9], [1, 9], [3.5, 0], [5, 0], [3, 16.25], [-3, 16.25]]};
  const b = build(inp, defaultLayout(inp));
  assert.deepEqual(errors(b), []);
  assert.deepEqual(b.joints.filter(j => j.kind === 'tab').map(j => j.text), ['Leg A → Seat, 2 tabs', 'Leg B → Seat, 2 tabs']);
  assert.equal(b.parts[0].cuts.length, 4);
  for (const leg of b.parts.filter(part => part.role === 'leg')) {
    const {lo, hi} = bounds(leg.drawn);
    const tabs = stripIntervals(leg.body, 0, b.heightMm - b.t + 1, b.heightMm);
    const centers = tabs.map(([a, c]) => (a + c) / 2);
    assert.equal(centers.length, 2);
    assert.ok(Math.abs(centers[0] + centers[1] - lo[0] - hi[0]) < 0.001, `${leg.name} tabs mirror across its midpoint`);
  }
});

test('a centered full-size lap leaves 0.225 in for tabs on both sides of Leg B', () => {
  const inp: Inputs = {...base, fullSize: true, tMm: 0.75 * IN, fitMm: 0, structure: 'crossed',
    seat: [[-9, -9], [9, -9], [9, 9], [-9, 9]],
    leg: [[-5, 0], [5, 0], [2.125, 16.25], [-2.125, 16.25]]};
  const b = build(inp, {...defaultLayout(inp), tabs: 2});
  assert.deepEqual(errors(b), []);
  assert.deepEqual(b.joints.filter(j => j.kind === 'tab').map(j => j.text), ['Leg A → Seat, 2 tabs', 'Leg B → Seat, 2 tabs']);
  assert.equal(b.parts[0].cuts.length, 4);
  const leg = b.parts[2], lap = bounds(leg.cuts[0]), tabs = stripIntervals(leg.body, 0, b.heightMm - b.t + 1, b.heightMm);
  const gaps = [lap.lo[0] - tabs[0][1], tabs[1][0] - lap.hi[0]].map(gap => gap / IN);
  assert.ok(gaps.every(gap => gap >= 0.225 - 0.001 && gap < 0.315));
});

test('crossed legs move the initial tab to fit a second tab on each leg', () => {
  const inp: Inputs = {...base, fullSize: true, tMm: 0.75 * IN, fitMm: 0, structure: 'crossed',
    seat: [[-7, -3.55], [7, -3.55], [7, 1.05], [-7, 1.05]],
    leg: [[-5, 0], [5, 0], [2.5, 16.25], [-2.5, 16.25]]};
  const b = build(inp, {...defaultLayout(inp), turn: false, cx: 0, cy: 0, slide: -1.25, tabs: 2});
  assert.deepEqual(errors(b), []);
  assert.deepEqual(b.joints.filter(j => j.kind === 'tab').map(j => j.text), ['Leg A → Seat, 2 tabs', 'Leg B → Seat, 2 tabs']);
  assert.equal(b.parts[0].cuts.length, 4);
});

test('custom parallel connector makes angled matching slots in both legs and exports the drawn bar', () => {
  const inp: Inputs = {...base, fullSize: true, tMm: 0.75 * IN, structure: 'parallel',
    seat: [[-9, -9], [9, -9], [9, 9], [-9, 9]],
    leg: [[-6, 0], [6, 0], [6, 16.25], [-6, 16.25]],
    connector: {mode: 'custom', line: [[-1.6, 5.5], [1.6, 8.5]],
      outline: [[-5, -1], [0, -1.35], [5, -1], [5, 1], [0, 1.35], [-5, 1]]}};
  const layout = {...defaultLayout(inp), spread: 8};
  const b = build(inp, layout);
  assert.deepEqual(errors(b), []);
  const bar = b.parts.find(p => p.role === 'stretcher')!;
  assert.ok(bar.connectorFrame && bar.connectorFrame.du > 0 && bar.connectorFrame.dz > 0);
  assert.equal(b.joints.filter(j => j.a === bar.id && j.kind === 'tenon').length, 2);
  const [legA, legB] = b.parts.filter(p => p.role === 'leg');
  assert.deepEqual(legA.cuts, legB.cuts);
  assert.ok(legA.cuts[0][0].every(([x, y], j, slot) => x !== slot[(j + 1) % slot.length][0] && y !== slot[(j + 1) % slot.length][1]));
  assert.equal(cutFiles(b, inp).unplaced.length, 0);

  const without = build({...inp, connector: {mode: 'none'}}, {...layout, stretcher: {...layout.stretcher, on: true}});
  assert.ok(without.parts.every(p => p.role !== 'stretcher'));
  assert.ok(without.parts.filter(p => p.role === 'leg').every(p => p.cuts.length === 0));
});

test('parallel connector mode honors an explicit choice and uses a complete saved drawing', () => {
  const drawing = {line: [[-1.6, 5.5], [1.6, 8.5]] as [Pt, Pt],
    outline: [[-5, -1.4], [5, -1.4], [5, 1.4], [-5, 1.4]] as Pt[]};
  const inp: Inputs = {...base, fullSize: true, tMm: 0.75 * IN, structure: 'parallel',
    seat: [[-9, -9], [9, -9], [9, 9], [-9, 9]],
    leg: [[-6, 0], [6, 0], [6, 16.25], [-6, 16.25]],
    connector: {...drawing, mode: 'automatic'}};
  assert.equal(connectorModeOf(inp), 'custom');
  const layout = {...defaultLayout(inp), spread: 8, tusk: true};
  const keyed = build(inp, layout);
  assert.deepEqual(errors(keyed), []);
  assert.equal(keyed.parts.filter(p => p.connectorFrame?.key).length, 2);
  assert.equal(cutFiles(keyed, inp).unplaced.length, 0);

  const automatic: Inputs = {...inp, connector: {...drawing, mode: 'automatic', modeConfirmed: true}};
  assert.equal(connectorModeOf(automatic), 'automatic');
  const autoLayout = {...defaultLayout(automatic), spread: 8, tusk: true};
  assert.ok(findStretcherPosition(automatic, autoLayout));
  const fitted = build(automatic, autoLayout);
  assert.deepEqual(errors(fitted), []);
  assert.ok(fitted.parts.some(p => p.role === 'stretcher' && !p.connectorFrame));

  const without = build({...inp, connector: {...drawing, mode: 'none', modeConfirmed: true}}, layout);
  assert.ok(without.parts.every(p => p.role !== 'stretcher' && !p.connectorFrame));
  assert.ok(without.parts.filter(p => p.role === 'leg').every(p => p.cuts.length === 0));
});

test('custom placement reports missing wood when the marked line is over a leg opening', () => {
  const inp: Inputs = {...base, fullSize: true, tMm: 0.75 * IN, structure: 'parallel',
    seat: [[-9, -9], [9, -9], [9, 9], [-9, 9]],
    leg: [[-6, 0], [-3, 0], [-3, 12], [3, 12], [3, 0], [6, 0], [6, 16.25], [-6, 16.25]],
    connector: {mode: 'custom', line: [[0, 5], [0, 9]], outline: [[-5, -1], [5, -1], [5, 1], [-5, 1]]}};
  const b = build(inp, defaultLayout(inp));
  assert.equal(errors(b).filter(e => e.text.includes('marked crossbar position')).length, 2);
  assert.ok(b.parts.filter(p => p.role === 'leg').every(p => p.cuts.length === 0));
});

test('Connect unions overlaps and preserves the enclosed opening through fabrication', () => {
  const lobe = circle(3.1, 96);
  const lobes = [-2.5, 2.5].flatMap(x => [-2.5, 2.5].map(y => lobe.map(([u, v]): Pt => [x + u, y + v])));
  const connected = connectOutlines(lobes.slice(2), true)!;
  assert.ok(connected);
  assert.equal(connected.holes.length, 1);
  assert.ok(mirroredIndices(connected.outline));
  assert.ok(connectOutlines(lobes.slice(0, 2), false)?.holes.length === 0);
  assert.equal(connectOutlines([lobes[0], lobes[3]], false), null);
  const inp: Inputs = {...base, fullSize: true, tMm: 0.75 * IN, structure: 'parallel',
    seat: connected.outline, seatHoles: connected.holes,
    leg: [[-4.5, 0], [4.5, 0], [4.5, 16.25], [-4.5, 16.25]],
    legHoles: [[[-1, 6], [1, 6], [1, 9], [-1, 9]]],
    connector: {mode: 'none'}};
  const b = build(inp, defaultLayout(inp));
  const seatCenter = rectRegion(-1, -1, 1, 1);
  assert.equal(area(intersect(material(b.parts[0]), seatCenter)), 0);
  assert.equal(area(intersect(fabRegion(b.parts[0], inp), seatCenter)), 0);
  for (const leg of b.parts.filter(p => p.role === 'leg')) assert.equal(leg.drawn.length, 2);
  const cut = cutFiles(b, inp);
  assert.deepEqual(cut.unplaced, []);
  const model = scaleModel(inp, defaultLayout(inp), 0.25, 6);
  assert.equal(model.inp.seatHoles?.[0][0][0], inp.seatHoles![0][0][0] / 4);
});

test('a round sidebar preset can make flat attachment shoulders and keep its interior opening', () => {
  const inp: Inputs = {...base, fullSize: true, tMm: 0.75 * IN, structure: 'parallel',
    seat: [[-9, -9], [9, -9], [9, 9], [-9, 9]],
    leg: [[-6, 0], [6, 0], [6, 16.25], [-6, 16.25]],
    connector: {mode: 'custom', line: [[0, 5], [0, 11]], outline: circle(3),
      holes: [circle(0.75)]}};
  const b = build(inp, {...defaultLayout(inp), spread: 8});
  const sidebar = b.parts.find(p => p.role === 'stretcher')!;
  assert.ok(sidebar);
  assert.equal(material(sidebar).length, 2);
  assert.equal(b.joints.filter(j => j.a === sidebar.id && j.kind === 'tenon').length, 2);
});

test('a short placement mark sets the custom crossbar angle without limiting tenon height', () => {
  const inp: Inputs = {...base, fullSize: true, tMm: 0.75 * IN, structure: 'parallel',
    seat: [[-9, -9], [9, -9], [9, 9], [-9, 9]],
    leg: [[-6, 0], [6, 0], [6, 16.25], [-6, 16.25]],
    connector: {mode: 'custom', line: [[-0.4, 7], [0.4, 7.2]],
      outline: [[-5, -1.4], [5, -1.4], [5, 1.4], [-5, 1.4]]}};
  const layout = {...defaultLayout(inp), spread: 8};
  for (const tusk of [false, true]) {
    const b = build(inp, {...layout, tusk});
    assert.deepEqual(errors(b), []);
    assert.ok(b.parts.some(p => p.role === 'stretcher' && p.connectorFrame));
    assert.equal(b.joints.filter(j => j.kind === (tusk ? 'tusk' : 'tenon')).length, 2);
    assert.equal(b.crossbarPreview, undefined);
  }
  const narrow: Inputs = {...inp, connector: {...inp.connector!, outline: [[-5, -0.4], [5, -0.4], [5, 0.4], [-5, 0.4]]}};
  const invalid = build(narrow, layout);
  assert.ok(invalid.crossbarPreview?.connectorFrame);
  assert.ok(errors(invalid).some(e => e.text.includes('for a tenon')));
  assert.ok(invalid.parts.every(p => p.role !== 'stretcher'));
  const removed = build({...narrow, connector: {...narrow.connector!, mode: 'none'}}, layout);
  assert.equal(removed.crossbarPreview, undefined);
  assert.ok(removed.parts.every(p => p.role !== 'stretcher'));
});

test('custom crossbar centers flush and keyed mortises and previews a missing mark', () => {
  const inp: Inputs = {...base, fullSize: true, tMm: 0.75 * IN, structure: 'parallel',
    seat: [[-9, -9], [9, -9], [9, 9], [-9, 9]],
    leg: [[-6, 0], [6, 0], [6, 16.25], [-6, 16.25]],
    connector: {mode: 'custom', line: [[2, 7], [3, 7]],
      outline: [[-5, -1.5], [5, -1.5], [5, 1.5], [-5, 1.5]]}};
  const layout = {...defaultLayout(inp), spread: 8};
  for (const tusk of [false, true]) {
    const result = build(inp, {...layout, tusk});
    const bar = result.parts.find(part => part.role === 'stretcher')!;
    assert.equal(result.joints.filter(joint => joint.a === bar.id && joint.kind === (tusk ? 'tusk' : 'tenon')).length, 2);
    for (const leg of result.parts.filter(part => part.role === 'leg')) {
      const slot = bounds(leg.cuts[0]);
      assert.ok(Math.abs((slot.lo[0] + slot.hi[0]) / 2) < 0.01);
    }
  }
  const preview = build({...inp, connector: {...inp.connector!, line: undefined}}, layout);
  assert.ok(preview.crossbarPreview);
  assert.ok(preview.parts.every(part => part.role !== 'stretcher'));
});

test('seat tabs are packed together when a centered first slot would block a second', () => {
  const inp: Inputs = {...base, fullSize: true, tMm: 0.75 * IN, structure: 'parallel',
    seat: [[-8, 1], [8, 1], [8, 7], [-8, 7]],
    leg: [[-2, 0], [22, 0], [22, 16.25], [-2, 16.25]],
    connector: {mode: 'none'}};
  const b = build(inp, {...defaultLayout(inp), cx: 0, cy: 0, spread: 8, tabs: 2});
  assert.equal(b.parts[0].cuts.length, 4);
  assert.ok(b.joints.filter(j => j.kind === 'tab').every(j => j.text.endsWith('2 tabs')));
  assert.ok(b.seatContacts.every(({length}) => Math.abs(length / IN - 6) < 0.001), 'seat contact counts the tabs');
});

test('several sheets: each part stays whole on one sheet, and leftovers are reported', () => {
  const lay = defaultLayout(base), b = build(base, lay);
  // A first sheet that only takes the seat (16 × 16 in), then one big enough for the legs and the rest.
  const two: Inputs = {...base, sheetW: 16, sheetH: 16, extraSheets: [{w: 24, h: 30}]};
  const c = cutFiles(b, two);
  assert.equal(c.unplaced.length, 0);
  assert.equal(c.sheets.length, 2);
  assert.deepEqual(c.sheets.map(s => s.source), [0, 1]);
  assert.ok(Math.abs(c.sheets[1].w - 24 * IN) < 1e-9 && Math.abs(c.sheets[1].h - 30 * IN) < 1e-9);
  const placed = c.sheets.flatMap(s => s.placements.map(p => p.id)).sort((x, y) => x - y);
  assert.deepEqual(placed, b.parts.map(p => p.id).sort((x, y) => x - y), 'every part once');
  // Sheets too small for the legs: they are reported, not given a sheet nobody has.
  const small = cutFiles(b, {...base, sheetW: 16, sheetH: 16, extraSheets: [{w: 10, h: 10}]});
  assert.ok(small.unplaced.length > 0);
  assert.ok(small.sheets.every(s => s.source <= 1));
  // One sheet only still behaves as before.
  assert.equal(cutFiles(b, base).sheets.length, 1);
});

test('asymmetrical legs retain their individual outlines and rotate seat slots with their placement lines', () => {
  const panel = (width: number): Pt[] => [[-width / 2, 0], [width / 2, 0], [width / 2, 16.25], [-width / 2, 16.25]];
  const setup: NonNullable<Inputs['asymmetrical']> = {count: 3, identical: false,
    profiles: [{outline: panel(5.5)}, {outline: panel(5.75)}],
    lines: [[[-2, -5], [2, -5]], [[-5.5, 0], [-3.2, 4]], [[3.5, 4], [5.4, 0.4]]]};
  const inp: Inputs = {...base, sheetW: 24, sheetH: 48, fullSize: true, tMm: 0.75 * IN, structure: 'asymmetrical',
    seat: [[-9, -9], [9, -9], [9, 9], [-9, 9]], leg: panel(5.25), asymmetrical: setup};
  // One tab per leg keeps one seat slot per leg, in leg order, for checking each slot's rotation.
  const layout = {...defaultLayout(inp), tabs: 1 as const};
  const b = build(inp, layout);
  assert.deepEqual(errors(b), []);
  const legs = b.parts.filter(p => p.role === 'leg');
  assert.equal(legs.length, 3);
  assert.equal(b.parts[0].cuts.length, 3);
  assert.equal(b.feet.length, 3);
  for (const [index, leg] of legs.entries()) {
    const [[x0, y0], [x1, y1]] = setup.lines[index]!;
    const length = Math.hypot(x1 - x0, y1 - y0);
    const {dx, dy, x, y} = leg.legPose!;
    assert.ok(Math.abs(dx - (x1 - x0) / length) < 1e-9 && Math.abs(dy - (y1 - y0) / length) < 1e-9);
    assert.ok(Math.abs(x / IN - (x0 + x1) / 2) < 1e-9 && Math.abs(y / IN - (y0 + y1) / 2) < 1e-9);
    const [a, c] = b.feet[index];
    assert.ok(Math.abs((c[0] - a[0]) * dy - (c[1] - a[1]) * dx) < 1e-6);
    const slot = b.parts[0].cuts[index][0];
    const edges = slot.map(([px, py], n) => [slot[(n + 1) % slot.length][0] - px, slot[(n + 1) % slot.length][1] - py]);
    assert.ok(edges.some(([u, v]) => Math.abs(u * dy - v * dx) < 1e-6 && Math.abs(Math.hypot(u, v) - 1.5 * IN) < 1e-6));
  }
  const widths = legs.map(leg => {const {lo, hi} = bounds(leg.drawn); return Math.round((hi[0] - lo[0]) / IN * 100);});
  assert.deepEqual(widths, [525, 550, 575]);
  assert.deepEqual(cutFiles(b, inp).unplaced, []);
  const model = scaleModel(inp, layout, 0.25, 6);
  const scaled = build(model.inp, model.lay, {k: 0.25});
  assert.equal(scaled.parts[2].legPose?.dy, legs[1].legPose?.dy);

  const identical: Inputs = {...inp, asymmetrical: {...setup, count: 4, identical: true,
    lines: [...setup.lines, [[-1.5, 6.3], [1.5, 6.3]]]}};
  const four = build(identical, defaultLayout(identical));
  assert.deepEqual(errors(four), []);
  assert.equal(four.parts.filter(p => p.role === 'leg').length, 4);
  assert.deepEqual(four.parts.slice(2).map(p => p.drawn), Array(3).fill(four.parts[1].drawn));

  const colliding = build({...inp, asymmetrical: {...setup, lines: [setup.lines[0], setup.lines[0], setup.lines[2]]}}, layout);
  assert.ok(errors(colliding).some(issue => issue.text.includes('Leg 1 and Leg 2 overlap')));
});

test('crossing asymmetrical legs receive opposing cutouts sized to their angle', () => {
  const angle = Math.PI / 3;
  const inp: Inputs = {...base, sheetW: 24, sheetH: 48, fullSize: true, tMm: 0.75 * IN, structure: 'asymmetrical',
    seat: [[-9, -9], [9, -9], [9, 9], [-9, 9]],
    leg: [[-5, 0], [5, 0], [5, 16.25], [-5, 16.25]],
    asymmetrical: {count: 2, identical: true, profiles: [],
      lines: [[[-2, 0], [2, 0]], [[-2 * Math.cos(angle), -2 * Math.sin(angle)], [2 * Math.cos(angle), 2 * Math.sin(angle)]]]}};
  const b = build(inp, defaultLayout(inp));
  assert.deepEqual(errors(b), []);
  assert.equal(b.joints.filter(joint => joint.kind === 'cross-lap').length, 1);
  const [a, c] = b.parts.filter(part => part.role === 'leg');
  const lower = bounds(a.cuts[0]), upper = bounds(c.cuts[0]);
  const width = inp.tMm * (1 + Math.cos(angle)) / Math.sin(angle);
  assert.ok(Math.abs(lower.hi[0] - lower.lo[0] - width) < 0.001);
  assert.ok(Math.abs(upper.hi[0] - upper.lo[0] - width) < 0.001);
  assert.ok(lower.lo[1] < 0 && upper.hi[1] > b.heightMm && lower.hi[1] === upper.lo[1]);
  assert.ok(fabRegion(a, inp).length > 0 && fabRegion(c, inp).length > 0);
  assert.deepEqual(cutFiles(b, inp).unplaced, []);
});

test('an angled leg ending at the middle of another uses an enclosed tab slot and keeps the receiving foot', () => {
  const inp: Inputs = {...base, sheetW: 24, sheetH: 48, fullSize: true, tMm: 0.75 * IN, structure: 'asymmetrical',
    seat: [[-10, -9], [8, -9], [8, 9], [-10, 9]],
    leg: [[-3, 0], [3.35, 0], [3.35, 16.25], [-3, 16.25]],
    asymmetrical: {count: 2, identical: false,
      profiles: [{outline: [[-5, 0], [5, 0], [5, 16.25], [-5, 16.25]]}],
      lines: [[[-5, 0], [-1, 0]], [[-1, -2], [1, 2]]]}};
  const b = build(inp, defaultLayout(inp));
  assert.deepEqual(errors(b), []);
  assert.ok(b.joints.some(j => j.kind === 'tenon' && j.a === 1 && j.b === 2));
  assert.ok(b.joints.every(j => j.kind !== 'cross-lap'));
  const [donor, receiver] = b.parts.filter(p => p.role === 'leg');
  assert.equal(receiver.cuts.length, 1);
  const slot = bounds(receiver.cuts[0]);
  assert.ok(slot.lo[1] > 0 && slot.hi[1] < b.heightMm - b.t);
  assert.deepEqual(flatEdges(material(receiver), 0), flatEdges(receiver.drawn, 0));
  assert.ok(edgeLength(flatEdges(material(donor), 0)) >= 3 * IN);
  assert.deepEqual(cutFiles(b, inp).unplaced, []);
});

test('a passing full-size build supplies the floor-contact check for a same-stock scale model', () => {
  const inp: Inputs = {...base, fullSize: true, tMm: 0.75 * IN, structure: 'crossed',
    seat: [[-9, -9], [9, -9], [9, 9], [-9, 9]],
    leg: [[-3.4, 0], [3.4, 0], [3.4, 16.25], [-3.4, 16.25]]};
  const layout = {...defaultLayout(inp), slide: 1.25, tabs: 1 as const};
  assert.deepEqual(errors(build(inp, layout)), []);
  const m = scaleModel(inp, layout, 0.25, inp.tMm);
  assert.ok(errors(build(m.inp, m.lay, {k: 0.25})).some(issue => issue.text.includes('Minimum wood width')));
  const modeled = build(m.inp, m.lay, {k: 0.25, fullSizePassed: true});
  assert.ok(!modeled.issues.some(issue => issue.text.includes('Minimum wood width')));
  assert.ok(errors(modeled).some(issue => issue.text.includes('no usable seat tab')));
});

test('a short floor contact on a quarter-scale cut does not inherit the full-size error', () => {
  const inp: Inputs = {...base, fullSize: true, structure: 'crossed', tMm: 5,
    seat: [[-9, -9], [9, -9], [9, 9], [-9, 9]],
    leg: [[-5, 0], [-4, 0], [-3.6, 2], [-3.2, 0], [5, 0], [5, 16.25], [-5, 16.25]]};
  const layout = defaultLayout(inp);
  assert.ok(errors(build(inp, layout)).some(issue => issue.text.includes('foot with less than')));
  const scaled = scaleModel(inp, layout, 0.25, inp.tMm);
  const model = build(scaled.inp, scaled.lay, {k: 0.25});
  assert.deepEqual(errors(model), []);
  assert.deepEqual(cutFiles(model, scaled.inp).unplaced, []);
});

test('full-size seat tabs fit with 0.225 in of wood at the edge', () => {
  const inp: Inputs = {...base, fullSize: true, tMm: 0.75 * IN, structure: 'parallel',
    leg: [[-5, 0], [5, 0], [5, 16.25], [-5, 16.25]], connector: {mode: 'none'}};
  const lay = {...defaultLayout(inp), turn: false, cx: 0, cy: 0, spread: 2};
  const atEdge = (web: number) => {
    const x = lay.spread / 2 + inp.tMm / (2 * IN) + web;
    return build({...inp, seat: [[-x, -9], [x, -9], [x, 9], [-x, 9]]}, lay);
  };
  const passes = atEdge(0.225);
  assert.equal(passes.joints.filter(j => j.kind === 'tab').length, 2);
  assert.ok(!errors(passes).some(issue => issue.text.includes('around a seat slot')));
  assert.ok(errors(atEdge(0.22)).some(issue => issue.text.includes('0.225 in of wood between slots')));
});


test('material inventory skips unusable stock and keeps cut parts off captured blemishes', () => {
  const inp: Inputs = {...base, sheets: [
    {sheetIn: [2, 2], sheetOutline: null, sheetInsetIn: 0, sheetKeepOut: null},
    {sheetIn: [42, 48], sheetOutline: [[0, 0], [40, 0], [42, 48], [0, 48]], sheetInsetIn: 0.125,
      sheetKeepOut: [{kind: 'knot', clearIn: 0.25, outline: [[12, 12], [20, 12], [20, 20], [12, 20]]}]},
  ]};
  const cut = cutFiles(build(inp, defaultLayout(inp)), inp);
  assert.deepEqual(cut.unplaced, []);
  assert.equal(cut.sheets.length, 1);
  const [sheet] = cut.sheets;
  assert.equal(sheet.source, 1, 'cut on the second sheet (the first is too small)');
  assert.equal(sheet.w, 42 * IN);
  assert.ok(sheet.outline);
  assert.ok(area(intersect(sheet.loops, sheet.keepOut!)) < 0.001);
});

test('cut-sheet search retries sheet order and distinguishes an incomplete search from a proven size failure', () => {
  const b = build(base, defaultLayout(base));
  const [first, second] = b.parts;
  const part = (original: typeof first, w: number, h: number) => ({
    ...original, grain: 'any' as const, cuts: [], body: rectRegion(0, 0, w * IN, h * IN),
  });
  const buildToPack = {...b, parts: [part(first, 7, 7), part(second, 11, 2)]};
  const sheet = (w: number, h: number) => ({
    sheetIn: [w, h] as [number, number], sheetOutline: null, sheetInsetIn: 0, sheetKeepOut: null,
  });

  const incomplete = cutFiles(buildToPack, {...base, sheets: [sheet(12, 8)]});
  assert.equal(incomplete.unplaced.length, 1);
  assert.equal(incomplete.fitFailure, undefined);

  const retried = cutFiles(buildToPack, {...base, sheets: [sheet(12, 8), sheet(8, 8)]});
  assert.deepEqual(retried.unplaced, []);
  assert.deepEqual(retried.sheets.map(s => [s.source, s.placements[0].id]), [[0, second.id], [1, first.id]]);

  const tooSmall = cutFiles(buildToPack, {...base, sheets: [sheet(8, 8)]});
  assert.deepEqual(tooSmall.unplaced, [second.name]);
  assert.match(tooSmall.fitFailure ?? '', /too small/);

  const tooLittleArea = cutFiles({...buildToPack, parts: [part(first, 7, 7), part(second, 7, 7)]},
    {...base, sheets: [sheet(8, 8)]});
  assert.match(tooLittleArea.fitFailure ?? '', /more material area/);
});

test('the layout checks every sheet and saves the large clean panel', () => {
  const b = build(base, defaultLayout(base));
  const [first, second] = b.parts;
  const part = (original: typeof first) => ({
    ...original, grain: 'any' as const, cuts: [], body: rectRegion(0, 0, 4 * IN, 4 * IN),
  });
  const inp = {...base, sheetW: 48, sheetH: 24, extraSheets: [{w: 2, h: 2}, {w: 10, h: 6}]};
  const packed = cutFiles({...b, parts: [part(first), part(second)]}, inp);
  assert.deepEqual(packed.unplaced, []);
  assert.deepEqual(packed.sheets.map(sheet => sheet.source), [2]);
  assert.ok(packed.sheets[0].offcutArea > 0);
});

test('the offcut score keeps the clean sheet whole when a marked sheet has room', () => {
  const b = build(base, defaultLayout(base));
  const part = {...b.parts[0], grain: 'any' as const, cuts: [], body: rectRegion(0, 0, 4 * IN, 4 * IN)};
  const clean = {sheetIn: [20, 10] as [number, number], sheetOutline: null, sheetInsetIn: 0, sheetKeepOut: null};
  const defect = {kind: 'knot' as const, clearIn: 0.25, outline: [[9, 0], [11, 0], [11, 10], [9, 10]] as Pt[]};
  const cut = cutFiles({...b, parts: [part]}, {...base, sheets: [clean, {...clean, sheetKeepOut: [defect]}]});
  assert.deepEqual(cut.unplaced, []);
  assert.deepEqual(cut.sheets.map(sheet => sheet.source), [1]);
  assert.ok(area(intersect(cut.sheets[0].loops, cut.sheets[0].keepOut!)) < 0.001);
});

test('manual cut-sheet moves update the cut files and respect stock, defects and adjacent parts', () => {
  const b = build(base, defaultLayout(base));
  const parts = b.parts.slice(0, 2).map(part => ({
    ...part, grain: 'any' as const, cuts: [], body: rectRegion(0, 0, 4 * IN, 4 * IN),
  }));
  const toCut = {...b, parts};
  const inp: Inputs = {...base, method: 'cnc', sheets: [{
    sheetIn: [24, 12], sheetInsetIn: 0, sheetOutline: [[0, 0], [24, 0], [24, 12], [0, 12]],
    sheetKeepOut: [{kind: 'knot', clearIn: 0.25, outline: [[12, 0], [14, 0], [14, 12], [12, 12]]}],
  }]};
  const initial = nestParts(toCut, inp);
  const original = cutFiles(toCut, inp, 'Stool', undefined, initial).sheets[0];
  const [part, other] = original.parts;
  const landAt = (x: number, y: number) => moveCutPart(initial, toCut, inp, original.source, part.id, x - part.x, y - part.y);

  assert.equal(landAt(12 * IN, 2 * IN), initial, 'a marked defect blocks the drop');
  assert.equal(landAt(23 * IN, 2 * IN), initial, 'a drop cannot cross the sheet boundary');
  assert.equal(landAt(other.x, other.y), initial, 'parts cannot overlap');

  const moved = landAt(19 * IN, 2 * IN);
  assert.notEqual(moved, initial);
  const after = cutFiles(toCut, inp, 'Stool', undefined, moved).sheets[0];
  assert.ok(Math.abs(after.parts[0].x - 19 * IN) < 0.001 && Math.abs(after.parts[0].y - 2 * IN) < 0.001);
  assert.deepEqual(after.parts[1], other);
  assert.notEqual(after.svg, original.svg);
  assert.notEqual(after.dxf, original.dxf);
  assert.notEqual(after.outside, original.outside);
});

test('Shapeoko downloads use a 48 inch bed and reject parts beyond its travel', () => {
  const b = build(base, defaultLayout(base));
  const part = {...b.parts[0], grain: 'any' as const, cuts: [], body: rectRegion(0, 0, 10 * IN, 5 * IN)};
  const inp: Inputs = {...base, method: 'cnc', sheets: [{
    sheetIn: [60, 20], sheetInsetIn: 0, sheetOutline: null, sheetKeepOut: null,
  }]};
  const cut = cutFiles({...b, parts: [part]}, inp);
  assert.deepEqual(cut.unplaced, []);
  const [sheet] = cut.sheets;
  for (const svg of [sheet.inside, sheet.outside]) {
    assert.match(svg!, /width="1219\.2mm" height="1219\.2mm"/);
  }
  const firstPath = sheet.outside!.match(/<path d="([^"]+)"/)![1];
  const ys = (firstPath.match(/-?\d+(?:\.\d+)?/g) ?? []).filter((_, i) => i % 2 === 1).map(Number);
  assert.ok(Math.abs(Math.max(...ys) - (48 * IN - sheet.parts[0].y)) < 0.02);
  assert.match(sheet.dxf, /\$EXTMAX\s+10\s+1219\.200\s+20\s+1219\.200/);
  assert.match(cncInstructions(cut, inp, 'Stool', 'stool'), /select Shapeoko 5 Pro.*width and height to 48 in each/);
  const tooLong = {...part, body: rectRegion(0, 0, 49 * IN, 5 * IN)};
  const rejected = cutFiles({...b, parts: [tooLong]}, inp);
  assert.deepEqual(rejected.unplaced, [part.name]);
  assert.match(rejected.fitFailure!, /48 × 48 in bed/);
});

test('a passing full-size stool carries contact validation into its quarter-scale export', () => {
  const inp: Inputs = {...base, fullSize: true, structure: 'parallel', tMm: 0.75 * IN, fitMm: 0.2,
    seat: [[-9, -9], [9, -9], [9, 9], [-9, 9]],
    leg: [[-2.255, 0], [2.255, 0], [2.255, 16.25], [-2.255, 16.25]],
    connector: {mode: 'none'}};
  const layout = {...defaultLayout(inp), spread: 8, tabs: 1 as const};
  assert.deepEqual(errors(build(inp, layout)), []);
  const m = scaleModel(inp, layout, 0.25, 5.05);
  // A seat tab counts as edge connection, so the model keeps its seat contact like the full-size stool.
  const model = build(m.inp, m.lay, {k: 0.25, fullSizePassed: true});
  assert.ok(!errors(model).some(issue => issue.text.includes('of seat contact')), 'the model keeps its seat contact');
  assert.deepEqual(errors(model), []);
  assert.deepEqual(cutFiles(model, m.inp).unplaced, []);

  const blocked = build({...m.inp, seat: [[-1, -1], [1, -1], [1, 1], [-1, 1]]}, m.lay, {k: 0.25, fullSizePassed: true});
  assert.ok(errors(blocked).length > 0, 'a seat too small for the legs stays an error');
});
