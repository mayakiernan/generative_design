/**
 * A first pass at the sheet's outline in a photo, from colour. Plywood usually stands out from what it lies on, and
 * the marker lies on the sheet, so the ring just round the printed page is wood and a band along the photo's border
 * is background. Each pixel goes to whichever it looks more like (in Lab, forgiving shade); the wood region is closed,
 * its holes filled, traced, and simplified into the nodes you then fine-tune. A sheet that is nearly a rectangle comes
 * back as its four corners, pulled onto the strongest edge, so the rectangle measurement applies. Low contrast gives
 * null (place the corners by hand), never an exception.
 *
 * The white page is the trap: taken for wood, it comes back as the sheet. So the page is found first (with a marker,
 * from the marker's own white; without one, as the lightest patch with ink in it), the wood is sampled round it, and
 * an answer no bigger than the page is tried again from further out, or dropped.
 */
import {hull, polyArea} from './marker';
import {homography, project, squareTo, type H, type Pt, type Quad} from './photoScale';

/** At most this many nodes; a disc or a jagged edge is simplified until it fits. */
export const MAX_NODES = 6;
/** How many nodes an outline may keep while it is sharpened, before it is cut down to MAX_NODES. */
const FINE_NODES = 48;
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

/**
 * k-means on Lab, a few rounds, from centres at these points of the lightness range (evenly spread by default): the
 * pixels of each group.
 */
function kmeans(lab: Float32Array, idx: number[], k = 3, at?: number[]): number[][] {
  if (idx.length < k * 20) return idx.length ? [idx] : [];
  const byL = [...idx].sort((a, b) => lab[a * 3] - lab[b * 3]), q = at ?? Array.from({length: k}, (_, j) => (j + 0.5) / k);
  let centres = q.map(t => [0, 1, 2].map(c => lab[byL[Math.floor(t * byL.length)] * 3 + c]));
  let groups: number[][] = [];
  for (let round = 0; round < 8; round++) {
    groups = centres.map(() => []);
    for (const i of idx) { let best = 0, bd = Infinity; centres.forEach((c, j) => { const d = dE(lab, i, c); if (d < bd) { bd = d; best = j; } }); groups[best].push(i); }
    centres = groups.map((g, j) => (g.length ? median(lab, g) : centres[j]));
  }
  return groups;
}
/** The colour clusters of the background: k-means on the border band. */
const clusters = (lab: Float32Array, idx: number[], k = 3): Model[] => kmeans(lab, idx, k).filter(g => g.length >= 20).map(g => model(lab, g));

/** Chroma taken to a reference lightness: shade darkens a colour but keeps a/(L+16) and b/(L+16) about the same. */
function chromaAt(lab: Float32Array, i: number, L: number): [number, number] {
  const k = Math.min(3, (L + 16) / Math.max(4, lab[i * 3] + 16));
  return [lab[i * 3 + 1] * k, lab[i * 3 + 2] * k];
}
/** Like `away`, but forgiving shade: chroma is compared at the model's lightness, so wood in shadow still looks like wood. */
export function awayLit(lab: Float32Array, i: number, m: Model): number {
  const [a, b] = chromaAt(lab, i, m.mu[0]);
  return Math.sqrt(((lab[i * 3] - m.mu[0]) / m.sd[0]) ** 2 + ((a - m.mu[1]) / m.sd[1]) ** 2 + ((b - m.mu[2]) / m.sd[2]) ** 2);
}
/** Paper, lit or in shade: near the paper's own colour once its chroma is taken back to the paper's lightness. */
export function paperLike(lab: Float32Array, i: number, pc: number[]): boolean {
  const L = lab[i * 3];
  if (L < pc[0] - 45 || L > pc[0] + 15) return false;
  const [a, b] = chromaAt(lab, i, pc[0]);
  return Math.hypot(a - pc[1], b - pc[2]) < 9;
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
export function component(m: Uint8Array, w: number, h: number, seeds: number[]): Uint8Array {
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
export function fillHoles(m: Uint8Array, w: number, h: number): Uint8Array {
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

/** Keep the largest deviations from straight edges first, up to `max` nodes (the editing limit unless asked). */
export function simplifyClosed(pts: Pt[], eps: number, max = MAX_NODES): Pt[] {
  if (pts.length <= 4) return pts;
  let far = 0, fd = -1;
  pts.forEach((p, i) => { const d = (p.x - pts[0].x) ** 2 + (p.y - pts[0].y) ** 2; if (d > fd) { fd = d; far = i; } });
  const ring = [...pts, pts[0]];
  const keep = [0, far, pts.length];
  while (keep.length <= max) {
    let split = -1, insertAt = -1, worst = eps;
    for (let j = 1; j < keep.length; j++) {
      const a = keep[j - 1], b = keep[j], A = ring[a], B = ring[b];
      const length = Math.hypot(B.x - A.x, B.y - A.y) || 1;
      for (let i = a + 1; i < b; i++) {
        const p = ring[i], distance = Math.abs((B.x - A.x) * (A.y - p.y) - (A.x - p.x) * (B.y - A.y)) / length;
        if (distance > worst) { worst = distance; split = i; insertAt = j; }
      }
    }
    if (split < 0) break;
    keep.splice(insertAt, 0, split);
  }
  return keep.slice(0, -1).map(i => pts[i]);
}

/** Spread the vertices around a convex curve instead of clustering them at its largest deviations. */
function sampleConvexEdge(outer: Pt[], coarse: Pt[]): Pt[] {
  const ends = [0];
  outer.forEach((p, i) => {
    const q = outer[(i + 1) % outer.length];
    ends.push(ends[i] + Math.hypot(p.x - q.x, p.y - q.y));
  });
  const step = ends[outer.length] / MAX_NODES;
  let best = coarse, bestArea = polyArea(coarse);
  for (let phase = 0; phase < 12; phase++) {
    const sampled: Pt[] = [];
    let edge = 0;
    for (let i = 0; i < MAX_NODES; i++) {
      const dist = step * (i + phase / 12);
      while (ends[edge + 1] <= dist) edge++;
      const a = outer[edge], b = outer[(edge + 1) % outer.length];
      const t = (dist - ends[edge]) / (ends[edge + 1] - ends[edge]);
      sampled.push({x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y)});
    }
    const area = polyArea(sampled);
    if (area > bestArea) { best = sampled; bestArea = area; }
  }
  return best;
}

/** The strongest brightness step near a line from a to b, as a fitted line; null when the edge is too faint. */
function edgeLine(gray: (x: number, y: number) => number, a: Pt, b: Pt, inward: Pt, reach: number, continuous = false): {p: Pt; u: Pt} | null {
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
  if (pts.length < (continuous ? Math.max(6, n * 0.65) : 6)) return null;
  let fit = pts;
  if (continuous) {
    // Fit the edge supported by the most samples, so local tape and hardware
    // cannot pull the line off the actual panel edge.
    fit = [];
    for (const [i, p] of pts.entries()) for (const q of pts.slice(i + 1)) {
      const dx = q.x - p.x, dy = q.y - p.y, length = Math.hypot(dx, dy);
      if (length < L * 0.35) continue;
      const inliers = pts.filter(r => Math.abs(dx * (r.y - p.y) - dy * (r.x - p.x)) < 3 * length);
      if (inliers.length > fit.length) fit = inliers;
    }
    if (fit.length < n * 0.55) return null;
  }
  const mx = fit.reduce((s, p) => s + p.x, 0) / fit.length, my = fit.reduce((s, p) => s + p.y, 0) / fit.length;
  let sxx = 0, sxy = 0, syy = 0;
  for (const p of fit) { sxx += (p.x - mx) ** 2; sxy += (p.x - mx) * (p.y - my); syy += (p.y - my) ** 2; }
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
 * of short edges between them (a corner the smoothing clipped) collapses into that point. A long edge too faint to
 * find a step on (wood much like the floor) keeps its own line, so its corners still meet. Short edges elsewhere (a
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
    return edgeLine(gray, a, b, {x: (-(b.y - a.y) / L) * turn, y: ((b.x - a.x) / L) * turn}, reach) ?? {p: {x: (a.x + b.x) / 2, y: (a.y + b.y) / 2}, u: {x: (b.x - a.x) / L, y: (b.y - a.y) / L}};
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
 * Nodes that are not corners, gone: a node between two long edges that turn by less than a few degrees (a slight
 * bend in a straight edge, which `sharpen` cannot meet) is dropped, so a rectangle keeps only its four corners.
 * A curve's nodes turn far more than that, and short edges are left alone.
 */
export function straighten(pts: Pt[], reach: number, maxTurnDeg = 6): Pt[] {
  let out = pts.slice();
  const perim = pts.reduce((s, p, i) => s + Math.hypot(pts[(i + 1) % pts.length].x - p.x, pts[(i + 1) % pts.length].y - p.y), 0);
  const longMin = Math.max(4 * reach, perim * 0.04), limit = (maxTurnDeg * Math.PI) / 180;
  for (let changed = true; changed && out.length > 3;) {
    changed = false;
    for (let i = 0; i < out.length && out.length > 3; i++) {
      const a = out[(i + out.length - 1) % out.length], p = out[i], b = out[(i + 1) % out.length];
      if (Math.hypot(p.x - a.x, p.y - a.y) < longMin || Math.hypot(b.x - p.x, b.y - p.y) < longMin) continue;
      let turn = Math.atan2(b.y - p.y, b.x - p.x) - Math.atan2(p.y - a.y, p.x - a.x);
      turn = Math.abs(Math.atan2(Math.sin(turn), Math.cos(turn)));
      if (turn < limit) { out.splice(i, 1); changed = true; i--; }
    }
  }
  return out;
}

/**
 * Gloss, finish and old hardware can break up the wood mask. Recover a rectangular panel
 * only when all four sides of its outer envelope have a continuous image edge.
 */
function panelCorners(gray: (x: number, y: number) => number, outer: Pt[], reach: number): Pt[] | null {
  const th = squareTo(outer), c = Math.cos(th), s = Math.sin(th);
  const xs = outer.map(p => p.x * c + p.y * s), ys = outer.map(p => -p.x * s + p.y * c);
  const l = Math.min(...xs), r = Math.max(...xs), t = Math.min(...ys), b = Math.max(...ys);
  const box = [[l, t], [r, t], [r, b], [l, b]].map(([x, y]) => ({x: x * c - y * s, y: x * s + y * c}));
  const lines = box.map((a, i) => {
    const b = box[(i + 1) % 4], dx = b.x - a.x, dy = b.y - a.y, length = Math.hypot(dx, dy);
    return edgeLine(gray, a, b, {x: -dy / length, y: dx / length}, reach, true);
  });
  if (lines.some(line => !line)) return null;
  const corners = lines.map((line, i) => meet(lines[(i + 3) % 4]!, line!));
  if (!corners.every((p, i): p is Pt => !!p && Math.hypot(p.x - box[i].x, p.y - box[i].y) < 2 * reach)) return null;
  return corners;
}

// ---- the printed page -----------------------------------------------------------------------------------------------

/** Where the printed page can reach, in marker-plane inches: Letter or A4, the marker centred across it near the top. */
const PAGE_X = 4.6, PAGE_TOP = -0.9, PAGE_BOTTOM = 11.6;
const onPage = (p: Pt, s: number, pad = 0) => p.x >= s / 2 - PAGE_X - pad && p.x <= s / 2 + PAGE_X + pad && p.y >= PAGE_TOP - pad && p.y <= PAGE_BOTTOM + pad;
const square = (s: number): Quad => [{x: 0, y: 0}, {x: s, y: 0}, {x: s, y: s}, {x: 0, y: s}];

/** The paper's colour in this photo: the white ring inside the marker. */
export function paperColour(lab: Float32Array, sw: number, sh: number, quad: Quad, s: number): number[] {
  const toImg = homography(square(s), quad), white: number[] = [];
  for (let k = 1; k <= 5; k++) for (const [cx, cy] of [[k, 1], [k, 5], [1, k], [5, k]]) {
    const p = project(toImg, {x: ((cx + 0.5) * s) / 7, y: ((cy + 0.5) * s) / 7}), x = Math.floor(p.x), y = Math.floor(p.y);
    if (x >= 0 && y >= 0 && x < sw && y < sh) white.push(y * sw + x);
  }
  return white.length ? median(lab, white) : [92, 0, 2];
}

/**
 * The printed page round the marker (and the marker itself): paper joined to the marker, step by step, within the
 * reach of a Letter or A4 page. Each step is small (the page's own edge is a big one), and the colour stays near the
 * paper's own, in light or in shade: a shadow across the page does not cut it short. `quad` is the marker's corners
 * in this image's pixels, printed top left first.
 */
export function paperMask(lab: Float32Array, sw: number, sh: number, quad: Quad, markerIn: number): Uint8Array {
  const N = sw * sh, paper = new Uint8Array(N), s = markerIn;
  const toImg = homography(square(s), quad), toPlane = homography(quad, square(s));
  fillPolygon(paper, sw, sh, quad);
  const pc = paperColour(lab, sw, sh, quad, s);
  const q = new Int32Array(N);
  let n = 0;
  // Seeds just outside each side, several along it (a ruler tick may lie under one), and close in, for a marker cut
  // out with a thin border.
  for (const t of [0.25, 0.5, 0.75]) for (const o of [0.02, 0.06]) for (const [u, v] of [[t, -o], [t, 1 + o], [-o, t], [1 + o, t]]) {
    const p = project(toImg, {x: u * s, y: v * s}), x = Math.floor(p.x), y = Math.floor(p.y), i = y * sw + x;
    if (x >= 0 && y >= 0 && x < sw && y < sh && !paper[i] && dE(lab, i, pc) < 22) { paper[i] = 1; q[n++] = i; }
  }
  for (let head = 0; head < n; head++) {
    const i = q[head], x = i % sw, y = (i - x) / sw, here = [lab[i * 3], lab[i * 3 + 1], lab[i * 3 + 2]];
    for (const nb of [x > 0 ? i - 1 : -1, x < sw - 1 ? i + 1 : -1, y > 0 ? i - sw : -1, y < sh - 1 ? i + sw : -1]) {
      if (nb < 0 || paper[nb]) continue;
      const step = dE(lab, nb, here);
      if (!((step < 14 && dE(lab, nb, pc) < 22) || (step < 7 && paperLike(lab, nb, pc)))) continue;
      if (!onPage(project(toPlane, {x: (nb % sw) + 0.5, y: Math.floor(nb / sw) + 0.5}), s)) continue;
      paper[nb] = 1; q[n++] = nb;
    }
  }
  return paper;
}

// ---- finding the sheet ----------------------------------------------------------------------------------------------

export interface SheetFound {
  /** Nodes in the photo's pixels, in order round the sheet. */
  outline: Pt[];
  /** How sure: the share of the outline's hull the find actually fills (1 for a clean convex find). */
  fill: number;
  /** The printed page reaches past the sheet's edge, so the edge under it is a guess. */
  pageOverEdge?: boolean;
  /** The share of the photo's border that looks like the wood: high when the wood is close in colour to what it lies on. */
  lookalike?: number;
  /** What found it: the wood's colour, or the segmentation model. */
  by?: 'colour' | 'model';
  /** The model's own confidence in its mask, 0 to 1. */
  score?: number;
}

/** Past this share of the border looking like the wood, a colour find is a guess. */
export const LOOKALIKE = 0.25;

/**
 * A find to hand to the segmentation model (from colour), or one the model was not sure of: one that fills little
 * of its hull, or lies on a background much like the wood. Node count says nothing here: MAX_NODES is an editing
 * limit, and every curved piece reaches it.
 */
export function unsure(s: SheetFound): boolean {
  if (s.by === 'model') return (s.score ?? 0) < 0.8;
  return s.fill < 0.9 || (s.lookalike ?? 0) > LOOKALIKE;
}

/** The photo at the size the finders work at, in Lab. */
export interface Work {lab: Float32Array; sw: number; sh: number; f: number; N: number; minDim: number}
export interface Region {m: Uint8Array; area: number; edge: number}

/** The pixels in a band round a mask, from `inner` to `outer` of the image's short side away. */
function ringAround(W: Work, mask: Uint8Array, inner: number, outer: number): number[] {
  const near = dilate(mask, W.sw, W.sh, Math.max(2, Math.round(W.minDim * inner))), far = dilate(mask, W.sw, W.sh, Math.max(5, Math.round(W.minDim * outer)));
  const out: number[] = [];
  for (let i = 0; i < W.N; i++) if (far[i] && !near[i]) out.push(i);
  return out;
}

/**
 * Wood to learn from, round a mask (the page): a ring just outside it, less paper and ink, and less anything that
 * looks like the background (where the page lies near the sheet's edge, some of the ring is floor). Still on the page
 * or its ink, the ring moves further out.
 */
export function woodRound(W: Work, mask: Uint8Array, pc: number[] | null, bg: Model[]): number[] {
  const {lab} = W;
  for (const [a, b] of [[0.012, 0.04], [0.04, 0.08], [0.08, 0.14]]) {
    const ring = ringAround(W, mask, a, b), notPaper = ring.filter(i => lab[i * 3] > 22 && !(pc && paperLike(lab, i, pc)));
    if (notPaper.length < Math.max(30, ring.length * 0.2)) continue;
    const notBg = notPaper.filter(i => bg.every(c => awayLit(lab, i, c) > 3));
    return notBg.length >= Math.max(30, ring.length * 0.15) ? notBg : notPaper;
  }
  return ringAround(W, mask, 0.012, 0.04);
}

/** The photo's border band: mostly background. */
export function borderBand(W: Work): number[] {
  const {sw, sh, minDim} = W, band = Math.max(2, Math.round(minDim * 0.03)), out: number[] = [];
  for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) if (x < band || y < band || x >= sw - band || y >= sh - band) out.push(y * sw + x);
  return out;
}

/**
 * The wood region grown from `seeds`: each pixel goes to the wood or to the background (from the photo's border
 * band), whichever it looks more like, forgiving shade. The page (`paper`) hides what is under it: where the wood
 * reaches round it, it lies on the sheet; where it hangs past the wood's edge, it does not count.
 */
function grow(W: Work, seedPixels: number[], paper: Uint8Array): (Region & {wood: Model}) | null {
  const {lab, sw, sh, N, minDim} = W;
  if (seedPixels.length < 30) return null;
  const mid = median(lab, seedPixels), seeds = seedPixels.filter(i => dE(lab, i, mid) < 20);
  if (seeds.length < 30) return null;
  const wood = model(lab, seeds);
  // Background: the photo's border band, less anything that looks like the wood (a sheet running off the edge).
  const bg = clusters(lab, borderBand(W).filter(i => !paper[i] && awayLit(lab, i, wood) > 3));
  const fg = new Uint8Array(N);
  for (let i = 0; i < N; i++) {
    if (paper[i]) continue;
    const dw = awayLit(lab, i, wood);
    if (dw > 6) continue;
    let db = Infinity;
    for (const c of bg) db = Math.min(db, awayLit(lab, i, c));
    if (dw < db) fg[i] = 1;
  }
  const r = Math.max(2, Math.round(minDim * 0.008));
  let m = component(fg, sw, sh, seeds);
  m = erode(dilate(m, sw, sh, r), sw, sh, r);
  return {...settle(W, hidePage(W, m, paper), seeds), wood};
}

/**
 * The page hides what is under it. Where the wood reaches round it, it lies on the sheet: the page inside the hull of
 * all the wood (every piece of it: a page over a small piece can leave its wood in separate bits) joins the wood,
 * grown a little across the seam between them. Where it hangs past the wood's edge, it does not count.
 */
export function hidePage(W: Work, m: Uint8Array, paper: Uint8Array): Uint8Array {
  const {sw, sh, N} = W;
  if (!paper.some(v => v)) return m;
  const out = m.slice(), ends: Pt[] = [];
  for (let y = 0; y < sh; y++) {
    let a = -1, b = -1;
    for (let x = 0; x < sw; x++) if (m[y * sw + x]) { if (a < 0) a = x; b = x; }
    if (a >= 0) ends.push({x: a + 0.5, y: y + 0.5}, {x: b + 0.5, y: y + 0.5});
  }
  if (ends.length >= 3) {
    const inHull = new Uint8Array(N), page = new Uint8Array(N);
    fillPolygon(inHull, sw, sh, hull(ends));
    for (let i = 0; i < N; i++) if (paper[i] && inHull[i]) page[i] = 1;
    const seam = dilate(page, sw, sh, 2);
    for (let i = 0; i < N; i++) if (seam[i] && inHull[i]) out[i] = 1;
  }
  return out;
}

/** A mask made a region: holes filled, specks opened away, and only the piece holding the first seed it covers. */
export function settle(W: Work, mask: Uint8Array, seeds: number[]): Region {
  const {sw, sh, N} = W;
  let m = fillHoles(mask, sw, sh);
  m = dilate(erode(m, sw, sh, 1), sw, sh, 1);
  const inside = seeds.find(i => m[i]);
  m = component(m, sw, sh, inside === undefined ? [] : [inside]);
  let area = 0, edge = 0;
  for (let i = 0; i < N; i++) if (m[i]) { area++; const x = i % sw, y = (i - x) / sw; if (x === 0 || y === 0 || x === sw - 1 || y === sh - 1) edge++; }
  return {m, area, edge};
}

/** Big enough, and not spilled along the photo's edge into the background. */
export const sound = <R extends Region>(W: Work, g: R | null): g is R => !!g && g.area >= W.N * 0.02 && g.edge <= 2 * (W.sw + W.sh) * 0.35;

/**
 * No marker: the middle of the photo is taken as wood. If the printed page is there, the wood is the ring round it,
 * as with a marker, and the page is paper. The page is the lightest few pixels in the middle, whatever the light's
 * colour, joined into a patch that is not too big, holds ink (the marker's black), and has less colour than what
 * lies round it.
 */
function middleSeeds(W: Work, bg: Model[]): {seeds: number[]; pc: number[] | null; paper: Uint8Array | null} {
  const {lab, sw, sh, N} = W;
  const box = (k: number, keep: (i: number) => boolean, step = 1) => {
    const px: number[] = [];
    for (let y = Math.floor(sh * (0.5 - k)); y < sh * (0.5 + k); y += step) for (let x = Math.floor(sw * (0.5 - k)); x < sw * (0.5 + k); x += step) if (keep(y * sw + x)) px.push(y * sw + x);
    return px;
  };
  const px = box(0.3, i => lab[i * 3] > 22, 2).sort((a, b) => lab[b * 3] - lab[a * 3]), top = px.slice(0, Math.max(30, Math.round(px.length * 0.015)));
  if (top.length >= 30 && px.length > top.length * 4) {
    const pc = median(lab, top), mid = median(lab, px);
    if (pc[0] >= mid[0] + 8) {
      const like = new Uint8Array(N);
      for (let i = 0; i < N; i++) if (paperLike(lab, i, pc)) like[i] = 1;
      // The lightest pixels may be only the white inside the marker: reach across its black ring (a fifth of that
      // white's width) to any white border round it.
      const inner = component(like, sw, sh, top);
      let n0 = 0;
      for (let i = 0; i < N; i++) n0 += inner[i];
      const near = dilate(inner, sw, sh, Math.max(3, Math.round(Math.sqrt(n0) * 0.3)));
      for (let i = 0; i < N; i++) if (near[i] && lab[i * 3] < 35) like[i] = 1;
      const paper = fillHoles(erode(dilate(component(like, sw, sh, top), sw, sh, 2), sw, sh, 2), sw, sh);
      let area = 0, ink = 0;
      for (let i = 0; i < N; i++) if (paper[i]) { area++; if (lab[i * 3] < 35) ink++; }
      const round = ringAround(W, paper, 0.012, 0.04), rc = round.length ? median(lab, round) : pc;
      const chroma = (c: number[]) => Math.hypot(c[1], c[2]) * Math.min(3, (pc[0] + 16) / Math.max(4, c[0] + 16));
      if (area > N * 0.002 && area < N * 0.25 && ink >= area * 0.06 && chroma(pc) <= 0.8 * chroma(rc) + 3) return {seeds: woodRound(W, paper, pc, bg), pc, paper};
    }
  }
  // No page: the middle, less anything paper-white or ink-black.
  const woodish = (i: number) => lab[i * 3] > 22 && !(lab[i * 3] > 82 && Math.hypot(lab[i * 3 + 1], lab[i * 3 + 2]) < 9);
  let seeds: number[] = [];
  for (const k of [0.08, 0.2, 0.3]) { seeds = box(k, woodish); if (seeds.length > 400) break; }
  return {seeds, pc: null, paper: null};
}

/**
 * Too much like the page: almost all paper or ink, with hardly any wood showing (and, with a marker, no bigger than a
 * page could reach). A small piece with a cut-down page on it still shows its wood, so it passes.
 */
function isPage(W: Work, g: Region, pc: number[] | null, toPlane: H | null, s: number): boolean {
  if (!pc) return false;
  if (toPlane && !trace(g.m, W.sw, W.sh).every(p => onPage(project(toPlane, p), s, 0.5))) return false;
  let wood = 0;
  for (let i = 0; i < W.N; i++) if (g.m[i] && W.lab[i * 3] >= 35 && !paperLike(W.lab, i, pc)) wood++;
  return wood < g.area * 0.15;
}

/** What both finders start from: the photo at working size, the page, the wood to learn from, the background. */
export interface Prep {
  W: Work;
  /** The printed page and the marker on it (none found: all clear). */
  paper: Uint8Array;
  /** Wood to learn from: the ring round the page, or the middle of the photo. */
  seeds: number[];
  /** The paper's colour, when there is a page. */
  pc: number[] | null;
  /** Work-image pixels → marker-plane inches, with a marker. */
  toPlane: H | null;
  markerIn: number;
  /** The background's colours, from the photo's border band. */
  bg: Model[];
  /** What must lie on the sheet (the marker, or the page found without one) and the share of it that must. */
  held: Uint8Array;
  wanted: number;
}

/** The page, the wood to learn from and the background, from the marker if there is one, else the middle. */
export function prepare(rgba: ArrayLike<number>, w: number, h: number, marker: Quad | null, markerIn = 6): Prep {
  const {lab, w: sw, h: sh, f} = labOf(rgba, w, h), N = sw * sh, W: Work = {lab, sw, sh, f, N, minDim: Math.min(sw, sh)};
  const small = (p: Pt): Pt => ({x: p.x / f, y: p.y / f});
  const paper = new Uint8Array(N), bg = clusters(lab, borderBand(W));
  let seeds: number[], pc: number[] | null = null, toPlane: H | null = null;
  if (marker) {
    const q = marker.map(small) as Quad;
    paper.set(paperMask(lab, sw, sh, q, markerIn));
    pc = paperColour(lab, sw, sh, q, markerIn);
    toPlane = homography(q, square(markerIn));
    seeds = woodRound(W, paper, pc, bg);
  } else {
    const mid = middleSeeds(W, bg);
    ({seeds, pc} = mid);
    if (mid.paper) paper.set(mid.paper);
  }
  // The marker lies on the sheet (and most of a page found without it).
  const held = marker ? new Uint8Array(N) : paper;
  if (marker) fillPolygon(held, sw, sh, marker.map(small));
  return {W, paper, seeds, pc, toPlane, markerIn, bg, held, wanted: marker ? 0.8 : 0.5};
}

/** Enough of the marker (or the page found without one) inside the mask; true when there is nothing to hold. */
export function holds(P: Prep, m: Uint8Array): boolean {
  let held = 0, all = 0;
  for (let i = 0; i < P.W.N; i++) if (P.held[i]) { all++; if (m[i]) held++; }
  return !all || held >= all * P.wanted;
}

/** The share of the border band (less the page) that looks like this wood: near 0 when the two differ. */
export function lookalike(P: Prep, wood: Model): number {
  let like = 0, all = 0;
  for (const i of borderBand(P.W)) if (!P.paper[i]) { all++; if (awayLit(P.W.lab, i, wood) < 3) like++; }
  return all ? like / all : 0;
}

/**
 * A region made an outline: traced at working size and simplified to at most MAX_NODES nodes; then a broken-up
 * rectangular panel recovered from its edges, a convex curve's nodes spread evenly round it, or else the outline
 * sharpened at full size (long edges pulled onto the strongest brightness step, corners where they meet, bends in a
 * straight edge dropped). Null if it is too small.
 */
export function finish(P: Prep, region: Region, rgba: ArrayLike<number>, w: number, h: number): SheetFound | null {
  const {W, paper} = P, {sw, sh, f, N} = W;
  const traced = trace(region.m, sw, sh);
  if (traced.length < 8) return null;
  const big = traced.map(p => ({x: p.x * f, y: p.y * f}));
  const hl = hull(big), fill = Math.min(1, (region.area * f * f) / Math.max(1, polyArea(hl)));
  const perim = big.reduce((s, p, i) => s + Math.hypot(big[(i + 1) % big.length].x - p.x, big[(i + 1) % big.length].y - p.y), 0);
  const out = simplifyClosed(big, Math.max(f, perim * 0.0025));
  if (out.length < 3) return null;
  const gray = (x: number, y: number) => {
    const xi = Math.max(0, Math.min(w - 1, Math.round(x - 0.5))), yi = Math.max(0, Math.min(h - 1, Math.round(y - 0.5))), k = (yi * w + xi) * 4;
    return (rgba[k] * 77 + rgba[k + 1] * 150 + rgba[k + 2] * 29) >> 8;
  };
  const reach = Math.max(4, f * 3);
  const panel = fill < 0.8 ? panelCorners(gray, hl, Math.max(reach, Math.round(Math.min(w, h) * 0.025))) : null;
  const convex = fill >= 0.97 && out.length === MAX_NODES ? sampleConvexEdge(hl, out) : out;
  // Sharpened, then a slight bend in a straight edge (a faint one, say) dropped and what is left sharpened again.
  const sharpened = (pts: Pt[]) => { const a = sharpen(gray, pts, reach), b = straighten(a, reach); return b.length < a.length ? sharpen(gray, b, reach) : a; };
  let refined = panel ?? convex;
  if (!panel && convex === out) {
    // From a finer outline first: a long edge that bends a little keeps the nodes sharpen needs to fit it, and the
    // bends go after. If that still leaves more than MAX_NODES (a curve, a jagged edge), sharpen the coarse one.
    const fine = sharpened(simplifyClosed(big, Math.max(f, perim * 0.0025), FINE_NODES));
    refined = fine.length <= MAX_NODES ? fine : sharpened(out);
  }
  const outline = refined.length <= MAX_NODES ? refined : out;
  // The page past the sheet's edge: some of the edge is under it.
  let pageIn = 0, pageOut = 0;
  for (let i = 0; i < N; i++) if (paper[i]) { if (region.m[i]) pageIn++; else pageOut++; }
  return {outline, fill, pageOverEdge: pageOut > (pageIn + pageOut) * 0.03 || undefined};
}

/**
 * Find the sheet by its colour. `marker` (the printed marker's corners, printed top left first, in the photo's
 * pixels) says where the page is; without it the middle of the photo is taken as wood. If what comes back is only the
 * printed page, the wood round it is tried instead; if that fails too, null.
 */
export function findSheet(rgba: ArrayLike<number>, w: number, h: number, marker: Quad | null, markerIn = 6): SheetFound | null {
  return findByColour(prepare(rgba, w, h, marker, markerIn), rgba, w, h);
}

/** The colour find from a prepared photo. */
export function findByColour(P: Prep, rgba: ArrayLike<number>, w: number, h: number): SheetFound | null {
  const {W, paper, pc, toPlane, markerIn} = P, {lab} = W;
  let got = grow(W, P.seeds, paper);
  if (got && isPage(W, got, pc, toPlane, markerIn)) {
    // The page was taken for the sheet: grow again from just round it, with the page as paper.
    const page = got.m, pcPage = pc ?? median(lab, [...page.keys()].filter(i => page[i])), both = paper.map((v, i) => v | page[i]);
    const again = grow(W, woodRound(W, page, pcPage, P.bg), both);
    got = sound(W, again) && again.area > got.area * 1.3 && !isPage(W, again, pc, toPlane, markerIn) ? again : null;
  }
  // The marker lies on the sheet (and most of a page found without it): if it is not inside, this is not the sheet.
  if (!sound(W, got) || !holds(P, got.m)) return null;
  const found = finish(P, got, rgba, w, h);
  return found && {...found, lookalike: lookalike(P, got.wood), by: 'colour'};
}
