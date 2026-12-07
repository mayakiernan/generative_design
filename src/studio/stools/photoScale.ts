/**
 * Measuring the sheet from a photo. A printed square marker of known size lies flat on the sheet, so the two share one
 * plane, and the sheet's outline is a ring of nodes in the photo. A four-node outline that comes out square is
 * measured the accurate way: its corners square the plane up (the sheet is a rectangle) and the marker settles its
 * proportions and scale. Any other shape (a disc, a diamond, a broken or jagged sheet) is carried onto the plane by
 * the marker alone, which is less precise far from the marker; its ± says how much. Either way the result is the
 * sheet's size in inches and a map from its surface to the photo, which the length key is drawn with. Nothing here
 * touches the DOM, so it runs (and is tested) anywhere.
 */

import type {DefectKind} from '../../flatpack/defects';

export interface Pt {x: number; y: number}
export type Quad = [Pt, Pt, Pt, Pt];
/** A 3×3 homography, row by row, mapping (x, y, 1). */
export type H = number[];

/** A photo of the sheet: corners in the stored picture's pixels (a pixel covers [x, x+1]). */
export interface SheetPhoto {
  id: string; name: string; w: number; h: number; at: number;
  /** The printed marker's corners, printed top left first, or null until placed. */
  marker: {corners: Quad; auto: boolean} | null;
  /** The printed marker's side as measured on the print (6 in unless the printer scaled it). */
  markerIn: number;
  /** The sheet's outline: nodes in the picture's pixels, in order round it. */
  outline: Pt[];
  /** Where the outline came from: a starting guess, found by colour, or placed (or touched) by hand. */
  outlineBy: 'guess' | 'found' | 'hand';
  /** The face grain's direction on the sheet's surface (radians, marker frame), when set by hand; else along the longest side. */
  grain?: number | null;
  /** Defects on a reclaimed sheet, in the picture's pixels like the outline (so they survive outline and grain edits). */
  defects?: Defect[];
}

export interface Defect {
  id: string; kind: DefectKind;
  /** Its outline in the picture's pixels. */
  img: Pt[];
  /** Found by colour (and named by the vision model, or not), or marked by hand. */
  by: 'colour' | 'vision' | 'hand';
  structural: boolean;
  /** Keep every part's material off it (it may still land in waste or inside a part's cut-out). Metal is always kept clear. */
  keep: boolean;
  note: string;
  /** Its shape is only a box the vision model drew, not a traced outline. */
  approx: boolean;
}

/** Extra clearance by kind (inches): cracks and splits run further than they look; metal needs room for the bit. */
const EXTRA: Partial<Record<DefectKind, number>> = {crack: 0.5, split: 0.5, metal: 0.25, rot: 0.25, delamination: 0.25};
export const keptClear = (d: Defect) => d.keep || d.kind === 'metal';

/** Is the point inside the outline (even-odd)? */
export function inPoly(q: Pt[], p: Pt): boolean {
  let inside = false;
  for (let i = 0, j = q.length - 1; i < q.length; j = i++) if ((q[i].y > p.y) !== (q[j].y > p.y) && p.x < ((q[j].x - q[i].x) * (p.y - q[i].y)) / (q[j].y - q[i].y) + q[i].x) inside = !inside;
  return inside;
}

export const MARKER_IN = 6;

/** The homography taking each src point to its dst point (4 pairs). Throws when three points line up. */
export function homography(src: Pt[], dst: Pt[]): H {
  const A: number[][] = [];
  for (let i = 0; i < 4; i++) {
    const {x, y} = src[i], {x: X, y: Y} = dst[i];
    A.push([x, y, 1, 0, 0, 0, -x * X, -y * X, X]);
    A.push([0, 0, 0, x, y, 1, -x * Y, -y * Y, Y]);
  }
  for (let c = 0; c < 8; c++) {
    let p = c;
    for (let r = c + 1; r < 8; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    if (Math.abs(A[p][c]) < 1e-12) throw new Error('degenerate points');
    [A[c], A[p]] = [A[p], A[c]];
    for (let r = 0; r < 8; r++) {
      if (r === c) continue;
      const f = A[r][c] / A[c][c];
      if (f) for (let k = c; k < 9; k++) A[r][k] -= f * A[c][k];
    }
  }
  return [...A.map((row, i) => row[8] / row[i]), 1];
}

export function project(h: H, p: Pt): Pt {
  const w = h[6] * p.x + h[7] * p.y + h[8];
  return {x: (h[0] * p.x + h[1] * p.y + h[2]) / w, y: (h[3] * p.x + h[4] * p.y + h[5]) / w};
}

export function invert(h: H): H {
  const [a, b, c, d, e, f, g, i, j] = h;
  const A = e * j - f * i, B = -(d * j - f * g), C = d * i - e * g, det = a * A + b * B + c * C;
  if (Math.abs(det) < 1e-15) throw new Error('singular homography');
  return [A, -(b * j - c * i), b * f - c * e, B, a * j - c * g, -(a * f - c * d), C, -(a * i - b * g), a * e - b * d].map(v => v / det);
}

export const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);
const area2 = (q: Pt[]) => q.reduce((s, p, i) => { const n = q[(i + 1) % q.length]; return s + p.x * n.y - n.x * p.y; }, 0);

/** The four points in order round their middle, so dragging a corner past another never makes a bow tie. */
export function cyclic(q: Pt[]): Quad {
  const cx = q.reduce((s, p) => s + p.x, 0) / q.length, cy = q.reduce((s, p) => s + p.y, 0) / q.length;
  return [...q].sort((a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx)) as Quad;
}

/** True when the quad (in the order given) is convex and not folded. */
export function convex(q: Pt[]): boolean {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = q[i], b = q[(i + 1) % 4], c = q[(i + 2) % 4];
    const z = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (Math.abs(z) < 1e-9) return false;
    if (sign && Math.sign(z) !== sign) return false;
    sign = Math.sign(z);
  }
  return true;
}

/** Photo ↔ sheet surface, in inches, from the marker's corners (any order round it; the marker is square). */
export function planeOf(corners: Quad, markerIn: number): {toImg: H; toPlane: H} | null {
  const c = cyclic(corners);
  if (!convex(c) || !(markerIn > 0)) return null;
  const s = markerIn, plane = [{x: 0, y: 0}, {x: s, y: 0}, {x: s, y: s}, {x: 0, y: s}];
  try { const toImg = homography(plane, c); return {toImg, toPlane: invert(toImg)}; } catch { return null; }
}

const mul = (a: H, b: H): H => [0, 1, 2].flatMap(r => [0, 1, 2].map(c => a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c]));

/** True when no two edges of the outline cross (and it encloses some area). */
export function simple(q: Pt[]): boolean {
  const n = q.length;
  if (n < 3 || Math.abs(area2(q)) < 1e-9) return false;
  const orient = (a: Pt, b: Pt, c: Pt) => Math.sign((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x));
  for (let i = 0; i < n; i++) for (let j = i + 2; j < n; j++) {
    if (i === 0 && j === n - 1) continue;
    const a = q[i], b = q[(i + 1) % n], c = q[j], d = q[(j + 1) % n];
    if (orient(a, b, c) * orient(a, b, d) < 0 && orient(c, d, a) * orient(c, d, b) < 0) return false;
  }
  return true;
}

export interface SheetMeasure {
  /** 'rect': four square corners, measured by squaring the plane up. 'shape': any other outline, through the marker. */
  kind: 'rect' | 'shape';
  /** The sheet's own frame (inches, y down as photographed, origin at the corner of its bounds) → picture pixels. */
  frame: H;
  /** The outline in that frame, node for node with the photo's outline. */
  poly: Pt[];
  /** Bounds in inches; the longer side is w for a shape, the side across the photo for a rectangle. */
  w: number; h: number;
  /** Area in square inches. */
  area: number;
  /** Edge lengths in inches, edge i running from node i to node i+1. */
  edges: number[];
  /**
   * How far off the measurement may be, in inches, from how precisely the corners can be placed: for a rectangle
   * roughly two standard deviations of w and h; for a shape the typical worst shift of a node, kept clear of its edge.
   */
  spread: number;
  /** How far the marker is from square once a rectangle is squared up: large means a misplaced corner. */
  off: {side: number; angleDeg: number} | null;
  /** A shape's frame has its x axis along the face grain; this is that direction on the marker's frame (radians). */
  grain: number | null;
}

const UNIT = [{x: 0, y: 0}, {x: 1, y: 0}, {x: 1, y: 1}, {x: 0, y: 1}];

/**
 * Square up a rectangular sheet, then scale it by the marker. The sheet's four corners are far apart, so they fix
 * the perspective well; they leave one unknown, the sheet's proportions, which the marker settles by having to be
 * square, and the marker's size gives inches.
 */
function rectify(img: Quad, marker: Quad, markerIn: number): Omit<SheetMeasure, 'spread'> | null {
  let G: H;
  try { G = homography(img, UNIT); } catch { return null; }
  const u = cyclic(marker).map(p => project(G, p));
  const d1 = {x: u[2].x - u[0].x, y: u[2].y - u[0].y}, d2 = {x: u[3].x - u[1].x, y: u[3].y - u[1].y};
  // A square's diagonals are perpendicular and equal; with x stretched by r, both are linear in t = r².
  const A = [d1.x * d2.x, d1.x ** 2 - d2.x ** 2], B = [d1.y * d2.y, d1.y ** 2 - d2.y ** 2];
  const t = -(A[0] * B[0] + A[1] * B[1]) / (A[0] ** 2 + A[1] ** 2);
  if (!(t > 0) || !Number.isFinite(t)) return null;
  const r = Math.sqrt(t), q = u.map(p => ({x: p.x * r, y: p.y}));
  const sides = q.map((p, i) => dist(p, q[(i + 1) % 4])), k = markerIn / (sides.reduce((a, b) => a + b, 0) / 4);
  if (!Number.isFinite(k) || k <= 0) return null;
  const W = r * k, Hh = k;
  let frame: H;
  try { frame = invert(mul([W, 0, 0, 0, Hh, 0, 0, 0, 1], G)); } catch { return null; }
  const e1 = {x: q[2].x - q[0].x, y: q[2].y - q[0].y}, e2 = {x: q[3].x - q[1].x, y: q[3].y - q[1].y};
  const cos = (e1.x * e2.x + e1.y * e2.y) / (Math.hypot(e1.x, e1.y) * Math.hypot(e2.x, e2.y));
  const off = {side: Math.max(...sides.map(x => Math.abs(x * k - markerIn))) / markerIn, angleDeg: Math.abs(90 - (Math.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI)};
  const across = Math.abs(img[1].x - img[0].x) + Math.abs(img[3].x - img[2].x) >= Math.abs(img[2].x - img[1].x) + Math.abs(img[0].x - img[3].x);
  return {kind: 'rect', frame, poly: [{x: 0, y: 0}, {x: W, y: 0}, {x: W, y: Hh}, {x: 0, y: Hh}], w: across ? W : Hh, h: across ? Hh : W, area: W * Hh, edges: [W, Hh, W, Hh], off, grain: null};
}

function convexHull(pts: Pt[]): Pt[] {
  const p = [...pts].sort((a, b) => a.x - b.x || a.y - b.y);
  if (p.length < 3) return p;
  const cross = (o: Pt, a: Pt, b: Pt) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lo: Pt[] = [], hi: Pt[] = [];
  for (const q of p) { while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
  for (let i = p.length - 1; i >= 0; i--) { const q = p[i]; while (hi.length >= 2 && cross(hi[hi.length - 2], hi[hi.length - 1], q) <= 0) hi.pop(); hi.push(q); }
  return lo.slice(0, -1).concat(hi.slice(0, -1));
}

/** The angle (radians) that turns the points' smallest enclosing rectangle square to the axes, longer side along x. */
export function squareTo(pts: Pt[]): number {
  const hl = convexHull(pts);
  let best = 0, bestArea = Infinity, long = true;
  for (let i = 0; i < hl.length; i++) {
    const a = hl[i], b = hl[(i + 1) % hl.length], th = Math.atan2(b.y - a.y, b.x - a.x), c = Math.cos(-th), s = Math.sin(-th);
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const p of hl) { const x = p.x * c - p.y * s, y = p.x * s + p.y * c; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    const ar = (x1 - x0) * (y1 - y0);
    if (ar < bestArea - 1e-9) { bestArea = ar; best = th; long = x1 - x0 >= y1 - y0; }
  }
  return long ? best : best + Math.PI / 2;
}

/**
 * Any outline, through the marker alone: onto the plane, then turned so the face grain runs along x, the grain being
 * the direction set by hand, else the long side of the smallest enclosing rectangle.
 */
function shapeOf(outline: Pt[], marker: Quad, markerIn: number, grain: number | null = null): Omit<SheetMeasure, 'spread'> | null {
  const pl = planeOf(marker, markerIn);
  if (!pl) return null;
  const P = outline.map(p => project(pl.toPlane, p));
  if (!P.every(p => Number.isFinite(p.x) && Number.isFinite(p.y)) || !simple(P)) return null;
  const th = grain ?? squareTo(P), c = Math.cos(-th), s = Math.sin(-th);
  const R = P.map(p => ({x: p.x * c - p.y * s, y: p.x * s + p.y * c}));
  const mx = Math.min(...R.map(p => p.x)), my = Math.min(...R.map(p => p.y));
  const poly = R.map(p => ({x: p.x - mx, y: p.y - my}));
  // Sheet frame → plane: move the corner back, then turn back by th.
  const C = Math.cos(th), S = Math.sin(th);
  const frame = mul(pl.toImg, [C, -S, C * mx - S * my, S, C, S * mx + C * my, 0, 0, 1]);
  const w = Math.max(...poly.map(p => p.x)), h = Math.max(...poly.map(p => p.y));
  return {kind: 'shape', frame, poly, w, h, area: Math.abs(area2(poly)) / 2, edges: poly.map((p, i) => dist(p, poly[(i + 1) % poly.length])), off: null, grain: th};
}

/**
 * Square a four-node outline up as if it were a rectangle, and keep that only if the marker then comes out square
 * (within 2% and 2°). A true rectangle passes; a diamond, a trapezoid or a misplaced corner bends the marker.
 */
function asRectangle(outline: Pt[], marker: Quad, markerIn: number): Omit<SheetMeasure, 'spread'> | null {
  if (outline.length !== 4 || !convex(outline)) return null;
  const r = rectify(outline as Quad, marker, markerIn);
  return r && r.off && r.off.side < 0.02 && r.off.angleDeg < 2 ? r : null;
}

/** A small seeded generator, so the same photo always reports the same spread. */
function gauss(seed: number) {
  let s = seed >>> 0 || 1;
  const u = () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return (s + 0.5) / 4294967296; };
  return () => Math.sqrt(-2 * Math.log(u())) * Math.cos(2 * Math.PI * u());
}

/** The sheet measured from a photo, or null until the marker and the outline make sense. */
export function measureSheet(p: Pick<SheetPhoto, 'marker' | 'markerIn' | 'outline' | 'grain'>): SheetMeasure | null {
  if (!p.marker || !(p.markerIn > 0) || p.outline.length < 3 || !simple(p.outline)) return null;
  const marker = p.marker.corners, asRect = asRectangle(p.outline, marker, p.markerIn), rect = !!asRect;
  const base = asRect ?? shapeOf(p.outline, marker, p.markerIn, p.grain ?? null);
  if (!base || !(base.w > 0 && base.h > 0) || !Number.isFinite(base.w + base.h)) return null;
  // Every node is jittered by about how well it can be placed: half a pixel for a marker found in the picture, a
  // pixel and a half for anything placed by hand or found by colour.
  const rnd = gauss(Math.round(base.w * 1000 + base.h * 7)), sm = p.marker.auto ? 0.5 : 1.5, sn = 1.5;
  const sizes: number[][] = [], shifts: number[] = [];
  const pl = rect ? null : planeOf(marker, p.markerIn), P = pl ? p.outline.map(q => project(pl.toPlane, q)) : null;
  for (let k = 0; k < 64; k++) {
    const m = marker.map(c => ({x: c.x + rnd() * sm, y: c.y + rnd() * sm})) as Quad;
    const o = p.outline.map(c => ({x: c.x + rnd() * sn, y: c.y + rnd() * sn}));
    if (rect) { const s = rectify(o as Quad, m, p.markerIn); if (s) sizes.push([s.w, s.h]); continue; }
    const pk = planeOf(m, p.markerIn);
    if (pk && P) shifts.push(Math.max(...o.map((q, i) => dist(project(pk.toPlane, q), P[i]))));
  }
  const sd = (v: number[]) => { const m = v.reduce((a, b) => a + b, 0) / v.length; return Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / v.length); };
  const spread = rect
    ? (sizes.length > 8 ? 2 * Math.max(sd(sizes.map(s => s[0])), sd(sizes.map(s => s[1]))) : 0)
    : (shifts.length > 8 ? [...shifts].sort((a, b) => a - b)[shifts.length >> 1] : 0);
  return {...base, spread};
}

/** The sheet size to design for: the measured size less its spread, rounded down to 1/8 in. */
export const usable = (v: number, spread: number) => Math.floor((v - spread) * 8 + 1e-6) / 8;

/** Inches for people: to a tenth, without a trailing zero. */
export const inches = (v: number, places = 1) => String(Math.round(v * 10 ** places) / 10 ** places);

/** A defect kept clear, as the brief takes it: its outline (inches, y up, the sheet's frame) and its clearance. */
export interface KeepOutIn {kind: DefectKind; outline: [number, number][]; clearIn: number}

/**
 * What the sheet becomes in the brief: a plain rectangle, or an outline (inches, y up, at its bounds' corner) kept
 * clear of its edge; and the defects kept clear, carried through the same frame as the outline. A rectangle keeps
 * its own axis order (swapping axes would mirror the defects) and is shrunk evenly on both sides.
 */
export type SheetUse = {sheetIn: [number, number]; sheetOutline: [number, number][] | null; sheetInsetIn: number; sheetKeepOut: KeepOutIn[] | null};
export function sheetUse(m: SheetMeasure, defects: Defect[] = []): SheetUse {
  const r = (v: number) => Math.round(v * 1000) / 1000;
  let base: Omit<SheetUse, 'sheetKeepOut'>, toEngine: (p: Pt) => [number, number], clear: number;
  if (m.kind === 'rect') {
    const W = m.poly[1].x, Hh = m.poly[2].y, W2 = usable(W, m.spread), H2 = usable(Hh, m.spread), sx = (W - W2) / 2, sy = (Hh - H2) / 2;
    base = {sheetIn: [W2, H2], sheetOutline: null, sheetInsetIn: 0};
    toEngine = p => [r(p.x - sx), r(H2 - (p.y - sy))];
    clear = m.spread / 2;
  } else {
    base = {sheetIn: [r(m.w), r(m.h)], sheetOutline: m.poly.map(p => [r(p.x), r(m.h - p.y)]), sheetInsetIn: Math.ceil(m.spread * 16) / 16};
    toEngine = p => [r(p.x), r(m.h - p.y)];
    clear = m.spread;
  }
  let toFrame: H;
  try { toFrame = invert(m.frame); } catch { return {...base, sheetKeepOut: null}; }
  const keepOut = defects.filter(keptClear).flatMap(d => {
    let f = d.img.map(q => project(toFrame, q));
    if (f.length < 3 || !f.every(p => Number.isFinite(p.x) && Number.isFinite(p.y)) || !inPoly(m.poly, centroid(f))) return [];
    if (f.length > 60) { const step = Math.ceil(f.length / 60); f = f.filter((_, k) => k % step === 0); }
    return [{kind: d.kind, outline: f.map(toEngine), clearIn: Math.ceil((0.125 + clear + (EXTRA[d.kind] ?? 0) + (d.approx ? 0.25 : 0)) * 16) / 16}];
  });
  return {...base, sheetKeepOut: keepOut.length ? keepOut : null};
}

// ---- the length key drawn on the picture -------------------------------------------------------------------------

export interface KeyShapes {
  /** Grid lines on the sheet, in picture pixels; major lines are the bold ones. */
  minor: [Pt, Pt][]; major: [Pt, Pt][];
  outline: Pt[]; marker: Quad | null;
  /** Lengths of the main edges, at the middle of each, with the outward direction to set them off the edge by. */
  labels: {at: Pt; out: Pt; text: string}[];
  /** The key's own line, for the corner of the picture. */
  legend: string;
  /** Grid spacing in inches. */
  step: number;
  /** A shape's face grain, as a line through its middle (picture pixels); its second end is the handle that turns it. */
  grain: [Pt, Pt] | null;
}

/** The middle of an outline's area. */
export function centroid(q: Pt[]): Pt {
  let a = 0, x = 0, y = 0;
  q.forEach((p, i) => { const n = q[(i + 1) % q.length], c = p.x * n.y - n.x * p.y; a += c; x += (p.x + n.x) * c; y += (p.y + n.y) * c; });
  return Math.abs(a) < 1e-12 ? q[0] : {x: x / (3 * a), y: y / (3 * a)};
}

/** The grid step for a sheet this size: inches on a small sheet, half feet on a big one. */
export function gridStep(longest: number): {step: number; every: number} {
  return longest <= 40 ? {step: 1, every: 6} : {step: 6, every: 4};
}

/** Where a grid line (x = v, or y = v) runs inside the outline: pairs of the other coordinate. */
function inside(poly: Pt[], axis: 'x' | 'y', v: number): [number, number][] {
  const o = axis === 'x' ? 'y' : 'x', hits: number[] = [];
  poly.forEach((a, i) => { const b = poly[(i + 1) % poly.length]; if ((a[axis] > v) !== (b[axis] > v)) hits.push(a[o] + ((v - a[axis]) * (b[o] - a[o])) / (b[axis] - a[axis])); });
  hits.sort((a, b) => a - b);
  const out: [number, number][] = [];
  for (let k = 0; k + 1 < hits.length; k += 2) out.push([hits[k], hits[k + 1]]);
  return out;
}

/**
 * The length key for one photo: a grid ruled on the sheet's surface inside its outline (so it shrinks with the
 * perspective the way the sheet does), the outline and marker drawn, and the main edges labelled with their length.
 */
export function keyShapes(p: SheetPhoto, m: SheetMeasure | null): KeyShapes {
  const marker = p.marker?.corners ?? null;
  const out: KeyShapes = {minor: [], major: [], outline: p.outline, marker, labels: [], legend: '', step: 1, grain: null};
  if (!m) {
    out.legend = marker ? 'Place the sheet’s outline to measure it' : 'Place the marker to set the scale';
    return out;
  }
  const {step, every} = gridStep(Math.max(m.w, m.h)), img = (x: number, y: number) => project(m.frame, {x, y});
  out.step = step;
  const W = Math.max(...m.poly.map(q => q.x)), Hh = Math.max(...m.poly.map(q => q.y));
  for (let k = 1; k * step < W - step * 0.25; k++) for (const [a, b] of inside(m.poly, 'x', k * step)) (k % every === 0 ? out.major : out.minor).push([img(k * step, a), img(k * step, b)]);
  for (let k = 1; k * step < Hh - step * 0.25; k++) for (const [a, b] of inside(m.poly, 'y', k * step)) (k % every === 0 ? out.major : out.minor).push([img(a, k * step), img(b, k * step)]);
  const n = p.outline.length, longest = Math.max(m.w, m.h);
  const which = m.kind === 'rect' ? [0, 1, 2, 3] : m.edges.map((e, i) => [e, i]).filter(([e]) => e >= longest * 0.25).sort((a, b) => b[0] - a[0]).slice(0, 12).map(([, i]) => i);
  const turn = area2(p.outline) > 0 ? 1 : -1;
  out.labels = which.map(i => {
    const a = p.outline[i], b = p.outline[(i + 1) % n], L = dist(a, b) || 1;
    return {at: {x: (a.x + b.x) / 2, y: (a.y + b.y) / 2}, out: {x: ((b.y - a.y) / L) * turn, y: (-(b.x - a.x) / L) * turn}, text: `${inches(m.edges[i])} in`};
  });
  out.legend = `Grid ${step} in, bold every ${step * every} in · ${inches(m.w)} × ${inches(m.h)} in across · scale from the ${inches(p.markerIn, 2)} in marker`;
  if (m.kind === 'shape') {
    const c = centroid(m.poly), L = Math.max(1.5, Math.min(m.w, m.h) * 0.3);
    out.grain = [img(c.x - L, c.y), img(c.x + L, c.y)];
  }
  return out;
}
