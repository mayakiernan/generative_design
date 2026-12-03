/**
 * Defect candidates on a reclaimed sheet, by colour. The photo is first redrawn as a top-down map of the sheet (every
 * map pixel is a fixed fraction of an inch, through the measurement's frame), so sizes and positions read straight in
 * inches. On the map, the printed page and marker are masked, the wood's typical colour is learned robustly (median and
 * spread), and every blob that differs a lot from it, or is much darker, becomes a candidate. Grain and seams fire
 * too; the vision model sorts them out. Nothing under the page can be seen, so its area is reported.
 */
import {hull} from './marker';
import {project, type H, type Pt, type Quad} from './photoScale';
import {dilate, erode, fillPolygon, labOf, paperMask, type Model} from './sheetEdge';

export const MAP_EDGE = 1600;

export interface SheetMap {rgba: Uint8ClampedArray; w: number; h: number; ppi: number}

/** The sheet seen from straight above: `frame` maps sheet inches (y down) to photo pixels; outside the outline is grey. */
export function rectify(rgba: ArrayLike<number>, w: number, h: number, frame: H, sheetW: number, sheetH: number, poly: Pt[]): SheetMap {
  const ppi = Math.min(40, MAP_EDGE / Math.max(sheetW, sheetH)), mw = Math.max(1, Math.round(sheetW * ppi)), mh = Math.max(1, Math.round(sheetH * ppi));
  const out = new Uint8ClampedArray(mw * mh * 4), inside = new Uint8Array(mw * mh);
  fillPolygon(inside, mw, mh, poly.map(p => ({x: p.x * ppi, y: p.y * ppi})));
  for (let v = 0; v < mh; v++) for (let u = 0; u < mw; u++) {
    const o = (v * mw + u) * 4;
    out[o + 3] = 255;
    if (!inside[v * mw + u]) { out[o] = out[o + 1] = out[o + 2] = 128; continue; }
    const p = project(frame, {x: (u + 0.5) / ppi, y: (v + 0.5) / ppi});
    const x = Math.min(w - 1.001, Math.max(0, p.x - 0.5)), y = Math.min(h - 1.001, Math.max(0, p.y - 0.5));
    const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0, i = (y0 * w + x0) * 4, j = i + w * 4;
    for (let c = 0; c < 3; c++) out[o + c] = (rgba[i + c] * (1 - fx) + rgba[i + 4 + c] * fx) * (1 - fy) + (rgba[j + c] * (1 - fx) + rgba[j + 4 + c] * fx) * fy;
  }
  return {rgba: out, w: mw, h: mh, ppi};
}

export interface SpotFound {
  /** Reading order on the map, from 1. */
  id: number;
  /** Its outline on the sheet, inches from the top-left corner, y down. */
  poly: Pt[];
  box: {x: number; y: number; w: number; h: number};
  /** Much darker than the wood: a hole, a crack, a nail, rot. */
  dark: boolean;
}

/** A robust colour model: median and spread (from the median absolute deviation), sampled. */
function robust(lab: Float32Array, idx: number[]): Model {
  const step = Math.max(1, Math.floor(idx.length / 60000)), take = idx.filter((_, k) => k % step === 0);
  const mu = [0, 0, 0] as [number, number, number], sd = [0, 0, 0] as [number, number, number], floor = [5, 2.5, 2.5];
  for (let c = 0; c < 3; c++) {
    const v = take.map(i => lab[i * 3 + c]).sort((a, b) => a - b), m = v[v.length >> 1];
    const dev = v.map(x => Math.abs(x - m)).sort((a, b) => a - b)[v.length >> 1];
    mu[c] = m; sd[c] = Math.max(floor[c], dev * 1.4826 * 1.5);
  }
  return {mu, sd};
}

/**
 * Candidate spots on the map: at most `max`, the biggest and most different first. `poly` is the sheet's outline in
 * inches (y down), `marker` the marker's corners on the map in inches, printed top left first.
 */
export function defectSpots(map: SheetMap, poly: Pt[], marker: Quad | null, markerIn: number, max = 30): {spots: SpotFound[]; hiddenSqIn: number} {
  const {w, h, ppi} = map, N = w * h, px = (inches: number) => Math.max(1, Math.round(inches * ppi));
  const {lab} = labOf(map.rgba, w, h, Infinity);
  const inside = new Uint8Array(N);
  fillPolygon(inside, w, h, poly.map(p => ({x: p.x * ppi, y: p.y * ppi})));
  // Edges darken and catch shadows: look only a little way in from them.
  const core = erode(inside, w, h, px(0.3));
  const paper = marker ? dilate(paperMask(lab, w, h, marker.map(p => ({x: p.x * ppi, y: p.y * ppi})) as Quad, markerIn), w, h, px(0.15)) : new Uint8Array(N);
  let hidden = 0;
  const pool: number[] = [];
  for (let i = 0; i < N; i++) { if (inside[i] && paper[i]) hidden++; if (core[i] && !paper[i]) pool.push(i); }
  if (pool.length < 200) return {spots: [], hiddenSqIn: hidden / ppi ** 2};
  const wood = robust(lab, pool), odd = new Uint8Array(N);
  for (const i of pool) {
    const d = Math.hypot((lab[i * 3] - wood.mu[0]) / wood.sd[0], (lab[i * 3 + 1] - wood.mu[1]) / wood.sd[1], (lab[i * 3 + 2] - wood.mu[2]) / wood.sd[2]);
    if (d > 4.5 || lab[i * 3] < wood.mu[0] - 22) odd[i] = 1;
  }
  // Thin streaks (grain lines) go; blobs stay.
  const clean = dilate(erode(odd, w, h, 1), w, h, 1);
  const seen = new Uint8Array(N), q = new Int32Array(N), found: (SpotFound & {score: number})[] = [];
  const minArea = Math.max(10, (0.12 * ppi) ** 2);
  for (let s = 0; s < N; s++) {
    if (!clean[s] || seen[s]) continue;
    let n = 0, head = 0, sumL = 0, x0 = w, x1 = 0, y0 = h, y1 = 0;
    q[n++] = s; seen[s] = 1;
    while (head < n) {
      const p = q[head++], x = p % w, y = (p - x) / w;
      sumL += lab[p * 3];
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      for (const nb of [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, y > 0 ? p - w : -1, y < h - 1 ? p + w : -1]) if (nb >= 0 && clean[nb] && !seen[nb]) { seen[nb] = 1; q[n++] = nb; }
    }
    if (n < minArea || n > pool.length * 0.4) continue;
    const rows = y1 - y0 + 1, left = new Int32Array(rows).fill(w), right = new Int32Array(rows).fill(-1);
    for (let k = 0; k < n; k++) { const p = q[k], x = p % w, y = (p - x) / w - y0; if (x < left[y]) left[y] = x; if (x > right[y]) right[y] = x; }
    const pts: Pt[] = [];
    for (let y = 0; y < rows; y++) if (right[y] >= 0) pts.push({x: left[y], y: y + y0}, {x: right[y] + 1, y: y + y0}, {x: left[y], y: y + y0 + 1}, {x: right[y] + 1, y: y + y0 + 1});
    const shape = hull(pts).map(p => ({x: p.x / ppi, y: p.y / ppi}));
    const dL = wood.mu[0] - sumL / n;
    found.push({id: 0, poly: shape, box: {x: x0 / ppi, y: y0 / ppi, w: (x1 - x0 + 1) / ppi, h: (y1 - y0 + 1) / ppi}, dark: dL > 15, score: n * (1 + Math.abs(dL) / 10)});
  }
  const kept = found.sort((a, b) => b.score - a.score).slice(0, max).sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x);
  return {spots: kept.map(({score: _, ...s}, k) => ({...s, id: k + 1})), hiddenSqIn: hidden / ppi ** 2};
}
