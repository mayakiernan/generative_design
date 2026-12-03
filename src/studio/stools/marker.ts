/**
 * The scale marker: a printed square, 7 × 7 cells, with a black outer ring, a white ring inside it, and a 3 × 3
 * middle with no symmetry (so it also says which way up it lies). It is generated here as a print page, and found
 * here in photos: threshold against the local mean, take each dark blob, keep the ones whose outline is a quad, pull
 * the quad's corners onto the sharpest edge to a fraction of a pixel, and read the cells to make sure it is ours.
 */
import {MARKER_IN, convex, homography, project, type Pt, type Quad} from './photoScale';

export const CELLS = 7;
/** The middle 3 × 3, row by row from the printed top left; 1 is black. */
export const CENTER = [1, 1, 0, 0, 1, 0, 0, 0, 1];

/** True when cell (i across, j down) is black. */
export function cellBlack(i: number, j: number): boolean {
  if (i === 0 || j === 0 || i === CELLS - 1 || j === CELLS - 1) return true;
  if (i === 1 || j === 1 || i === CELLS - 2 || j === CELLS - 2) return false;
  return CENTER[(j - 2) * 3 + (i - 2)] === 1;
}

// ---- the print page -----------------------------------------------------------------------------------------------

function markerSvg(sideIn: number) {
  const rects: string[] = [];
  for (let j = 0; j < CELLS; j++) for (let i = 0; i < CELLS; i++) if (cellBlack(i, j)) rects.push(`M${i} ${j}h1v1h-1z`);
  return `<svg class="marker" width="${sideIn}in" height="${sideIn}in" viewBox="0 0 ${CELLS} ${CELLS}" xmlns="http://www.w3.org/2000/svg"><path d="${rects.join('')}" fill="#000" shape-rendering="crispEdges"/></svg>`;
}

/** A ruler of `n` units, `unit` inches each, ticked every 1/`sub` unit. */
function rulerSvg(n: number, unit: number, sub: number, label: (k: number) => string) {
  const w = n * unit, ticks: string[] = [], text: string[] = [];
  for (let k = 0; k <= n * sub; k++) {
    const x = (k / sub) * unit, major = k % sub === 0, half = sub % 2 === 0 && k % (sub / 2) === 0;
    ticks.push(`<line x1="${x}" y1="0" x2="${x}" y2="${major ? 0.28 : half ? 0.2 : 0.12}"/>`);
    if (major) text.push(`<text x="${x}" y="0.44">${label(k / sub)}</text>`);
  }
  return `<svg class="ruler" width="${w + 0.2}in" height="0.5in" viewBox="-0.1 0 ${w + 0.2} 0.5" xmlns="http://www.w3.org/2000/svg"><g stroke="#000" stroke-width="0.012"><line x1="0" y1="0" x2="${w}" y2="0"/>${ticks.join('')}</g><g font-size="0.13" font-family="Helvetica,Arial,sans-serif" text-anchor="middle">${text.join('')}</g></svg>`;
}

/** The print page: the marker, two rulers to check the print's scale, and how to use it. */
export function markerPage(sideIn = MARKER_IN): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Scale marker, ${sideIn} in</title>
<style>
@page{margin:.4in}
body{margin:0;font:13px/1.45 Helvetica,Arial,sans-serif;color:#111;background:#fff}
.bar{display:flex;gap:12px;align-items:center;flex-wrap:wrap;padding:12px 16px;background:#f3f1ea;border-bottom:1px solid #ccc}
.bar button{font:700 13px Helvetica,Arial,sans-serif;padding:8px 16px;border:1.5px solid #111;background:#ffe94d;cursor:pointer}
.page{width:${sideIn}in;margin:0 auto;padding:.45in 0 0}
.marker{display:block;outline:.012in dashed #888;outline-offset:.25in}
.ruler{display:block;margin:.22in 0 0 -.1in}
.marker+.ruler{margin-top:.42in}
h1{font-size:14px;margin:.2in 0 .06in}
p,ol{margin:0 0 .06in}
ol{padding-left:1.2em}
@media print{.bar{display:none}.page{padding-top:.1in}}
@media screen and (max-width:640px){.page{width:auto;padding:16px}.marker{width:100%;height:auto}}
</style></head><body>
<div class="bar"><button type="button" onclick="print()">Print</button><span>Print at <b>100%</b> (“Actual size”), not “Fit to page”. Letter or A4.</span></div>
<div class="page">
${markerSvg(sideIn)}
${rulerSvg(sideIn, 1, 8, k => `${k} in`)}
${rulerSvg(15, 1 / 2.54, 10, k => (k === 15 ? '15 cm' : `${k}`))}
<h1>Scale marker · ${sideIn} in square</h1>
<ol>
<li>Check the print: the black square and the top ruler should both measure ${sideIn} in. If your print measures differently, enter what it measures on the Stools page.</li>
<li>Lay it flat on the sheet, anywhere it is fully in view. Keep it on the sheet's surface, not propped up.</li>
<li>On a small piece, cut along the dashed line so the page hides less of the wood. Keep the white border round the black.</li>
<li>Photograph the whole sheet from above, as square-on as you can.</li>
</ol>
</div></body></html>`;
}

// ---- finding it in a photo ----------------------------------------------------------------------------------------

export interface Gray {w: number; h: number; d: Uint8Array}

export function grayOf(rgba: ArrayLike<number>, w: number, h: number): Gray {
  const d = new Uint8Array(w * h);
  for (let i = 0, j = 0; i < d.length; i++, j += 4) d[i] = (rgba[j] * 77 + rgba[j + 1] * 150 + rgba[j + 2] * 29) >> 8;
  return {w, h, d};
}

/** Brightness at a point; a pixel covers [x, x+1], so its value sits at its middle. */
function sample(g: Gray, X: number, Y: number): number {
  const x = Math.min(g.w - 1.001, Math.max(0, X - 0.5)), y = Math.min(g.h - 1.001, Math.max(0, Y - 0.5));
  const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0, i = y0 * g.w + x0, d = g.d;
  return (d[i] * (1 - fx) + d[i + 1] * fx) * (1 - fy) + (d[i + g.w] * (1 - fx) + d[i + g.w + 1] * fx) * fy;
}

/** Dark against the mean of a (2r+1)² window (Bradley's threshold). */
function darkMask(g: Gray, r: number, t = 0.15): Uint8Array {
  const {w, h, d} = g, W = w + 1, I = new Float64Array(W * (h + 1)), out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) { let row = 0; for (let x = 0; x < w; x++) { row += d[y * w + x]; I[(y + 1) * W + x + 1] = I[y * W + x + 1] + row; } }
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1), n = (x1 - x0) * (y1 - y0);
      const s = I[y1 * W + x1] - I[y0 * W + x1] - I[y1 * W + x0] + I[y0 * W + x0];
      if (d[y * w + x] * n < s * (1 - t)) out[y * w + x] = 1;
    }
  }
  return out;
}

export function hull(pts: Pt[]): Pt[] {
  const p = [...pts].sort((a, b) => a.x - b.x || a.y - b.y);
  const cross = (o: Pt, a: Pt, b: Pt) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lo: Pt[] = [], hi: Pt[] = [];
  for (const q of p) { while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
  for (let i = p.length - 1; i >= 0; i--) { const q = p[i]; while (hi.length >= 2 && cross(hi[hi.length - 2], hi[hi.length - 1], q) <= 0) hi.pop(); hi.push(q); }
  return lo.slice(0, -1).concat(hi.slice(0, -1));
}

export const polyArea = (q: Pt[]) => Math.abs(q.reduce((s, p, i) => { const n = q[(i + 1) % q.length]; return s + p.x * n.y - n.x * p.y; }, 0)) / 2;

/** The quad inside a convex outline: its longest diagonal, and the farthest point either side of it. */
export function quadOf(h: Pt[]): Quad | null {
  if (h.length < 4) return null;
  let a = 0, b = 1, best = -1;
  for (let i = 0; i < h.length; i++) for (let j = i + 1; j < h.length; j++) { const d = (h[i].x - h[j].x) ** 2 + (h[i].y - h[j].y) ** 2; if (d > best) { best = d; a = i; b = j; } }
  const A = h[a], B = h[b], side = (p: Pt) => (B.x - A.x) * (p.y - A.y) - (B.y - A.y) * (p.x - A.x);
  let c = -1, d = -1, cv = 0, dv = 0;
  h.forEach((p, i) => { const s = side(p); if (s > cv) { cv = s; c = i; } if (s < dv) { dv = s; d = i; } });
  if (c < 0 || d < 0) return null;
  return [A, h[c], B, h[d]];
}

/** Pull each edge onto where the brightness crosses halfway, fit a line to it, and meet the lines at the corners. */
function refine(g: Gray, q: Quad): Quad {
  const cx = (q[0].x + q[1].x + q[2].x + q[3].x) / 4, cy = (q[0].y + q[1].y + q[2].y + q[3].y) / 4;
  const lines: {p: Pt; u: Pt}[] = [];
  for (let i = 0; i < 4; i++) {
    const a = q[i], b = q[(i + 1) % 4], L = Math.hypot(b.x - a.x, b.y - a.y), ux = (b.x - a.x) / L, uy = (b.y - a.y) / L;
    let nx = uy, ny = -ux;
    if (((a.x + b.x) / 2 - cx) * nx + ((a.y + b.y) / 2 - cy) * ny < 0) { nx = -nx; ny = -ny; }
    const reach = Math.max(1.5, Math.min(5, (L / CELLS) * 0.6)), pts: Pt[] = [];
    for (let k = 0; k <= 24; k++) {
      const t = 0.15 + (0.7 * k) / 24, px = a.x + (b.x - a.x) * t, py = a.y + (b.y - a.y) * t;
      const vin = sample(g, px - nx * reach, py - ny * reach), vout = sample(g, px + nx * reach, py + ny * reach);
      if (vout - vin < 25) continue;
      const mid = (vin + vout) / 2;
      let prev = vin, found: number | null = null;
      for (let s = -reach + 0.25; s <= reach + 1e-9; s += 0.25) {
        const v = sample(g, px + nx * s, py + ny * s);
        if (prev < mid && v >= mid) { found = s - 0.25 + (0.25 * (mid - prev)) / (v - prev); break; }
        prev = v;
      }
      if (found !== null) pts.push({x: px + nx * found, y: py + ny * found});
    }
    if (pts.length < 6) return q;
    const mx = pts.reduce((s, p) => s + p.x, 0) / pts.length, my = pts.reduce((s, p) => s + p.y, 0) / pts.length;
    let sxx = 0, sxy = 0, syy = 0;
    for (const p of pts) { sxx += (p.x - mx) ** 2; sxy += (p.x - mx) * (p.y - my); syy += (p.y - my) ** 2; }
    const th = 0.5 * Math.atan2(2 * sxy, sxx - syy);
    lines.push({p: {x: mx, y: my}, u: {x: Math.cos(th), y: Math.sin(th)}});
  }
  const out: Pt[] = [];
  for (let i = 0; i < 4; i++) {
    const l1 = lines[(i + 3) % 4], l2 = lines[i], den = l1.u.x * l2.u.y - l1.u.y * l2.u.x;
    if (Math.abs(den) < 1e-6) return q;
    const t = ((l2.p.x - l1.p.x) * l2.u.y - (l2.p.y - l1.p.y) * l2.u.x) / den;
    const c = {x: l1.p.x + l1.u.x * t, y: l1.p.y + l1.u.y * t};
    if (Math.hypot(c.x - q[i].x, c.y - q[i].y) > 4) return q;
    out.push(c);
  }
  return out as Quad;
}

/** Read the cells through a quad (corners in the order given, first at the printed top left); null unless it is ours. */
function decode(g: Gray, q: Quad): {score: number} | null {
  let h;
  try { h = homography([{x: 0, y: 0}, {x: CELLS, y: 0}, {x: CELLS, y: CELLS}, {x: 0, y: CELLS}], q); } catch { return null; }
  const v: number[] = [];
  for (let j = 0; j < CELLS; j++) for (let i = 0; i < CELLS; i++) {
    let s = 0;
    for (const [dx, dy] of [[0, 0], [-0.18, -0.18], [0.18, -0.18], [-0.18, 0.18], [0.18, 0.18]]) { const p = project(h, {x: i + 0.5 + dx, y: j + 0.5 + dy}); s += sample(g, p.x, p.y); }
    v.push(s / 5);
  }
  const black = v.filter((_, k) => cellBlack(k % CELLS, Math.floor(k / CELLS))), white = v.filter((_, k) => !cellBlack(k % CELLS, Math.floor(k / CELLS)));
  const med = (a: number[]) => [...a].sort((x, y) => x - y)[a.length >> 1];
  const lo = med(black), hi = med(white), mid = (lo + hi) / 2;
  if (hi - lo < 35) return null;
  let wrong = 0;
  v.forEach((x, k) => { if ((x < mid) !== cellBlack(k % CELLS, Math.floor(k / CELLS))) wrong++; });
  return wrong === 0 ? {score: hi - lo} : null;
}

/** Each way the quad's corners could map to the printed corners: four turns, and the mirror of each. */
function orderings(q: Quad): Quad[] {
  const out: Quad[] = [], m: Quad = [q[0], q[3], q[2], q[1]];
  for (const base of [q, m]) for (let k = 0; k < 4; k++) out.push([base[k], base[(k + 1) % 4], base[(k + 2) % 4], base[(k + 3) % 4]]);
  return out;
}

/** Candidate quads: every dark blob shaped like a hollow square. */
function candidates(g: Gray, r: number): Quad[] {
  const {w, h} = g, dark = darkMask(g, r), seen = new Uint8Array(w * h), list = new Int32Array(w * h), out: Quad[] = [];
  for (let s = 0; s < w * h; s++) {
    if (!dark[s] || seen[s]) continue;
    let n = 0, head = 0;
    list[n++] = s; seen[s] = 1;
    let minX = w, maxX = 0, minY = h, maxY = 0;
    while (head < n) {
      const p = list[head++], x = p % w, y = (p - x) / w;
      if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y;
      if (x > 0 && dark[p - 1] && !seen[p - 1]) { seen[p - 1] = 1; list[n++] = p - 1; }
      if (x < w - 1 && dark[p + 1] && !seen[p + 1]) { seen[p + 1] = 1; list[n++] = p + 1; }
      if (y > 0 && dark[p - w] && !seen[p - w]) { seen[p - w] = 1; list[n++] = p - w; }
      if (y < h - 1 && dark[p + w] && !seen[p + w]) { seen[p + w] = 1; list[n++] = p + w; }
    }
    const bw = maxX - minX + 1, bh = maxY - minY + 1, fill = n / (bw * bh);
    if (n < 120 || bw < 14 || bh < 14 || bw > bh * 8 || bh > bw * 8 || fill < 0.12 || fill > 0.8) continue;
    if (minX === 0 || minY === 0 || maxX === w - 1 || maxY === h - 1 || n > (w * h) / 3) continue;
    // The outline from each row's ends, in pixel-edge coordinates.
    const left = new Int32Array(bh).fill(w), right = new Int32Array(bh).fill(-1);
    for (let k = 0; k < n; k++) { const p = list[k], x = p % w, y = (p - x) / w - minY; if (x < left[y]) left[y] = x; if (x > right[y]) right[y] = x; }
    const pts: Pt[] = [];
    for (let y = 0; y < bh; y++) if (right[y] >= 0) pts.push({x: left[y], y: y + minY}, {x: left[y], y: y + minY + 1}, {x: right[y] + 1, y: y + minY}, {x: right[y] + 1, y: y + minY + 1});
    const hl = hull(pts), q = quadOf(hl);
    if (!q || !convex(q)) continue;
    const qa = polyArea(q), ha = polyArea(hl);
    if (qa < ha * 0.9) continue;
    // A ring is hollow: the blob covers about half its outline (49% when the ring is one cell of seven), never most of it.
    if (n / qa > 0.75 || n / qa < 0.3) continue;
    out.push(q);
  }
  return out;
}

/**
 * Find the marker in a photo: its corners, printed top left first, to a fraction of a pixel; null when it is not
 * there (or too small, blurred, or cut off by the edge). The largest marker wins if more than one is in view.
 */
export function detectMarker(g: Gray): Quad | null {
  const m = Math.min(g.w, g.h);
  let best: {q: Quad; area: number} | null = null;
  for (const r of [Math.round(m / 10), Math.round(m / 30)]) {
    for (const raw of candidates(g, Math.max(4, r))) {
      const q = refine(g, raw);
      for (const o of orderings(q)) {
        if (!decode(g, o)) continue;
        const area = polyArea(o);
        if (!best || area > best.area) best = {q: o, area};
        break;
      }
    }
    if (best) break;
  }
  return best?.q ?? null;
}
