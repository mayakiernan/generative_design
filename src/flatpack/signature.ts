/**
 * A coarse silhouette of a design from the front and the side, for telling when two candidates have converged on
 * the same stool. Each convex piece of each plate, given its thickness, projects to a convex outline; the outlines
 * are filled on a small grid scaled to the design's own size, so a scaled copy still matches.
 */
import type {V2, V3} from '../slots/math.js';
import type {DesignStats} from './critic.js';
import {material} from './part.js';
import {area} from './region.js';
import type {Design} from './sdk.js';
import type {PartView} from './view.js';

/** Parts (not counting wedges) and the area of ornament cut out of them, for the collapse guard. */
export function designStats(d: Design): DesignStats {
  let orn = 0;
  for (const p of d.parts) if (p.ornament.length) orn += Math.max(0, area(material(p, 'proxy')) - area(material(p, 'exact')));
  return {parts: d.parts.filter(p => p.role !== 'wedge').length, ornamentArea: orn};
}

export const SIG_N = 32;

function hull(pts: V2[]): V2[] {
  const p = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const cross = (o: V2, a: V2, b: V2) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo: V2[] = [], hi: V2[] = [];
  for (const q of p) { while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
  for (const q of [...p].reverse()) { while (hi.length >= 2 && cross(hi[hi.length - 2], hi[hi.length - 1], q) <= 0) hi.pop(); hi.push(q); }
  return [...lo.slice(0, -1), ...hi.slice(0, -1)];
}

const inside = (poly: V2[], x: number, y: number) => {
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    if ((b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]) < -1e-9) return false;
  }
  return poly.length >= 3;
};

/** Front (x, z) and side (y, z) silhouettes as a string of 0s and 1s, 2 × SIG_N × SIG_N long. */
export function signature(parts: PartView[]): string {
  const views: [number, number][] = [[0, 2], [1, 2]], polys: V2[][][] = [[], []];
  for (const p of parts) {
    const {o, u, v, n} = p.frame, h = p.t / 2;
    for (const piece of p.pieces) {
      const pts3: V3[] = [];
      for (const [x, y] of piece) for (const s of [-h, h]) pts3.push([0, 1, 2].map(k => o[k] + u[k] * x + v[k] * y + n[k] * s) as V3);
      views.forEach(([a, b], i) => polys[i].push(hull(pts3.map(q => [q[a], q[b]] as V2))));
    }
  }
  const all = polys.flat(2);
  if (!all.length) return '0'.repeat(2 * SIG_N * SIG_N);
  const out: string[] = [];
  views.forEach((_, i) => {
    const pts = polys[i].flat(), x0 = Math.min(...pts.map(q => q[0])), x1 = Math.max(...pts.map(q => q[0]));
    const y0 = Math.min(...pts.map(q => q[1])), y1 = Math.max(...pts.map(q => q[1])), s = Math.max(x1 - x0, y1 - y0) || 1;
    const cx = (x0 + x1) / 2;
    for (let j = 0; j < SIG_N; j++) for (let k = 0; k < SIG_N; k++) {
      const x = cx - s / 2 + ((k + 0.5) / SIG_N) * s, y = y0 + ((j + 0.5) / SIG_N) * s;
      out.push(polys[i].some(poly => inside(poly, x, y)) ? '1' : '0');
    }
  });
  return out.join('');
}

/** Intersection over union of two signatures, 0–1. */
export function silhouetteIoU(a: string, b: string): number {
  let and = 0, or = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) { const x = a[i] === '1', y = b[i] === '1'; if (x && y) and++; if (x || y) or++; }
  return or ? and / or : 0;
}
