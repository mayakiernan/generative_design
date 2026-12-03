import {test} from 'node:test';
import assert from 'node:assert/strict';
import {CELLS, CENTER, cellBlack, detectMarker, markerPage, type Gray} from './marker';
import {MARKER_IN, dist, homography, invert, keyShapes, measureSheet, project, usable, type H, type Pt, type Quad, type SheetPhoto} from './photoScale';

/**
 * A synthetic photo: a sheet of plywood on a darker floor, the printed page on the sheet, the marker on the page,
 * seen through `toImg` (sheet inches → pixels). Each pixel averages a 3 × 3 grid of samples, as a lens blurs edges.
 */
function photo(toImg: H, w: number, h: number, sheet: {w: number; h: number}, opts: {noise?: number; light?: (x: number, y: number) => number} = {}): Gray {
  const toPlane = invert(toImg), d = new Uint8Array(w * h);
  let seed = 7;
  const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296 - 0.5; };
  const paint = (p: Pt) => {
    if (p.x >= 0 && p.y >= 0 && p.x < MARKER_IN && p.y < MARKER_IN) return cellBlack(Math.floor((p.x / MARKER_IN) * CELLS), Math.floor((p.y / MARKER_IN) * CELLS)) ? 25 : 238;
    if (p.x >= -1.25 && p.x < MARKER_IN + 1.25 && p.y >= -0.6 && p.y < MARKER_IN + 3.4) return 236;
    const sx = p.x + 9, sy = p.y + 9;
    if (sx >= 0 && sy >= 0 && sx < sheet.w && sy < sheet.h) return 172 + 12 * Math.sin(sy * 3.1 + Math.sin(sx * 0.4));
    return 70;
  };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let s = 0;
    for (let j = 0; j < 3; j++) for (let i = 0; i < 3; i++) s += paint(project(toPlane, {x: x + (i + 0.5) / 3, y: y + (j + 0.5) / 3}));
    const v = (s / 9) * (opts.light?.(x / w, y / h) ?? 1) + rnd() * (opts.noise ?? 6);
    d[y * w + x] = Math.max(0, Math.min(255, Math.round(v)));
  }
  return {w, h, d};
}

/** Sheet inches (origin at the marker's printed top left, the sheet's corner at (-9, -9)) → pixels. */
const view = (sheet: {w: number; h: number}, img: Pt[]) => homography([{x: -9, y: -9}, {x: sheet.w - 9, y: -9}, {x: sheet.w - 9, y: sheet.h - 9}, {x: -9, y: sheet.h - 9}], img);
const truth = (toImg: H): Quad => [{x: 0, y: 0}, {x: MARKER_IN, y: 0}, {x: MARKER_IN, y: MARKER_IN}, {x: 0, y: MARKER_IN}].map(p => project(toImg, p)) as Quad;
const sheetCorners = (toImg: H, s: {w: number; h: number}): Quad => [{x: -9, y: -9}, {x: s.w - 9, y: -9}, {x: s.w - 9, y: s.h - 9}, {x: -9, y: s.h - 9}].map(p => project(toImg, p)) as Quad;
const worst = (a: Quad, b: Quad) => Math.max(...a.map((p, i) => dist(p, b[i])));

test('the marker pattern has no turn or mirror that looks like itself', () => {
  const grid = (c: number[]) => [0, 1, 2].map(j => [0, 1, 2].map(i => c[j * 3 + i]));
  const turn = (g: number[][]) => g.map((_, r) => g.map((__, c) => g[2 - c][r]));
  const flip = (g: number[][]) => g.map(row => [...row].reverse());
  const key = (g: number[][]) => g.flat().join('');
  const g0 = grid(CENTER), seen = new Set<string>();
  let g = g0;
  for (let k = 0; k < 4; k++) { seen.add(key(g)); seen.add(key(flip(g))); g = turn(g); }
  assert.equal(seen.size, 8);
});

test('the print page sizes the marker in inches', () => {
  const html = markerPage();
  assert.match(html, /width="6in" height="6in"/);
  assert.match(html, /100%/);
});

const SQUARE = {w: 24, h: 24};
const cases: {name: string; sheet: {w: number; h: number}; img: Pt[]; w: number; h: number; tol: number; tolIn: number; light?: (x: number, y: number) => number}[] = [
  {name: 'from straight above', sheet: SQUARE, img: [{x: 100, y: 60}, {x: 820, y: 60}, {x: 820, y: 780}, {x: 100, y: 780}], w: 960, h: 840, tol: 0.4, tolIn: 0.25},
  {name: 'turned 25 degrees', sheet: SQUARE, img: [{x: 300, y: 40}, {x: 920, y: 330}, {x: 630, y: 950}, {x: 10, y: 660}], w: 960, h: 1000, tol: 0.4, tolIn: 0.25},
  {name: 'in strong perspective', sheet: SQUARE, img: [{x: 260, y: 120}, {x: 700, y: 110}, {x: 940, y: 690}, {x: 30, y: 700}], w: 980, h: 740, tol: 0.5, tolIn: 0.4},
  {name: 'a 4 × 8 ft sheet from a distance, unevenly lit', sheet: {w: 96, h: 48}, img: [{x: 40, y: 200}, {x: 1240, y: 170}, {x: 1260, y: 760}, {x: 30, y: 780}], w: 1300, h: 900, tol: 0.5, tolIn: 1.6, light: (x, y) => 0.7 + 0.45 * x * (1 - 0.3 * y)},
];

for (const c of cases) {
  test(`finds the marker and measures the sheet: ${c.name}`, () => {
    const toImg = view(c.sheet, c.img), g = photo(toImg, c.w, c.h, c.sheet, {light: c.light});
    const found = detectMarker(g);
    assert.ok(found, 'marker found');
    const err = worst(found, truth(toImg));
    assert.ok(err < c.tol, `corners within ${c.tol} px (worst ${err.toFixed(2)} px)`);
    const size = measureSheet({marker: {corners: found, auto: true}, markerIn: MARKER_IN, outline: sheetCorners(toImg, c.sheet)});
    assert.ok(size);
    assert.equal(size.kind, 'rect');
    const want = [Math.max(c.sheet.w, c.sheet.h), Math.min(c.sheet.w, c.sheet.h)], got = [Math.max(size.w, size.h), Math.min(size.w, size.h)];
    for (let k = 0; k < 2; k++) assert.ok(Math.abs(got[k] - want[k]) / want[k] < 0.003, `size ${got[k].toFixed(3)} in against ${want[k]} in`);
    assert.ok(size.off!.side < 0.01 && size.off!.angleDeg < 0.5, `marker off square by ${(size.off!.side * 100).toFixed(2)}% and ${size.off!.angleDeg.toFixed(2)}°`);
    assert.ok(size.spread > 0 && size.spread < c.tolIn, `spread ${size.spread.toFixed(3)} in`);
    for (let k = 0; k < 2; k++) assert.ok(Math.abs(got[k] - want[k]) <= Math.max(size.spread, 0.05), `error ${(got[k] - want[k]).toFixed(3)} in within the reported spread ${size.spread.toFixed(3)} in`);
  });
}

test('the corner order of the marker follows the print, so the key is drawn the right way round', () => {
  const c = cases[1], toImg = view(c.sheet, c.img), found = detectMarker(photo(toImg, c.w, c.h, c.sheet))!;
  assert.ok(dist(found[0], project(toImg, {x: 0, y: 0})) < 0.5);
});

test('finds nothing in a photo with no marker, or with only a plain black square', () => {
  const toImg = view(SQUARE, cases[0].img), plain = photo(toImg, 400, 360, SQUARE);
  // Paint a hollow black square with an empty middle where the marker would be.
  const toPlane = invert(toImg);
  for (let y = 0; y < plain.h; y++) for (let x = 0; x < plain.w; x++) {
    const p = project(toPlane, {x: x + 0.5, y: y + 0.5});
    if (p.x >= 0 && p.y >= 0 && p.x < 6 && p.y < 6) plain.d[y * plain.w + x] = p.x < 6 / 7 || p.y < 6 / 7 || p.x > 36 / 7 || p.y > 36 / 7 ? 25 : 238;
  }
  assert.equal(detectMarker(plain), null);
  const noise = {w: 300, h: 200, d: new Uint8Array(300 * 200).map((_, i) => (i * 2654435761) % 251)};
  assert.equal(detectMarker(noise), null);
});

test('a print that came out smaller is measured with its real size', () => {
  const c = cases[0], toImg = view(c.sheet, c.img), m = truth(toImg), s = sheetCorners(toImg, c.sheet);
  // Told the marker is 5.8 in when it is 6, the sheet reads 5.8/6 of its size.
  const size = measureSheet({marker: {corners: m, auto: true}, markerIn: 5.8, outline: s})!;
  assert.ok(Math.abs(size.w - 24 * (5.8 / 6)) < 0.01);
});

test('a marker placed wrong shows up as off square', () => {
  const c = cases[0], toImg = view(c.sheet, c.img), m = truth(toImg), s = sheetCorners(toImg, c.sheet);
  const bad = [m[0], {x: m[1].x + 12, y: m[1].y + 9}, m[2], m[3]] as Quad;
  const size = measureSheet({marker: {corners: bad, auto: false}, markerIn: 6, outline: s})!;
  assert.ok(size.kind === 'shape' || size.off!.side > 0.03 || size.off!.angleDeg > 2, 'a marker placed wrong no longer reads the sheet as a square rectangle');
});

test('an outline keeps its own order: a crossed outline is refused, not reordered', () => {
  const c = cases[2], toImg = view(c.sheet, c.img), s = sheetCorners(toImg, c.sheet), m = truth(toImg);
  assert.ok(measureSheet({marker: {corners: m, auto: true}, markerIn: 6, outline: s}));
  assert.equal(measureSheet({marker: {corners: m, auto: true}, markerIn: 6, outline: [s[0], s[2], s[1], s[3]]}), null);
});

test('the size to design for rounds down to 1/8 in after the spread', () => {
  assert.equal(usable(23.97, 0.1), 23.75);
  assert.equal(usable(24.2, 0.05), 24.125);
  assert.equal(usable(24, 0), 24);
});

test('the length key rules a grid on the sheet and labels each edge', () => {
  const c = cases[0], toImg = view(c.sheet, c.img);
  const p: SheetPhoto = {id: 'p', name: 'sheet', w: c.w, h: c.h, at: 0, marker: {corners: truth(toImg), auto: true}, markerIn: 6, outline: sheetCorners(toImg, c.sheet), outlineBy: 'hand'};
  const k = keyShapes(p, measureSheet(p));
  assert.equal(k.step, 1);
  assert.equal(k.minor.length + k.major.length, 2 * 23);
  assert.equal(k.major.length, 2 * 3);
  assert.deepEqual(k.labels.map(l => l.text), ['24 in', '24 in', '24 in', '24 in']);
  // Grid lines land on the sheet: the first line across is an inch in from the sheet's corner.
  const size = measureSheet(p)!, first = k.minor[0], onSheet = project(invert(size.frame), first[0]);
  assert.ok(Math.abs(onSheet.x - 1) < 1e-6 && Math.abs(onSheet.y) < 1e-6);
  const big = {...p, outline: sheetCorners(toImg, {w: 96, h: 48})};
  assert.equal(keyShapes(big, measureSheet(big)).step, 6);
});
