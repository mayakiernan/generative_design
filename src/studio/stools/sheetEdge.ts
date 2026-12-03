/**
 * A first pass at the sheet's outline in a photo, from colour. Plywood usually stands out from what it lies on, and
 * the marker lies on the sheet, so the ring just round the printed page is wood and a band along the photo's border
 * is background. Each pixel goes to whichever it looks more like (in Lab); the wood region holding the page is closed,
 * its holes filled, traced, and simplified into the nodes you then fine-tune. A sheet that is nearly a rectangle comes
 * back as its four corners, pulled onto the strongest edge, so the rectangle measurement applies. Low contrast gives
 * null (place the corners by hand), never an exception.
 */
import {hull, polyArea} from './marker';
import {homography, project, type H, type Pt, type Quad} from './photoScale';

/** At most this many nodes; a disc or a jagged edge is simplified until it fits. */
export const MAX_NODES = 48;
const WORK_EDGE = 1000;

// ---- colour ---------------------------------------------------------------------------------------------------------

const LIN = new Float32Array(256).map((_, i) => { const c = i / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
const fl = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);

/** The photo shrunk to WORK_EDGE on its long side (box-averaged), in Lab, three floats a pixel. */
export function labOf(rgba: ArrayLike<number>, w: number, h: number, edge = WORK_EDGE): {lab: Float32Array; w: number; h: number; f: number} {
  const f = Math.max(1, Math.ceil(Math.max(w, h) / edge)), sw = Math.floor(w / f), sh = Math.floor(h / f);
  const lab = new Float32Array(sw * sh * 3);
  for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
    let r = 0, g = 0, b = 0;
    for (let j = 0; j < f; j++) for (let i = 0; i < f; i++) { const k = ((y * f + j) * w + x * f + i) * 4; r += LIN[rgba[k]]; g += LIN[rgba[k + 1]]; b += LIN[rgba[k + 2]]; }
    const n = f * f; r /= n; g /= n; b /= n;
    const X = fl((0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047), Y = fl(0.2126 * r + 0.7152 * g + 0.0722 * b), Z = fl((0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883);
    const o = (y * sw + x) * 3;
    lab[o] = 116 * Y - 16; lab[o + 1] = 500 * (X - Y); lab[o + 2] = 200 * (Y - Z);
  }
  return {lab, w: sw, h: sh, f};
}

export interface Model {mu: [number, number, number]; sd: [number, number, number]}
const FLOOR: [number, number, number] = [5, 2.5, 2.5];

function model(lab: Float32Array, idx: number[]): Model {
  const mu: [number, number, number] = [0, 0, 0], sd: [number, number, number] = [0, 0, 0];
  for (const i of idx) for (let c = 0; c < 3; c++) mu[c] += lab[i * 3 + c];
  for (let c = 0; c < 3; c++) mu[c] /= idx.length;
  for (const i of idx) for (let c = 0; c < 3; c++) sd[c] += (lab[i * 3 + c] - mu[c]) ** 2;
  for (let c = 0; c < 3; c++) sd[c] = Math.max(FLOOR[c], Math.sqrt(sd[c] / idx.length) * 1.4);
  return {mu, sd};
}
export const away = (lab: Float32Array, i: number, m: Model) => Math.sqrt(((lab[i * 3] - m.mu[0]) / m.sd[0]) ** 2 + ((lab[i * 3 + 1] - m.mu[1]) / m.sd[1]) ** 2 + ((lab[i * 3 + 2] - m.mu[2]) / m.sd[2]) ** 2);
export const dE = (lab: Float32Array, i: number, c: number[]) => Math.hypot(lab[i * 3] - c[0], lab[i * 3 + 1] - c[1], lab[i * 3 + 2] - c[2]);
export function median(lab: Float32Array, idx: number[]): number[] {
  return [0, 1, 2].map(c => { const v = idx.map(i => lab[i * 3 + c]).sort((a, b) => a - b); return v[v.length >> 1]; });
}

/** The colour clusters of the background: k-means on the border band, a few rounds. */
function clusters(lab: Float32Array, idx: number[], k = 3): Model[] {
  if (idx.length < k * 20) return idx.length ? [model(lab, idx)] : [];
  const byL = [...idx].sort((a, b) => lab[a * 3] - lab[b * 3]);
  let centres = Array.from({length: k}, (_, j) => [0, 1, 2].map(c => lab[byL[Math.floor(((j + 0.5) / k) * byL.length)] * 3 + c]));
  let groups: number[][] = [];
  for (let round = 0; round < 8; round++) {
    groups = centres.map(() => []);
    for (const i of idx) { let best = 0, bd = Infinity; centres.forEach((c, j) => { const d = dE(lab, i, c); if (d < bd) { bd = d; best = j; } }); groups[best].push(i); }
    centres = groups.map((g, j) => (g.length ? median(lab, g) : centres[j]));
  }
  return groups.filter(g => g.length >= 20).map(g => model(lab, g));
}

// ---- masks ----------------------------------------------------------------------------------------------------------

/** Grow (or, on the complement, shrink) a mask by a square of radius r, with running sums along rows then columns. */
export function dilate(m: Uint8Array, w: number, h: number, r: number): Uint8Array {
  if (r <= 0) return m.slice();
  const tmp = new Uint8Array(w * h), out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    let run = 0;
    for (let x = 0; x < Math.min(r, w); x++) run += m[y * w + x];
    for (let x = 0; x < w; x++) {
      if (x + r < w) run += m[y * w + x + r];
      if (x - r - 1 >= 0) run -= m[y * w + x - r - 1];
      tmp[y * w + x] = run > 0 ? 1 : 0;
    }
  }
  for (let x = 0; x < w; x++) {
    let run = 0;
    for (let y = 0; y < Math.min(r, h); y++) run += tmp[y * w + x];
    for (let y = 0; y < h; y++) {
      if (y + r < h) run += tmp[(y + r) * w + x];
      if (y - r - 1 >= 0) run -= tmp[(y - r - 1) * w + x];
      out[y * w + x] = run > 0 ? 1 : 0;
    }
  }
  return out;
}
const invert = (m: Uint8Array) => m.map(v => 1 - v);
export const erode = (m: Uint8Array, w: number, h: number, r: number) => invert(dilate(invert(m), w, h, r));

/** The 4-connected piece of the mask holding any of the seeds; empty when no seed is set. */
function component(m: Uint8Array, w: number, h: number, seeds: number[]): Uint8Array {
  const out = new Uint8Array(w * h), q = new Int32Array(w * h);
  let n = 0;
  for (const s of seeds) if (m[s] && !out[s]) { out[s] = 1; q[n++] = s; }
  for (let head = 0; head < n; head++) {
    const p = q[head], x = p % w;
    for (const nb of [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, p >= w ? p - w : -1, p < w * (h - 1) ? p + w : -1]) if (nb >= 0 && m[nb] && !out[nb]) { out[nb] = 1; q[n++] = nb; }
  }
  return out;
}

/** The mask with every hole filled: anything the outside cannot reach is inside. */
function fillHoles(m: Uint8Array, w: number, h: number): Uint8Array {
  const free = invert(m), seeds: number[] = [];
  for (let x = 0; x < w; x++) seeds.push(x, (h - 1) * w + x);
  for (let y = 0; y < h; y++) seeds.push(y * w, y * w + w - 1);
  const outside = component(free, w, h, seeds);
  return outside.map(v => 1 - v);
}

/** Fill a convex-or-not polygon (small-image pixels) into a mask, by pixel centres. */
export function fillPolygon(m: Uint8Array, w: number, h: number, poly: Pt[]) {
  for (let y = 0; y < h; y++) {
    const yc = y + 0.5, xs: number[] = [];
    poly.forEach((a, i) => { const b = poly[(i + 1) % poly.length]; if ((a.y > yc) !== (b.y > yc)) xs.push(a.x + ((yc - a.y) * (b.x - a.x)) / (b.y - a.y)); });
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) for (let x = Math.max(0, Math.ceil(xs[k] - 0.5)); x <= Math.min(w - 1, Math.floor(xs[k + 1] - 0.5)); x++) m[y * w + x] = 1;
  }
}

// ---- the outline ----------------------------------------------------------------------------------------------------

/** Moore-neighbour trace of the mask's outer boundary, from its first pixel in reading order; pixel centres. */
function trace(m: Uint8Array, w: number, h: number): Pt[] {
  let start = -1;
  for (let i = 0; i < w * h; i++) if (m[i]) { start = i; break; }
  if (start < 0) return [];
  const D = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
  const on = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && m[y * w + x] === 1;
  let cx = start % w, cy = (start - cx) / w, back = 4;
  const out: Pt[] = [];
  let first: [number, number, number] | null = null;
  for (let steps = 0; steps < 4 * (w + h) * 8; steps++) {
    let found = -1;
    for (let k = 1; k <= 8; k++) { const d = (back + k) % 8; if (on(cx + D[d][0], cy + D[d][1])) { found = d; break; } }
    if (found < 0) break;
    if (first && cx === first[0] && cy === first[1] && found === first[2]) break;
    if (!first) first = [cx, cy, found];
    out.push({x: cx + 0.5, y: cy + 0.5});
    const pd = (found + 7) % 8, nx = cx + D[found][0], ny = cy + D[found][1];
    const bx = cx + D[pd][0] - nx, by = cy + D[pd][1] - ny;
    back = D.findIndex(([a, b]) => a === bx && b === by);
    cx = nx; cy = ny;
  }
  return out;
}

/** Douglas–Peucker on a closed outline: split at the point farthest from the first, simplify both halves. */
export function simplifyClosed(pts: Pt[], eps: number): Pt[] {
  if (pts.length <= 4) return pts;
  let far = 0, fd = -1;
  pts.forEach((p, i) => { const d = (p.x - pts[0].x) ** 2 + (p.y - pts[0].y) ** 2; if (d > fd) { fd = d; far = i; } });
  const ring = [...pts, pts[0]], keep = new Set([0, far]);
  const dpRing = (a: number, b: number) => {
    const A = ring[a], B = ring[b], L = Math.hypot(B.x - A.x, B.y - A.y) || 1;
    let worst = -1, wd = eps;
    for (let i = a + 1; i < b; i++) { const d = Math.abs((B.x - A.x) * (A.y - ring[i].y) - (A.x - ring[i].x) * (B.y - A.y)) / L; if (d > wd) { wd = d; worst = i; } }
    if (worst >= 0) { keep.add(worst % pts.length); dpRing(a, worst); dpRing(worst, b); }
  };
  dpRing(0, far);
  dpRing(far, pts.length);
  return [...keep].sort((a, b) => a - b).map(i => pts[i]);
}

/** The strongest brightness step near a line from a to b, as a fitted line; null when the edge is too faint. */
function edgeLine(gray: (x: number, y: number) => number, a: Pt, b: Pt, inward: Pt, reach: number): {p: Pt; u: Pt} | null {
  const L = Math.hypot(b.x - a.x, b.y - a.y), nx = inward.x, ny = inward.y, pts: Pt[] = [];
  const n = Math.max(8, Math.min(60, Math.round(L / 6)));
  for (let k = 0; k <= n; k++) {
    const t = 0.12 + (0.76 * k) / n, px = a.x + (b.x - a.x) * t, py = a.y + (b.y - a.y) * t, prof: number[] = [];
    for (let s = -reach; s <= reach; s++) prof.push(gray(px + nx * s, py + ny * s));
    let best = 0, bs = -1;
    for (let j = 1; j < prof.length - 1; j++) { const g = Math.abs(prof[j + 1] - prof[j - 1]); if (g > best) { best = g; bs = j; } }
    if (best < 12 || bs <= 1 || bs >= prof.length - 2) continue;
    // A parabola through the gradient peak and its neighbours places the edge to a fraction of a pixel.
    const g0 = Math.abs(prof[bs] - prof[bs - 2]), g2 = Math.abs(prof[bs + 2] - prof[bs]), den = g0 - 2 * best + g2;
    const off = den ? (0.5 * (g0 - g2)) / den : 0, s = -reach + bs + Math.max(-0.5, Math.min(0.5, off));
    pts.push({x: px + nx * s, y: py + ny * s});
  }
  if (pts.length < 6) return null;
  const mx = pts.reduce((s, p) => s + p.x, 0) / pts.length, my = pts.reduce((s, p) => s + p.y, 0) / pts.length;
  let sxx = 0, sxy = 0, syy = 0;
  for (const p of pts) { sxx += (p.x - mx) ** 2; sxy += (p.x - mx) * (p.y - my); syy += (p.y - my) ** 2; }
  const th = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  return {p: {x: mx, y: my}, u: {x: Math.cos(th), y: Math.sin(th)}};
}

function meet(l1: {p: Pt; u: Pt}, l2: {p: Pt; u: Pt}): Pt | null {
  const den = l1.u.x * l2.u.y - l1.u.y * l2.u.x;
  if (Math.abs(den) < Math.sin((10 * Math.PI) / 180)) return null;
  const t = ((l2.p.x - l1.p.x) * l2.u.y - (l2.p.y - l1.p.y) * l2.u.x) / den;
  return {x: l1.p.x + l1.u.x * t, y: l1.p.y + l1.u.y * t};
}
const onto = (l: {p: Pt; u: Pt}, q: Pt): Pt => { const t = (q.x - l.p.x) * l.u.x + (q.y - l.p.y) * l.u.y; return {x: l.p.x + l.u.x * t, y: l.p.y + l.u.y * t}; };

/**
 * Sharpen a simplified outline at full size: each long edge is pulled onto the strongest brightness step near it and
 * fitted with a line; where two long edges meet at a real corner the corner goes where their lines cross, and a run
 * of short edges between them (a corner the smoothing clipped) collapses into that point. Short edges elsewhere (a
 * disc, a jagged edge) keep their nodes.
 */
function sharpen(gray: (x: number, y: number) => number, pts: Pt[], reach: number): Pt[] {
  const n = pts.length;
  const perim = pts.reduce((s, p, i) => s + Math.hypot(pts[(i + 1) % n].x - p.x, pts[(i + 1) % n].y - p.y), 0);
  const area = pts.reduce((s, p, i) => s + p.x * pts[(i + 1) % n].y - pts[(i + 1) % n].x * p.y, 0), turn = area > 0 ? 1 : -1;
  const longMin = Math.max(4 * reach, perim * 0.04);
  const lines = pts.map((a, i) => {
    const b = pts[(i + 1) % n], L = Math.hypot(b.x - a.x, b.y - a.y);
    if (L < longMin) return null;
    // Inward normal for the outline's winding.
    return edgeLine(gray, a, b, {x: (-(b.y - a.y) / L) * turn, y: ((b.x - a.x) / L) * turn}, reach);
  });
  if (!lines.some(Boolean)) return pts;
  const out: Pt[] = [];
  // Start just after a long edge, so every run of short edges is seen whole.
  const first = lines.findIndex(Boolean);
  for (let k = 1; k <= n; k++) {
    const i = (first + k) % n; // node i sits between edge i-1 and edge i
    const before = lines[(i + n - 1) % n];
    if (!before) continue; // handled with its run below
    if (lines[i]) {
      const x = meet(before, lines[i]);
      out.push(x && Math.hypot(x.x - pts[i].x, x.y - pts[i].y) < 3 * reach ? x : onto(before, pts[i]));
      continue;
    }
    // A run of short edges from node i: find the next long edge, and try to meet it.
    let j = i;
    while (!lines[j % n] && j - i < n) j++;
    const after = lines[j % n], run: Pt[] = [];
    for (let m = i; m <= j; m++) run.push(pts[m % n]);
    const x = after ? meet(before, after) : null;
    const span = run.reduce((s, p, m) => (m ? s + Math.hypot(p.x - run[m - 1].x, p.y - run[m - 1].y) : 0), 0);
    if (x && run.every(p => Math.hypot(p.x - x.x, p.y - x.y) < span + 3 * reach) && span < longMin * 1.5) {
      out.push(x);
      k += j - i; // the run's other nodes are gone
    } else {
      out.push(onto(before, pts[i]));
      for (let m = i + 1; m < j; m++) out.push(pts[m % n]);
      if (after && j % n !== i) { out.push(onto(after, pts[j % n])); }
      k += j - i;
    }
  }
  return out.length >= 3 ? out : pts;
}

/**
 * The printed page round the marker (and the marker itself): paper-coloured pixels joined to the marker, no further
 * than a page reaches from it. `quad` is the marker's corners in this image's pixels, printed top left first.
 */
export function paperMask(lab: Float32Array, sw: number, sh: number, quad: Quad, markerIn: number): Uint8Array {
  const N = sw * sh, paper = new Uint8Array(N), s = markerIn;
  const toImg: H = homography([{x: 0, y: 0}, {x: s, y: 0}, {x: s, y: s}, {x: 0, y: s}], quad);
  const toPlane = homography(quad, [{x: 0, y: 0}, {x: s, y: 0}, {x: s, y: s}, {x: 0, y: s}]);
  fillPolygon(paper, sw, sh, quad);
  const white = [1.5, 2.5, 3.5, 4.5, 5.5].map(t => project(toImg, {x: (t * s) / 7, y: (1.5 * s) / 7})).map(p => Math.floor(p.y) * sw + Math.floor(p.x)).filter(i => i >= 0 && i < N);
  const pc = white.length ? median(lab, white) : [92, 0, 2];
  const q = new Int32Array(N);
  let n = 0;
  for (const t of [[0.5, -0.06], [0.5, 1.06], [-0.06, 0.5], [1.06, 0.5]]) {
    const p = project(toImg, {x: t[0] * s, y: t[1] * s}), i = Math.floor(p.y) * sw + Math.floor(p.x);
    if (i >= 0 && i < N && !paper[i] && dE(lab, i, pc) < 22) { paper[i] = 1; q[n++] = i; }
  }
  for (let head = 0; head < n; head++) {
    const i = q[head], x = i % sw, y = (i - x) / sw;
    for (const nb of [x > 0 ? i - 1 : -1, x < sw - 1 ? i + 1 : -1, y > 0 ? i - sw : -1, y < sh - 1 ? i + sw : -1]) {
      if (nb < 0 || paper[nb] || dE(lab, nb, pc) >= 22) continue;
      const pl = project(toPlane, {x: (nb % sw) + 0.5, y: Math.floor(nb / sw) + 0.5});
      if (Math.hypot(pl.x - s / 2, pl.y - s / 2) > s * 1.5) continue;
      paper[nb] = 1; q[n++] = nb;
    }
  }
  return paper;
}

export interface SheetFound {
  /** Nodes in the photo's pixels, in order round the sheet. */
  outline: Pt[];
  /** How sure: the share of the outline's area the wood colour actually fills (1 for a clean find). */
  fill: number;
}

/**
 * Find the sheet. `marker` (the printed marker's corners, printed top left first, in the photo's pixels) says where
 * the page is; without it the middle of the photo is taken as wood.
 */
export function findSheet(rgba: ArrayLike<number>, w: number, h: number, marker: Quad | null, markerIn = 6): SheetFound | null {
  const {lab, w: sw, h: sh, f} = labOf(rgba, w, h), N = sw * sh, minDim = Math.min(sw, sh);
  const small = (p: Pt): Pt => ({x: p.x / f, y: p.y / f});
  const paper = new Uint8Array(N);
  let seedPixels: number[] = [];
  if (marker) {
    paper.set(paperMask(lab, sw, sh, marker.map(small) as Quad, markerIn));
    const near = dilate(paper, sw, sh, Math.max(2, Math.round(minDim * 0.012))), far = dilate(paper, sw, sh, Math.max(5, Math.round(minDim * 0.04)));
    for (let i = 0; i < N; i++) if (far[i] && !near[i]) seedPixels.push(i);
  } else {
    // No marker: the middle of the photo, less anything paper-white or ink-black (the page may still be there).
    const woodish = (i: number) => lab[i * 3] > 22 && !(lab[i * 3] > 82 && Math.hypot(lab[i * 3 + 1], lab[i * 3 + 2]) < 9);
    for (const k of [0.08, 0.2, 0.3]) {
      seedPixels = [];
      for (let y = Math.floor(sh * (0.5 - k)); y < sh * (0.5 + k); y++) for (let x = Math.floor(sw * (0.5 - k)); x < sw * (0.5 + k); x++) if (woodish(y * sw + x)) seedPixels.push(y * sw + x);
      if (seedPixels.length > 400) break;
    }
  }
  if (seedPixels.length < 30) return null;
  // Wood: the seed ring, less anything far from its typical colour (a ring that clips the sheet's edge).
  const mid = median(lab, seedPixels);
  seedPixels = seedPixels.filter(i => dE(lab, i, mid) < 20);
  if (seedPixels.length < 30) return null;
  const wood = model(lab, seedPixels);
  // Background: the photo's border band, less anything that looks like the wood (a sheet running off the edge).
  const band = Math.max(2, Math.round(minDim * 0.03)), border: number[] = [];
  for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) if ((x < band || y < band || x >= sw - band || y >= sh - band) && away(lab, y * sw + x, wood) > 3) border.push(y * sw + x);
  const bg = clusters(lab, border);
  const fg = new Uint8Array(N);
  for (let i = 0; i < N; i++) {
    if (paper[i]) { fg[i] = 1; continue; }
    const dw = away(lab, i, wood);
    if (dw > 6) continue;
    let db = Infinity;
    for (const c of bg) db = Math.min(db, away(lab, i, c));
    if (dw < db) fg[i] = 1;
  }
  const seeds = marker ? [...paper.keys()].filter(i => paper[i]) : seedPixels;
  const r = Math.max(2, Math.round(minDim * 0.008));
  let m = component(fg, sw, sh, seeds);
  m = erode(dilate(m, sw, sh, r), sw, sh, r);
  m = fillHoles(m, sw, sh);
  m = dilate(erode(m, sw, sh, 1), sw, sh, 1);
  const inside = seeds.find(i => m[i]);
  m = component(m, sw, sh, inside === undefined ? [] : [inside]);
  let area = 0, edge = 0;
  for (let i = 0; i < N; i++) if (m[i]) { area++; const x = i % sw, y = (i - x) / sw; if (x === 0 || y === 0 || x === sw - 1 || y === sh - 1) edge++; }
  // Too small, or spilled along the photo's edge into the background: no trustworthy find.
  if (area < N * 0.02 || edge > 2 * (sw + sh) * 0.35) return null;
  const traced = trace(m, sw, sh);
  if (traced.length < 8) return null;
  const big = traced.map(p => ({x: p.x * f, y: p.y * f}));
  const hl = hull(big), fill = Math.min(1, (area * f * f) / Math.max(1, polyArea(hl)));
  const perim = big.reduce((s, p, i) => s + Math.hypot(big[(i + 1) % big.length].x - p.x, big[(i + 1) % big.length].y - p.y), 0);
  let eps = Math.max(f, perim * 0.0025), out = simplifyClosed(big, eps);
  while (out.length > MAX_NODES) { eps *= 1.4; out = simplifyClosed(big, eps); }
  const gray = (x: number, y: number) => {
    const xi = Math.max(0, Math.min(w - 1, Math.round(x - 0.5))), yi = Math.max(0, Math.min(h - 1, Math.round(y - 0.5))), k = (yi * w + xi) * 4;
    return (rgba[k] * 77 + rgba[k + 1] * 150 + rgba[k + 2] * 29) >> 8;
  };
  out = sharpen(gray, out, Math.max(4, f * 3));
  return {outline: out, fill};
}
