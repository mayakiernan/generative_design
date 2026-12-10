import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import * as ort from 'onnxruntime-web';
import {CELLS, cellBlack, detectMarker, grayOf} from './marker';
import {mobileSam} from './samOrt';
import {fillPolygon, findByColour, findSheet, MAX_NODES, prepare, unsure} from './sheetEdge';
import {choose, findSheetWithModel, prompts, type Masks, type Segmenter} from './sheetModel';
import {MARKER_IN, homography, invert, measureSheet, planeOf, project, sheetUse, type H, type Pt, type Quad} from './photoScale';

type RGB = [number, number, number];
const WOOD: RGB = [205, 168, 118], FLOOR: RGB = [92, 96, 104], PAPER: RGB = [238, 237, 232];

/** Rows of a polygon (picture pixels) at height y: where it is inside. */
function spansAt(poly: Pt[], y: number): [number, number][] {
  const xs: number[] = [];
  poly.forEach((a, i) => { const b = poly[(i + 1) % poly.length]; if ((a.y > y) !== (b.y > y)) xs.push(a.x + ((y - a.y) * (b.x - a.x)) / (b.y - a.y)); });
  xs.sort((a, b) => a - b);
  const out: [number, number][] = [];
  for (let k = 0; k + 1 < xs.length; k += 2) out.push([xs[k], xs[k + 1]]);
  return out;
}
const inSpans = (sp: [number, number][], x: number) => sp.some(([a, b]) => x >= a && x < b);

/**
 * How a photo looks: the light's colour, a soft shadow (plane inches), the page (a short strip, a whole Letter page
 * with its rulers and text, or cut down to the marker with this much white round it), the wood's colour and how
 * strong its grain is, and how rough the floor is.
 */
interface Look {tint?: RGB; shade?: {x: number; y: number; r: number; dark: number}; page?: 'short' | 'letter' | number; wood?: RGB; grain?: number; rough?: number}

function paperAt(p: Pt, page: Look['page']): RGB | null {
  if (p.x >= 0 && p.y >= 0 && p.x < MARKER_IN && p.y < MARKER_IN) return cellBlack(Math.floor((p.x / MARKER_IN) * CELLS), Math.floor((p.y / MARKER_IN) * CELLS)) ? [28, 28, 30] : PAPER;
  if (typeof page === 'number') return p.x >= -page && p.y >= -page && p.x < MARKER_IN + page && p.y < MARKER_IN + page ? PAPER : null;
  if (page === 'letter') {
    if (!(p.x >= -1.25 && p.x < MARKER_IN + 1.25 && p.y >= -0.5 && p.y < 10.5)) return null;
    const ry = p.y - MARKER_IN, ink: RGB = [30, 30, 32];
    if (p.x > 0 && p.x < 6 && ((ry > 0.22 && ry < 0.24) || (ry > 0.22 && ry < 0.5 && (p.x * 8) % 1 < 0.1))) return ink;
    if (p.x > 0 && p.x < 6.3 && ry > 1.6 && ry < 3.6 && (ry - 1.6) % 0.25 < 0.1 && Math.sin(p.x * 23) * Math.sin(p.x * 7.1) > -0.2) return ink;
    return PAPER;
  }
  return p.x >= -1.25 && p.x < MARKER_IN + 1.25 && p.y >= -0.6 && p.y < MARKER_IN + 3.4 ? PAPER : null;
}

/**
 * A colour photo: the floor, the sheet (a polygon on the plane, inches), the printed page and the marker, seen
 * through toImg; 2 × 2 samples a pixel, a little texture on the floor and grain on the wood.
 */
function scene(toImg: H, w: number, h: number, sheet: Pt[], floor: RGB = FLOOR, look: Look = {}): Uint8ClampedArray {
  const toPlane = invert(toImg), poly = sheet.map(p => project(toImg, p)), out = new Uint8ClampedArray(w * h * 4);
  let seed = 11;
  const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296 - 0.5; };
  for (let y = 0; y < h; y++) {
    const rows = [y + 0.25, y + 0.75].map(yy => spansAt(poly, yy));
    for (let x = 0; x < w; x++) {
      const c = [0, 0, 0];
      for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) {
        const px = x + 0.25 + i * 0.5, py = y + 0.25 + j * 0.5, p = project(toPlane, {x: px, y: py});
        let col: RGB, paper: RGB | null;
        if ((paper = paperAt(p, look.page))) col = paper;
        else if (inSpans(rows[j], px)) { const g = (look.grain ?? 12) * Math.sin(p.y * 2.3 + 1.5 * Math.sin(p.x * 0.35)), wd = look.wood ?? WOOD; col = [wd[0] + g, wd[1] + g, wd[2] + g * 0.7]; }
        else { const t = (look.rough ?? 6) * Math.sin(px * 0.21) * Math.sin(py * 0.17) + (look.rough ? look.rough * 0.6 * Math.sin(px * 0.047 + py * 0.031) : 0); col = [floor[0] + t, floor[1] + t, floor[2] + t]; }
        const sh = look.shade ? 1 - look.shade.dark * Math.max(0, Math.min(1, (1.25 - Math.hypot(p.x - look.shade.x, p.y - look.shade.y) / look.shade.r) / 0.5)) : 1;
        for (let k = 0; k < 3; k++) c[k] += (col[k] * sh) / 4;
      }
      const n = rnd() * 6, light = 0.88 + 0.18 * (x / w);
      for (let k = 0; k < 3; k++) out[(y * w + x) * 4 + k] = c[k] * light * (look.tint?.[k] ?? 1) + n;
      out[(y * w + x) * 4 + 3] = 255;
    }
  }
  return out;
}

/** Share of the two polygons' union that both cover, sampled every 3 pixels. */
function iou(a: Pt[], b: Pt[], w: number, h: number): number {
  let both = 0, either = 0;
  for (let y = 1.5; y < h; y += 3) {
    const sa = spansAt(a, y), sb = spansAt(b, y);
    for (let x = 1.5; x < w; x += 3) { const ia = inSpans(sa, x), ib = inSpans(sb, x); if (ia && ib) both++; if (ia || ib) either++; }
  }
  return both / either;
}

const W = 1200, Hh = 1000;
// The plane box [-15, 21] × [-12, 26] in (marker inches) seen from above, a little tilted.
const toImg = homography([{x: -15, y: -12}, {x: 21, y: -12}, {x: 21, y: 26}, {x: -15, y: 26}], [{x: 150, y: 80}, {x: 1080, y: 60}, {x: 1150, y: 960}, {x: 60, y: 940}]);
const ring = (n: number, r: (k: number) => number, cx = 3, cy = 4.5): Pt[] => Array.from({length: n}, (_, k) => ({x: cx + r(k) * Math.cos((2 * Math.PI * k) / n), y: cy + r(k) * Math.sin((2 * Math.PI * k) / n)}));

const SHAPES: {name: string; sheet: Pt[]; nodes?: number; minOverlap?: number; kind: 'rect' | 'shape'; check: (m: NonNullable<ReturnType<typeof measureSheet>>) => void}[] = [
  {name: 'a plain rectangle', sheet: [{x: -9, y: -9}, {x: 15, y: -9}, {x: 15, y: 21}, {x: -9, y: 21}], nodes: 4, kind: 'rect', check: m => {
    assert.ok(Math.abs(Math.min(m.w, m.h) - 24) < 0.15 && Math.abs(Math.max(m.w, m.h) - 30) < 0.15, `${m.w.toFixed(2)} × ${m.h.toFixed(2)}`);
  }},
  {name: 'a rectangle with a broken corner', sheet: [{x: -9, y: -9}, {x: 15, y: -9}, {x: 15, y: 14}, {x: 9, y: 21}, {x: -9, y: 21}], kind: 'shape', check: m => {
    assert.ok(Math.abs(m.area - (24 * 30 - 0.5 * 6 * 7)) / 699 < 0.03, `area ${m.area.toFixed(1)} sq in`);
  }},
  {name: 'a disc', sheet: ring(96, () => 12), nodes: 6, minOverlap: 0.80, kind: 'shape', check: m => {
    assert.ok(m.area > Math.PI * 144 * 0.76 && m.area < Math.PI * 144, `area ${m.area.toFixed(1)} sq in`);
    assert.ok(Math.abs(m.w - 24) < 0.6 && Math.abs(m.h - 24 * Math.cos(Math.PI / 6)) < 0.6, `${m.w.toFixed(2)} × ${m.h.toFixed(2)}`);
  }},
  {name: 'a diamond', sheet: [{x: -13, y: 4.5}, {x: 3, y: -6.5}, {x: 19, y: 4.5}, {x: 3, y: 15.5}], nodes: 4, kind: 'shape', check: m => {
    assert.ok(Math.abs(m.area - 2 * 16 * 11) / 352 < 0.03, `area ${m.area.toFixed(1)} sq in`);
  }},
  {name: 'a jagged offcut', minOverlap: 0.89, sheet: ring(26, k => 11.5 + 2.2 * Math.sin(k * 2.7) * Math.cos(k * 1.3)), kind: 'shape', check: m => {
    assert.ok(m.area > 300 && m.area < 560);
  }},
];

for (const s of SHAPES) {
  test(`finds the edge of ${s.name}, and measures it`, () => {
    const rgba = scene(toImg, W, Hh, s.sheet), marker = detectMarker(grayOf(rgba, W, Hh));
    assert.ok(marker, 'marker found');
    const found = findSheet(rgba, W, Hh, marker as Quad);
    assert.ok(found, 'edge found');
    const truth = s.sheet.map(p => project(toImg, p)), score = iou(found.outline, truth, W, Hh);
    // Curved or jagged stock is approximated by at most six editable corners.
    assert.ok(score > (s.minOverlap ?? 0.975), `outline overlaps the sheet by ${(score * 100).toFixed(1)}%`);
    assert.ok(found.outline.length <= MAX_NODES);
    if (s.nodes) assert.equal(found.outline.length, s.nodes);
    const m = measureSheet({marker: {corners: marker, auto: true}, markerIn: MARKER_IN, outline: found.outline});
    assert.ok(m, 'measured');
    assert.equal(m.kind, s.kind);
    s.check(m);
    const use = sheetUse(m);
    if (s.kind === 'shape') {
      assert.ok(use.sheetOutline && use.sheetOutline.every(([x, y]) => x >= -1e-6 && y >= -1e-6 && x <= use.sheetIn[0] + 1e-6 && y <= use.sheetIn[1] + 1e-6), 'outline inside its bounds, y up');
      assert.ok(use.sheetInsetIn > 0 && use.sheetInsetIn < 1, `inset ${use.sheetInsetIn} in`);
    } else assert.equal(use.sheetOutline, null);
  });
}

test('a rectangle’s corners land on the sheet’s corners', () => {
  const sheet = SHAPES[0].sheet, rgba = scene(toImg, W, Hh, sheet), marker = detectMarker(grayOf(rgba, W, Hh))!;
  const found = findSheet(rgba, W, Hh, marker)!, truth = sheet.map(p => project(toImg, p));
  for (const c of truth) {
    const d = Math.min(...found.outline.map(p => Math.hypot(p.x - c.x, p.y - c.y)));
    assert.ok(d < 2, `corner within ${d.toFixed(2)} px`);
  }
});

test('with no marker, the middle of the photo is taken as wood', () => {
  const sheet = SHAPES[2].sheet, rgba = scene(toImg, W, Hh, sheet);
  const found = findSheet(rgba, W, Hh, null);
  assert.ok(found);
  assert.ok(iou(found.outline, sheet.map(p => project(toImg, p)), W, Hh) > 0.76);
});

test('wood on a wood-coloured floor gives up or guesses, but never throws', () => {
  const rgba = scene(toImg, W, Hh, SHAPES[0].sheet, [WOOD[0] - 6, WOOD[1] - 4, WOOD[2] - 2]), marker = detectMarker(grayOf(rgba, W, Hh));
  assert.doesNotThrow(() => findSheet(rgba, W, Hh, marker));
});

test('a grain set by hand turns the sheet so the grain runs along x', () => {
  const sheet = SHAPES[2].sheet, rgba = scene(toImg, W, Hh, sheet), marker = detectMarker(grayOf(rgba, W, Hh))!;
  const outline = findSheet(rgba, W, Hh, marker)!.outline;
  const free = measureSheet({marker: {corners: marker, auto: true}, markerIn: MARKER_IN, outline})!;
  const turned = measureSheet({marker: {corners: marker, auto: true}, markerIn: MARKER_IN, outline, grain: Math.PI / 5})!;
  assert.equal(turned.grain, Math.PI / 5);
  assert.ok(Math.abs(turned.area - free.area) < 1e-6, 'turning the grain does not change the area');
  // The frame's x axis, carried onto the marker's frame, points along the grain.
  const pl = planeOf(marker, MARKER_IN)!, a = project(pl.toPlane, project(turned.frame, {x: 0, y: 0})), b = project(pl.toPlane, project(turned.frame, {x: 1, y: 0}));
  const dir = Math.atan2(b.y - a.y, b.x - a.x);
  assert.ok(Math.abs(dir - Math.PI / 5) < 1e-6, `x axis at ${dir.toFixed(4)} rad`);
});

// The printed page taken for the sheet: a small disc the page covers much of, in the light a phone photo gets.
const SMALL = ring(96, () => 9, 3, 5), WARM: RGB = [1.08, 0.98, 0.82];

test('without the marker, a whole page on a small disc is not taken for the sheet, even in warm light', () => {
  const rgba = scene(toImg, W, Hh, SMALL, FLOOR, {page: 'letter', tint: WARM});
  const found = findSheet(rgba, W, Hh, null);
  assert.ok(found, 'edge found');
  const score = iou(found.outline, SMALL.map(p => project(toImg, p)), W, Hh);
  assert.ok(score > 0.76, `outline overlaps the disc by ${(score * 100).toFixed(1)}%`);
});

test('without the marker, a marker cut out with a thin white border is not taken for the sheet', () => {
  const sheet = ring(96, () => 7, 3, 3), rgba = scene(toImg, W, Hh, sheet, FLOOR, {page: 0.3, tint: WARM});
  const found = findSheet(rgba, W, Hh, null);
  assert.ok(found, 'edge found');
  const score = iou(found.outline, sheet.map(p => project(toImg, p)), W, Hh);
  assert.ok(score > 0.76, `outline overlaps the disc by ${(score * 100).toFixed(1)}%`);
});

test('a deep shadow across the page and the wood below it does not cut the sheet short', () => {
  const rgba = scene(toImg, W, Hh, SMALL, FLOOR, {page: 'letter', shade: {x: 3, y: 12.5, r: 5.5, dark: 0.55}}), marker = detectMarker(grayOf(rgba, W, Hh));
  assert.ok(marker, 'marker found');
  const found = findSheet(rgba, W, Hh, marker);
  assert.ok(found, 'edge found');
  const score = iou(found.outline, SMALL.map(p => project(toImg, p)), W, Hh);
  assert.ok(score > 0.76, `outline overlaps the disc by ${(score * 100).toFixed(1)}%`);
});

test('a page hanging off the sheet is flagged, and does not count as sheet', () => {
  const sheet = ring(96, () => 7.5, 1, 1.5), rgba = scene(toImg, W, Hh, sheet, FLOOR, {page: 'letter'}), marker = detectMarker(grayOf(rgba, W, Hh))!;
  const found = findSheet(rgba, W, Hh, marker);
  assert.ok(found, 'edge found');
  assert.equal(found.pageOverEdge, true);
  const score = iou(found.outline, sheet.map(p => project(toImg, p)), W, Hh);
  assert.ok(score > 0.76, `outline overlaps the disc by ${(score * 100).toFixed(1)}%`);
  // The page's overhang is left out: the outline stays inside the disc, give or take.
  const truth = sheet.map(p => project(toImg, p)), page = [{x: -1.25, y: 10.5}, {x: 7.25, y: 10.5}].map(p => project(toImg, p));
  for (const c of page) assert.ok(!inSpans(spansAt(found.outline, c.y), c.x), 'page corner outside the outline');
  assert.ok(truth.length > 0);
});

test('a page lying wholly on the sheet is not flagged', () => {
  const rgba = scene(toImg, W, Hh, SHAPES[2].sheet, FLOOR, {page: 'letter'}), marker = detectMarker(grayOf(rgba, W, Hh))!;
  const found = findSheet(rgba, W, Hh, marker)!;
  assert.ok(!found.pageOverEdge);
});

test('a piece barely bigger than a cut-out marker is still found, its wood showing only round the corners', () => {
  const sheet = ring(96, () => 4.6, 3, 3), rgba = scene(toImg, W, Hh, sheet, FLOOR, {page: 0.3}), marker = detectMarker(grayOf(rgba, W, Hh))!;
  const found = findSheet(rgba, W, Hh, marker);
  assert.ok(found, 'edge found');
  const score = iou(found.outline, sheet.map(p => project(toImg, p)), W, Hh);
  assert.ok(score > 0.76, `outline overlaps the disc by ${(score * 100).toFixed(1)}%`);
});

// ---- Wood close in colour to what it lies on: the segmentation model ------------------------------------------------

const GREY: RGB = [150, 146, 140], CONCRETE: RGB = [140, 139, 136], TAN: RGB = [192, 160, 116];
// The first two: colour finds an outline, wrong (about 62% and 67%) and unsure; the others: colour finds none.
const ROUGH: RGB = [128, 127, 124], WEATHERED: RGB = [156, 150, 142];
const LOW: {name: string; sheet: Pt[]; floor: RGB; look: Look; marker: boolean; minOverlap?: number; check?: (m: NonNullable<ReturnType<typeof measureSheet>>) => void}[] = [
  // A disc comes back as six editable corners, as from colour.
  {name: 'grey reclaimed plywood on rough concrete', sheet: SHAPES[2].sheet, floor: ROUGH, look: {wood: WEATHERED, grain: 8, rough: 24, page: 'letter'}, marker: true, minOverlap: 0.8},
  {name: 'a grey 24 × 30 in rectangle on rough concrete', sheet: SHAPES[0].sheet, floor: ROUGH, look: {wood: WEATHERED, grain: 8, rough: 24, page: 'letter'}, marker: true, check: m => {
    // Still a rectangle, so it keeps the precise corner measurement. The faint edges come out a little short, never long.
    assert.equal(m.kind, 'rect');
    const lo = Math.min(m.w, m.h), hi = Math.max(m.w, m.h);
    assert.ok(Math.abs(lo - 24) < 0.15 && hi > 29.5 && hi < 30.15, `${m.w.toFixed(2)} × ${m.h.toFixed(2)}`);
  }},
  {name: 'strongly grained plywood on a tan floor', sheet: SHAPES[3].sheet, floor: TAN, look: {grain: 34, rough: 10, page: 'letter'}, marker: true},
  {name: 'a grey broken rectangle on concrete, no marker found', sheet: SHAPES[1].sheet, floor: CONCRETE, look: {wood: GREY, grain: 6, rough: 14, page: 'letter'}, marker: false},
];

/** MobileSAM's int8 weights as the page serves them, on onnxruntime-web's Node build (wasm). Loaded once. */
let samLoad: Promise<Segmenter> | null = null;
const sam = () => (samLoad ??= mobileSam(ort, ...(['encoder', 'decoder'].map(k => new Uint8Array(readFileSync(new URL(`./sam/mobilesam-${k}.int8.onnx`, import.meta.url))))) as [Uint8Array, Uint8Array], {providers: ['wasm']}));

for (const c of LOW) {
  test(`the model finds ${c.name}, where colour alone is unsure`, async () => {
    const rgba = scene(toImg, W, Hh, c.sheet, c.floor, c.look), marker = c.marker ? detectMarker(grayOf(rgba, W, Hh)) : null;
    if (c.marker) assert.ok(marker, 'marker found');
    const truth = c.sheet.map(p => project(toImg, p)), got = await findSheetWithModel(await sam(), rgba, W, Hh, marker);
    const colour = got.colour ? iou(got.colour.outline, truth, W, Hh) : 0;
    assert.ok(!got.colour || unsure(got.colour), `colour sure of an outline overlapping by ${(colour * 100).toFixed(1)}%`);
    assert.ok(got.sheet && got.sheet.by === 'model', 'the model gives the outline');
    const score = iou(got.sheet.outline, truth, W, Hh);
    assert.ok(score > (c.minOverlap ?? 0.95) && score > colour + 0.1, `model ${(score * 100).toFixed(1)}%, colour ${(colour * 100).toFixed(1)}%`);
    assert.ok(got.sheet.outline.length <= MAX_NODES && !unsure(got.sheet));
    if (c.check) c.check(measureSheet({marker: {corners: marker!, auto: true}, markerIn: MARKER_IN, outline: got.sheet.outline})!);
  });
}

test('a background that looks like the wood makes a colour find unsure, whatever its shape', () => {
  for (const s of SHAPES) {
    const rgba = scene(toImg, W, Hh, s.sheet), found = findSheet(rgba, W, Hh, detectMarker(grayOf(rgba, W, Hh)))!;
    assert.ok((found.lookalike ?? 1) < 0.05 && !unsure(found), `${s.name}: ${found.lookalike}`);
  }
  const rgba = scene(toImg, W, Hh, LOW[0].sheet, LOW[0].floor, LOW[0].look), found = findSheet(rgba, W, Hh, detectMarker(grayOf(rgba, W, Hh)));
  assert.ok(found && (found.lookalike ?? 0) > 0.5, `lookalike ${found?.lookalike}`);
  // A clean outline (all of its hull filled, few nodes) is still unsure on such a background.
  const square = [{x: 0, y: 0}, {x: 9, y: 0}, {x: 9, y: 9}, {x: 0, y: 9}];
  assert.ok(unsure({outline: square, fill: 1, lookalike: 0.6, by: 'colour'}));
  assert.ok(!unsure({outline: square, fill: 1, lookalike: 0.01, by: 'colour'}));
});

/** A segmenter that must not be asked. */
const untouched: Segmenter = {encode: () => Promise.reject(new Error('encoded')), decode: () => Promise.reject(new Error('decoded'))};

test('a clear photo keeps its colour find, and never wakes the model', async () => {
  for (const s of SHAPES) {
    const rgba = scene(toImg, W, Hh, s.sheet), marker = detectMarker(grayOf(rgba, W, Hh))!;
    const got = await findSheetWithModel(untouched, rgba, W, Hh, marker);
    assert.equal(got.sheet?.by, 'colour', s.name);
    assert.equal(got.model, null);
  }
});

test('the model is told yes on the wood round the page, and no on the page and round the border', () => {
  const sheet = SHAPES[2].sheet, rgba = scene(toImg, W, Hh, sheet, CONCRETE, LOW[0].look), marker = detectMarker(grayOf(rgba, W, Hh))!;
  const P = prepare(rgba, W, Hh, marker), pts = prompts(P, null), {sw, sh, f} = P.W;
  const truth = sheet.map(p => project(toImg, p)), on = (p: Pt) => inSpans(spansAt(truth, p.y * f), p.x * f), paper = (p: Pt) => P.paper[Math.floor(p.y) * sw + Math.floor(p.x)] === 1;
  const yes = pts.filter(p => p.label === 1), no = pts.filter(p => p.label === 0);
  assert.ok(yes.length >= 6, `${yes.length} yes points`);
  for (const p of yes) assert.ok(on(p) && !paper(p), `yes at ${p.x.toFixed(0)}, ${p.y.toFixed(0)} is on the wood`);
  assert.ok(no.filter(paper).length >= 1, 'a no on the page');
  assert.equal(no.filter(p => !paper(p) && (p.x < sw * 0.05 || p.y < sh * 0.05 || p.x > sw * 0.95 || p.y > sh * 0.95)).length, 8, 'eight no round the border');
});

test('of the masks offered, the one kept holds the marker and the wood ring, and leaves the border', () => {
  const sheet = SHAPES[2].sheet, rgba = scene(toImg, W, Hh, sheet), marker = detectMarker(grayOf(rgba, W, Hh))!;
  const P = prepare(rgba, W, Hh, marker), {sw, sh, f, N} = P.W, small = (q: Pt[]) => q.map(p => ({x: p.x / f, y: p.y / f}));
  const logits = (fill: (m: Uint8Array) => void) => { const m = new Uint8Array(N); fill(m); return Float32Array.from(m, v => (v ? 4 : -4)); };
  const page = logits(m => m.set(P.paper)), disc = logits(m => fillPolygon(m, sw, sh, small(sheet.map(p => project(toImg, p))))), all = logits(m => m.fill(1));
  const ring = ring96(sheet), half = logits(m => fillPolygon(m, sw, sh, small(ring.map(p => project(toImg, p)))));
  const out: Masks = {masks: [page, all, half, disc], scores: [0.99, 0.9, 0.95, 0.9], low: []};
  const yes = prompts(P, null).filter(p => p.label === 1).map(p => Math.floor(p.y) * sw + Math.floor(p.x));
  assert.equal(choose(P, out, yes, null, false)?.at, 3);
});
/** The right half of a disc, as a polygon. */
const ring96 = (disc: Pt[]) => disc.filter(p => p.x >= 3);
