/**
 * Measuring the sheet from a photo. A printed square marker of known size lies flat on the sheet, so the two share one
 * plane. The sheet's four corners square that plane up (the sheet is a rectangle), the marker settles its proportions
 * and its scale, and the result is the sheet's size in inches and a map from the photo to its surface, which the
 * length key is drawn with. Nothing here touches the DOM, so it runs (and is tested) anywhere.
 */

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
  /** The sheet's corners, in any order. */
  sheet: Quad;
  /** False until a sheet corner has been dragged (the starting corners are only a guess). */
  sheetSet: boolean;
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

const mul = (a: H, b: H): H => [0, 1, 2].flatMap(r => [0, 1, 2].map(c => a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c]));

export interface SheetSize {
  /** The sheet's corners in the photo, in order round it; edge i runs from corner i to corner i+1. */
  img: Quad;
  /** Edge lengths in inches (opposite edges are equal: the sheet is taken to be a rectangle). */
  edges: [number, number, number, number];
  /** Width and height in inches. Width is the pair of edges that runs across the photo. */
  w: number; h: number;
  /** Photo pixels → the sheet's surface in inches (corner 0 at the origin, edge 0 along x), and back. */
  toPlane: H; toImg: H;
  /** How far the marker is from square once the sheet is squared up: a large value means a misplaced corner. */
  off: {side: number; angleDeg: number};
  /** Roughly two standard deviations of w and h from how precisely the corners can be placed (inches). */
  spread: number;
}

const UNIT = [{x: 0, y: 0}, {x: 1, y: 0}, {x: 1, y: 1}, {x: 0, y: 1}];

/**
 * Square up the sheet, then scale it by the marker. The sheet's four corners are far apart, so they fix the
 * perspective well; they leave one unknown, the sheet's proportions, which the marker settles by having to be square,
 * and the marker's size gives inches. (Perspective read from the small marker alone swings wildly once carried
 * across a whole sheet.)
 */
function rectify(img: Quad, marker: Quad, markerIn: number): Omit<SheetSize, 'spread'> | null {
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
  const toPlane = mul([r * k, 0, 0, 0, k, 0, 0, 0, 1], G);
  let toImg: H;
  try { toImg = invert(toPlane); } catch { return null; }
  const W = r * k, Hh = k, e1 = {x: q[2].x - q[0].x, y: q[2].y - q[0].y}, e2 = {x: q[3].x - q[1].x, y: q[3].y - q[1].y};
  const cos = (e1.x * e2.x + e1.y * e2.y) / (Math.hypot(e1.x, e1.y) * Math.hypot(e2.x, e2.y));
  const off = {side: Math.max(...sides.map(s => Math.abs(s * k - markerIn))) / markerIn, angleDeg: Math.abs(90 - (Math.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI)};
  const across = Math.abs(img[1].x - img[0].x) + Math.abs(img[3].x - img[2].x) >= Math.abs(img[2].x - img[1].x) + Math.abs(img[0].x - img[3].x);
  return {img, edges: [W, Hh, W, Hh], w: across ? W : Hh, h: across ? Hh : W, toPlane, toImg, off};
}

/** A small seeded generator, so the same photo always reports the same spread. */
function gauss(seed: number) {
  let s = seed >>> 0 || 1;
  const u = () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return (s + 0.5) / 4294967296; };
  return () => Math.sqrt(-2 * Math.log(u())) * Math.cos(2 * Math.PI * u());
}

/** The sheet's size from a photo, or null until the marker and the sheet corners make sense. */
export function measureSheet(p: Pick<SheetPhoto, 'marker' | 'markerIn' | 'sheet'>): SheetSize | null {
  if (!p.marker || !convex(cyclic(p.marker.corners)) || !(p.markerIn > 0)) return null;
  const img = cyclic(p.sheet);
  if (!convex(img)) return null;
  const base = rectify(img, p.marker.corners, p.markerIn);
  if (!base) return null;
  // Every corner is jittered by about how well it can be placed: half a pixel for a marker found in the picture,
  // a pixel and a half for a corner placed by hand. The spread is twice the standard deviation of the size.
  const rnd = gauss(Math.round(base.w * 1000 + base.h * 7)), sm = p.marker.auto ? 0.5 : 1.5, ss = 1.5;
  const ws: number[] = [], hs: number[] = [];
  for (let k = 0; k < 64; k++) {
    const m = p.marker.corners.map(c => ({x: c.x + rnd() * sm, y: c.y + rnd() * sm})) as Quad;
    const q = img.map(c => ({x: c.x + rnd() * ss, y: c.y + rnd() * ss})) as Quad;
    const s = rectify(q, m, p.markerIn);
    if (s) { ws.push(s.w); hs.push(s.h); }
  }
  const sd = (v: number[]) => { const m = v.reduce((a, b) => a + b, 0) / v.length; return Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / v.length); };
  return {...base, spread: ws.length > 8 ? 2 * Math.max(sd(ws), sd(hs)) : 0};
}

/** The sheet size to design for: the measured size less its spread, rounded down to 1/8 in. */
export const usable = (v: number, spread: number) => Math.floor((v - spread) * 8 + 1e-6) / 8;

/** Inches for people: to a tenth, without a trailing zero. */
export const inches = (v: number, places = 1) => String(Math.round(v * 10 ** places) / 10 ** places);

// ---- the length key drawn on the picture -------------------------------------------------------------------------

export interface KeyShapes {
  /** Grid lines on the sheet, in picture pixels; major lines are the bold ones. */
  minor: [Pt, Pt][]; major: [Pt, Pt][];
  sheet: Quad | null; marker: Quad | null;
  /** Edge lengths, at the middle of each edge. */
  labels: {at: Pt; text: string}[];
  /** The key's own line, for the corner of the picture. */
  legend: string;
  /** Grid spacing in inches. */
  step: number;
}

/** The grid step for a sheet this size: inches on a small sheet, half feet on a big one. */
export function gridStep(longest: number): {step: number; every: number} {
  return longest <= 40 ? {step: 1, every: 6} : {step: 6, every: 4};
}

/**
 * The length key for one photo: a grid ruled on the sheet's surface (so it shrinks with the perspective, the way the
 * sheet does), the sheet and marker outlined, and each edge labelled with its length.
 */
export function keyShapes(p: SheetPhoto, size: SheetSize | null): KeyShapes {
  const marker = p.marker?.corners ?? null;
  const out: KeyShapes = {minor: [], major: [], sheet: cyclic(p.sheet), marker, labels: [], legend: '', step: 1};
  if (!size) {
    out.legend = marker ? 'Place the four sheet corners to measure it' : 'Place the marker to set the scale';
    return out;
  }
  const [W, Hh] = size.edges, {step, every} = gridStep(Math.max(W, Hh)), img = (x: number, y: number) => project(size.toImg, {x, y});
  out.step = step;
  // The grid is ruled on the sheet's surface, so it shrinks with the perspective the way the sheet does.
  const rule = (len: number, line: (d: number) => [Pt, Pt]) => {
    for (let k = 1; k * step < len - step * 0.25; k++) (k % every === 0 ? out.major : out.minor).push(line(k * step));
  };
  rule(W, d => [img(d, 0), img(d, Hh)]);
  rule(Hh, d => [img(0, d), img(W, d)]);
  out.labels = size.img.map((c, i) => ({at: {x: (c.x + size.img[(i + 1) % 4].x) / 2, y: (c.y + size.img[(i + 1) % 4].y) / 2}, text: `${inches(size.edges[i])} in`}));
  out.legend = `Grid ${step} in, bold every ${step * every} in · scale from the ${inches(p.markerIn, 2)} in marker`;
  return out;
}
