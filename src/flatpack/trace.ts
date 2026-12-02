/**
 * From a segmented part of a photo to an outline a plate can use. The vision service returns the part's contours in
 * picture pixels (y down); this flips them to y up, simplifies them (Ramer–Douglas–Peucker), drops specks, puts the
 * largest loop first and moves the outline to start at its own lower-left corner. The result is approximate: a photo
 * has perspective, so a traced outline is a starting shape, shown on its motif card for the user to accept.
 */
import type {V2} from '../slots/math.js';

/** Douglas–Peucker on a closed loop. */
export function simplifyLoop(loop: V2[], eps: number): V2[] {
  if (loop.length <= 4) return loop;
  const dist = (p: V2, a: V2, b: V2) => {
    const dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy);
    return l < 1e-12 ? Math.hypot(p[0] - a[0], p[1] - a[1]) : Math.abs(dy * p[0] - dx * p[1] + b[0] * a[1] - b[1] * a[0]) / l;
  };
  const rdp = (pts: V2[]): V2[] => {
    let worst = 0, at = 0;
    for (let i = 1; i < pts.length - 1; i++) { const d = dist(pts[i], pts[0], pts[pts.length - 1]); if (d > worst) { worst = d; at = i; } }
    if (worst <= eps) return [pts[0], pts[pts.length - 1]];
    return [...rdp(pts.slice(0, at + 1)).slice(0, -1), ...rdp(pts.slice(at))];
  };
  // Split the loop at its farthest pair so each half is an open polyline.
  let far = 0, fd = 0;
  for (let i = 1; i < loop.length; i++) { const d = Math.hypot(loop[i][0] - loop[0][0], loop[i][1] - loop[0][1]); if (d > fd) { fd = d; far = i; } }
  const a = rdp(loop.slice(0, far + 1)), b = rdp([...loop.slice(far), loop[0]]);
  return [...a.slice(0, -1), ...b.slice(0, -1)];
}

const signedArea = (l: V2[]) => l.reduce((s, p, i) => { const q = l[(i + 1) % l.length]; return s + p[0] * q[1] - q[0] * p[1]; }, 0) / 2;

/**
 * Contours (picture pixels, y down) to a traced outline (pixels, y up, origin at the outline's lower left), largest
 * loop first, counter-clockwise. Loops smaller than minShare of the largest are dropped.
 */
export function traceOutline(contours: number[][][], o: {epsShare?: number; minShare?: number} = {}): {outline: V2[][]; dropped: number} {
  const loops = contours.filter(c => c.length >= 3).map(c => c.map(([x, y]) => [x, -y] as V2));
  if (!loops.length) return {outline: [], dropped: 0};
  loops.sort((a, b) => Math.abs(signedArea(b)) - Math.abs(signedArea(a)));
  const big = Math.abs(signedArea(loops[0])), keep = loops.filter(l => Math.abs(signedArea(l)) >= (o.minShare ?? 0.01) * big);
  // The origin and the tolerance come from what is kept, so a dropped speck cannot move the outline.
  const xs = keep.flat().map(p => p[0]), ys = keep.flat().map(p => p[1]);
  const x0 = Math.min(...xs), y0 = Math.min(...ys), eps = (o.epsShare ?? 0.004) * Math.hypot(Math.max(...xs) - x0, Math.max(...ys) - y0);
  const outline = keep.map(l => simplifyLoop(l.map(([x, y]) => [x - x0, y - y0] as V2), eps)).filter(l => l.length >= 3).map(l => (signedArea(l) < 0 ? [...l].reverse() : l));
  return {outline, dropped: loops.length - keep.length};
}
