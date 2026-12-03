import {test} from 'node:test';
import assert from 'node:assert/strict';
import {defectSpots, rectify} from './defectsCv';
import {CELLS, cellBlack, detectMarker, grayOf} from './marker';
import {MARKER_IN, centroid, homography, invert, measureSheet, project, sheetUse, type Defect, type H, type Pt, type Quad} from './photoScale';
import {findSheet} from './sheetEdge';

type RGB = [number, number, number];
const WOOD: RGB = [205, 168, 118], FLOOR: RGB = [92, 96, 104], PAPER: RGB = [238, 237, 232];
interface Mark {at: Pt; r: number; color: RGB; box?: boolean}
/** Drill holes, a nail head and a stain, in sheet inches (the marker's frame). */
const MARKS: Mark[] = [
  {at: {x: 10, y: -4}, r: 0.2, color: [35, 30, 28]},
  {at: {x: -5, y: 12}, r: 0.2, color: [35, 30, 28]},
  {at: {x: 11, y: 16}, r: 0.2, color: [35, 30, 28]},
  {at: {x: -4, y: -3}, r: 0.09, color: [90, 92, 96]},
  {at: {x: 4, y: 15}, r: 1.0, color: [150, 112, 78], box: true},
];
const inMark = (p: Pt, m: Mark) => (m.box ? Math.abs(p.x - m.at.x) < m.r * 1.4 && Math.abs(p.y - m.at.y) < m.r * 0.8 : Math.hypot(p.x - m.at.x, p.y - m.at.y) < m.r);

function spansAt(poly: Pt[], y: number): [number, number][] {
  const xs: number[] = [];
  poly.forEach((a, i) => { const b = poly[(i + 1) % poly.length]; if ((a.y > y) !== (b.y > y)) xs.push(a.x + ((y - a.y) * (b.x - a.x)) / (b.y - a.y)); });
  xs.sort((a, b) => a - b);
  const out: [number, number][] = [];
  for (let k = 0; k + 1 < xs.length; k += 2) out.push([xs[k], xs[k + 1]]);
  return out;
}

function scene(toImg: H, w: number, h: number, sheet: Pt[], marks: Mark[]): Uint8ClampedArray {
  const toPlane = invert(toImg), poly = sheet.map(p => project(toImg, p)), out = new Uint8ClampedArray(w * h * 4);
  let seed = 5;
  const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296 - 0.5; };
  for (let y = 0; y < h; y++) {
    const rows = [y + 0.25, y + 0.75].map(yy => spansAt(poly, yy));
    for (let x = 0; x < w; x++) {
      const c = [0, 0, 0];
      for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) {
        const px = x + 0.25 + i * 0.5, py = y + 0.25 + j * 0.5, p = project(toPlane, {x: px, y: py});
        let col: RGB;
        if (p.x >= 0 && p.y >= 0 && p.x < MARKER_IN && p.y < MARKER_IN) col = cellBlack(Math.floor((p.x / MARKER_IN) * CELLS), Math.floor((p.y / MARKER_IN) * CELLS)) ? [28, 28, 30] : PAPER;
        else if (p.x >= -1.25 && p.x < MARKER_IN + 1.25 && p.y >= -0.6 && p.y < MARKER_IN + 3.4) col = PAPER;
        else if (inSpans(rows[j], px)) {
          const mk = marks.find(m => inMark(p, m));
          if (mk) col = mk.color;
          else { const g = 10 * Math.sin(p.y * 2.3 + 1.5 * Math.sin(p.x * 0.35)); col = [WOOD[0] + g, WOOD[1] + g, WOOD[2] + g * 0.7]; }
        } else { const t = 6 * Math.sin(px * 0.21) * Math.sin(py * 0.17); col = [FLOOR[0] + t, FLOOR[1] + t, FLOOR[2] + t]; }
        for (let k = 0; k < 3; k++) c[k] += col[k] / 4;
      }
      const n = rnd() * 6;
      for (let k = 0; k < 3; k++) out[(y * w + x) * 4 + k] = c[k] + n;
      out[(y * w + x) * 4 + 3] = 255;
    }
  }
  return out;
}
const inSpans = (sp: [number, number][], x: number) => sp.some(([a, b]) => x >= a && x < b);

const W = 1400, Hh = 1100;
const toImg = homography([{x: -15, y: -12}, {x: 21, y: -12}, {x: 21, y: 26}, {x: -15, y: 26}], [{x: 160, y: 70}, {x: 1260, y: 60}, {x: 1340, y: 1060}, {x: 70, y: 1040}]);
const RECT = [{x: -9, y: -9}, {x: 15, y: -9}, {x: 15, y: 21}, {x: -9, y: 21}];
const BROKEN = [{x: -9, y: -9}, {x: 15, y: -9}, {x: 15, y: 14}, {x: 9, y: 21}, {x: -9, y: 21}];

function measured(sheet: Pt[], marks: Mark[]) {
  const rgba = scene(toImg, W, Hh, sheet, marks), marker = detectMarker(grayOf(rgba, W, Hh))!;
  const outline = findSheet(rgba, W, Hh, marker)!.outline;
  const m = measureSheet({marker: {corners: marker, auto: true}, markerIn: MARKER_IN, outline})!;
  return {rgba, marker, outline, m};
}

test('the colour pass finds drill holes, a nail and a stain on a top-down map, and little else', () => {
  const {rgba, marker, m} = measured(RECT, MARKS);
  const map = rectify(rgba, W, Hh, m.frame, m.poly[1].x, m.poly[2].y, m.poly);
  assert.ok(map.ppi > 30 && map.w <= 1600 && map.h <= 1600);
  const toSheet = invert(m.frame), mk = marker.map(p => project(toSheet, p)) as Quad;
  const {spots, hiddenSqIn} = defectSpots(map, m.poly, mk, MARKER_IN);
  assert.ok(hiddenSqIn > 60 && hiddenSqIn < 100, `the page hides ${hiddenSqIn.toFixed(0)} sq in`);
  // Each mark, carried into the sheet's frame, sits in some spot's box.
  for (const mark of MARKS) {
    const at = project(toSheet, project(toImg, mark.at));
    const hit = spots.find(s => at.x >= s.box.x - 0.1 && at.x <= s.box.x + s.box.w + 0.1 && at.y >= s.box.y - 0.1 && at.y <= s.box.y + s.box.h + 0.1);
    assert.ok(hit, `mark at (${mark.at.x}, ${mark.at.y}) found`);
    if (mark.color[0] < 60) assert.ok(hit!.dark, 'a drill hole reads as dark');
  }
  assert.ok(spots.length <= MARKS.length + 3, `${spots.length} spots for ${MARKS.length} marks`);
  assert.deepEqual(spots.map(s => s.id), spots.map((_, k) => k + 1));
});

test('a clean sheet gives no spots', () => {
  const {rgba, marker, m} = measured(RECT, []);
  const map = rectify(rgba, W, Hh, m.frame, m.poly[1].x, m.poly[2].y, m.poly);
  const toSheet = invert(m.frame);
  assert.ok(defectSpots(map, m.poly, marker.map(p => project(toSheet, p)) as Quad, MARKER_IN).spots.length <= 1);
});

/** Defects as small squares round points on the sheet (marker inches), in photo pixels. */
const defectsAt = (pts: Pt[], keep = true): Defect[] => pts.map((p, k) => {
  const c = project(toImg, p);
  return {id: `d${k}`, kind: 'hole', img: [{x: c.x - 4, y: c.y - 4}, {x: c.x + 4, y: c.y - 4}, {x: c.x + 4, y: c.y + 4}, {x: c.x - 4, y: c.y + 4}], by: 'hand', structural: true, keep, note: '', approx: false};
});
const tri = (a: Pt, b: Pt, c: Pt) => Math.sign((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x));

for (const [name, sheet] of [['a rectangle', RECT], ['a broken sheet', BROKEN]] as const) {
  test(`defects keep their places on ${name}, not mirrored`, () => {
    const {m} = measured(sheet, []);
    const pts = [{x: 2, y: -6}, {x: 12, y: 3}, {x: -6, y: 16}];
    const use = sheetUse(m, [...defectsAt(pts), ...defectsAt([{x: 0, y: 10}], false), ...defectsAt([{x: 40, y: 40}])]);
    assert.equal(m.kind, name === 'a rectangle' ? 'rect' : 'shape');
    assert.equal(use.sheetKeepOut?.length, 3, 'the one let through and the one off the sheet are not kept out');
    const Hs = use.sheetIn[1], at = use.sheetKeepOut!.map(k => centroid(k.outline.map(([x, y]) => ({x, y: Hs - y}))));
    for (let i = 0; i < 3; i++) for (let j = i + 1; j < 3; j++) {
      const want = Math.hypot(pts[i].x - pts[j].x, pts[i].y - pts[j].y), got = Math.hypot(at[i].x - at[j].x, at[i].y - at[j].y);
      assert.ok(Math.abs(got - want) < 0.15, `distance ${got.toFixed(2)} in against ${want.toFixed(2)}`);
    }
    assert.equal(tri(at[0], at[1], at[2]), tri(pts[0], pts[1], pts[2]), 'same handedness: not mirrored');
    for (const k of use.sheetKeepOut!) assert.ok(k.clearIn >= 0.125);
  });
}

test('metal is kept clear even when let through', () => {
  const {m} = measured(RECT, []);
  const nail = {...defectsAt([{x: 3, y: 12}], false)[0], kind: 'metal' as const};
  const use = sheetUse(m, [nail]);
  assert.equal(use.sheetKeepOut?.length, 1);
  assert.ok(use.sheetKeepOut![0].clearIn >= 0.375);
});
