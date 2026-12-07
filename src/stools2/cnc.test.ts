import {before, test} from 'node:test';
import assert from 'node:assert/strict';
import {area, bounds, contains, difference, initKernel, intersect, offset, opening, rectRegion, region} from '../flatpack/region.js';
import {checkCnc, circle, dogbones, fixCnc} from './cnc.js';
import {build, DEFAULT_INPUTS, defaultLayout, errors, IN, material, type Inputs, type Pt} from './engine.js';
import {cncInstructions, cutFiles, fabRegion, fitStrip, LASER_STROKE_MM} from './fab.js';

before(async () => { await initKernel(); });

const ring = (r: number, n = 72): Pt[] => Array.from({length: n}, (_, k) => [r * Math.cos((2 * Math.PI * k) / n), r * Math.sin((2 * Math.PI * k) / n)]);
const slab = (w: number, h: number): Pt[] => [[-w / 2, 0], [w / 2, 0], [w / 2, h], [-w / 2, h]];
const base: Inputs = {...DEFAULT_INPUTS, seat: ring(7), leg: slab(10, 17)};
/** Where a bit of radius r can reach: the void round the part (within its bounds, grown), opened by r. */
function reachable(fab: ReturnType<typeof material>, r: number) {
  const b = bounds(fab), frame = rectRegion(b.lo[0] - 20, b.lo[1] - 20, b.hi[0] + 20, b.hi[1] + 20);
  return opening(difference(frame, fab), r * 0.98);
}

test('laser cut lines are 0.1 pt in Illustrator units (1 unit = 1 mm)', () => {
  const b = build(base, defaultLayout(base));
  const c = cutFiles(b, base);
  const widths = [...c.sheets[0].svg.matchAll(/stroke="#ff0000" stroke-width="([\d.]+)"/g)].map(m => Number(m[1]));
  assert.ok(widths.length > 0);
  for (const w of widths) assert.ok(Math.abs(w * (72 / 25.4) - 0.1) < 0.001, `${w} mm`);
  assert.ok(Math.abs(LASER_STROKE_MM - 0.03528) < 1e-4);
});

test('CNC: slots narrower than the bit are an error; a smaller bit clears it', () => {
  const thin: Inputs = {...base, tMm: 5.6, method: 'cnc', bitMm: 6.35, fitMm: 0.2};
  assert.ok(errors(build(thin, defaultLayout(thin))).some(e => /narrower than the/.test(e.text)));
  const small: Inputs = {...thin, bitMm: 3.175};
  assert.ok(!errors(build(small, defaultLayout(small))).some(e => /narrower than the/.test(e.text)));
});

test('CNC: every corner of every joint cut is reachable by the bit (dogboned), and files are at part size', () => {
  const inp: Inputs = {...base, method: 'cnc', bitMm: 6.35, fitMm: 0.2};
  const b = build(inp, defaultLayout(inp));
  assert.deepEqual(errors(b).filter(e => /narrower/.test(e.text)), []);
  const r = 6.35 / 2;
  for (const p of b.parts) {
    const fab = fabRegion(p, inp);
    const reach = reachable(fab, r);
    for (const c of p.cuts) for (const l of offset(c, inp.fitMm / 2, 'Miter')) for (const v of l) {
      if (!contains(material(p), [v[0] + 0.01, v[1] + 0.01]) && !contains(material(p), [v[0] - 0.01, v[1] - 0.01]) && !contains(material(p), [v[0] + 0.01, v[1] - 0.01]) && !contains(material(p), [v[0] - 0.01, v[1] + 0.01])) continue; // a corner out past the part's edge
      assert.ok(area(intersect(circle(v[0], v[1], 0.4), reach)) > 0, `${p.name} corner ${v.map(x => x.toFixed(1))}`);
    }
    // No kerf offset: away from dogbones, the outline is the part's own material.
    assert.ok(area(difference(fab, material(p, inp.fitMm))) < 1e-6);
    void r;
  }
  const c = cutFiles(b, inp, 'Test');
  const s = c.sheets[0];
  assert.ok(s.inside && s.outside);
  assert.ok(/stroke="#0000ff"/.test(s.inside!) && /stroke="#ff0000"/.test(s.outside!));
  assert.equal(s.labels.length, 0, 'no engraving on router files');
  // Both files are the size of the whole sheet so they line up on import.
  const size = (svg: string) => /viewBox="([^"]+)"/.exec(svg)![1];
  assert.equal(size(s.inside!), size(s.outside!));
  const text = cncInstructions(c, inp, 'Test', 'test');
  assert.match(text, /test-sheet1-inside\.svg/);
  assert.match(text, /INSIDE the line/);
  assert.match(text, /3\/4 in plywood/);
  assert.ok(fitStrip(inp).includes('<g id="cut">'));
});

test('drawing check: a notch narrower than the bit and a small hole are found; the fix clears them and keeps the hole', () => {
  const bit = 6.35;
  // A 100 × 60 mm plate with a 3 mm wide, 30 mm deep notch and a 4 mm hole.
  const notch = rectRegion(48.5, 30, 51.5, 60.5);
  const hole = circle(20, 20, 2, 24);
  const plate = difference(rectRegion(0, 0, 100, 60), notch, hole);
  const c = checkCnc(plate, bit);
  assert.equal(c.ok, false);
  assert.ok(c.spots.length >= 2);
  const f = fixCnc(plate, bit)!;
  assert.ok(f, 'fixed');
  assert.ok(checkCnc(f.region, bit).ok);
  assert.equal(f.region.filter(l => l.reduce((s, a, i) => { const b = l[(i + 1) % l.length]; return s + a[0] * b[1] - b[0] * a[1]; }, 0) < 0).length, 1, 'still one hole');
  // Small change: well under a tenth of the plate.
  assert.ok(area(f.changed) < 0.1 * area(plate), `${area(f.changed)}`);
  // A plain rectangle with only sharp corners is already cuttable (the bit rounds inside corners itself).
  assert.ok(checkCnc(region([[[0, 0], [80, 0], [80, 40], [40, 40], [40, 80], [0, 80]]]), bit).ok);
});

test('drawing fix never changes a protected area', () => {
  const bit = 6.35, notch = rectRegion(48.5, 30, 51.5, 60.5);
  const plate = difference(rectRegion(0, 0, 100, 60), notch);
  const keep = rectRegion(40, 25, 60, 61);
  const f = fixCnc(plate, bit, [keep]);
  if (f) assert.ok(area(intersect(f.changed, keep)) < 1e-6);
});

test('dogbones cut a disc of the bit into every corner of a rectangular slot', () => {
  const slot = rectRegion(10, 10, 16, 40), mat = difference(rectRegion(0, 0, 30, 50), slot);
  const out = dogbones(mat, slot, 6.35);
  assert.ok(out.count >= 4);
  const reach = reachable(out.region, 6.35 / 2);
  for (const v of slot[0]) assert.ok(area(intersect(circle(v[0], v[1], 0.3), reach)) > 0, `corner ${v}`);
  // Without dogbones the bit cannot reach the corners.
  const bare = reachable(mat, 6.35 / 2);
  assert.ok(slot[0].every(v => area(intersect(circle(v[0], v[1], 0.3), bare)) === 0));
  assert.ok(area(out.region) < area(mat));
  void IN;
});

test('drawing check: a smooth freehand edge is not flagged, even where the bit leaves a long hairline', () => {
  // A leg like a designer's screenshot (handles at 60 px to the inch, smooth curves through them, mirrored): an arch
  // opening whose walls curve gently into a notched top. The bit rounds those walls by a hair (well under a tenth
  // of a millimetre) along a curve over an inch long, which a convex-hull width used to read as a 4 mm gap.
  type P = [number, number];
  const px: P[] = [[450, 48], [287, 48], [143, 99], [63, 175], [40, 254], [126, 516], [8, 778], [85, 1025], [176, 1025], [200, 1005], [292, 906], [329, 823], [342, 720], [341, 600], [350, 497], [370, 488], [450, 557]];
  const pts = px.map(([x, y]): P => [((x - 450) / 60) * 25.4, ((1025 - y) / 60) * 25.4]);
  const half: P[] = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)], p1 = pts[i], p2 = pts[i + 1], p3 = pts[Math.min(pts.length - 1, i + 2)];
    for (let k = 0; k < 12; k++) { const t = k / 12, t2 = t * t, t3 = t2 * t; half.push([0, 1].map(j => 0.5 * (2 * p1[j] + (-p0[j] + p2[j]) * t + (2 * p0[j] - 5 * p1[j] + 4 * p2[j] - p3[j]) * t2 + (-p0[j] + 3 * p1[j] - 3 * p2[j] + p3[j]) * t3)) as P); }
  }
  half.push(pts[pts.length - 1]);
  const leg = region([[...half, ...half.slice(1, -1).reverse().map(([x, y]): P => [-x, y])]]);
  for (const bit of [3.175, 6.35]) {
    const c = checkCnc(leg, bit);
    assert.ok(c.spots.every(s => Math.abs(s.at[0]) > 3 * 25.4), `${bit} mm bit flags the arch walls: ${c.spots.map(s => s.at.map(v => (v / 25.4).toFixed(2)).join(',')).join(' ')}`);
  }
});
