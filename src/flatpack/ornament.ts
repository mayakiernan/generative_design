/**
 * Shapes for outlines and ornament, all in a plate's own drawing coordinates (mm) and returned as Regions, so they
 * combine with union / difference / intersect. Upright plates draw with y as height above the floor.
 *
 * The vocabulary leans on what reads as a style from a cut sheet: stepped and ziggurat silhouettes, sunburst and
 * fan cutouts, chevrons, arches and free splines. Anything else can be built from polygons and booleans.
 */
import type {V2} from '../slots/math.js';
import {difference, mirror, rectRegion, rotate, union, type Region} from './region.js';

const TAU = Math.PI * 2;

export const rect = (x0: number, y0: number, x1: number, y1: number): Region => rectRegion(x0, y0, x1, y1);

/** Rectangle centred on (cx, cy). */
export const box = (w: number, h: number, cx = 0, cy = 0): Region => rectRegion(cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2);

export function circle(r: number, cx = 0, cy = 0, segments = 64): Region {
  return [Array.from({length: segments}, (_, i) => [cx + r * Math.cos((i / segments) * TAU), cy + r * Math.sin((i / segments) * TAU)] as V2)];
}

export function ellipse(rx: number, ry: number, cx = 0, cy = 0, segments = 64): Region {
  return [Array.from({length: segments}, (_, i) => [cx + rx * Math.cos((i / segments) * TAU), cy + ry * Math.sin((i / segments) * TAU)] as V2)];
}

export function roundedBox(w: number, h: number, r: number, cx = 0, cy = 0, segs = 8): Region {
  const rr = Math.max(0, Math.min(r, w / 2 - 1e-3, h / 2 - 1e-3));
  if (rr < 0.5) return box(w, h, cx, cy);
  const pts: V2[] = [];
  const corners: [number, number, number][] = [[w / 2 - rr, -h / 2 + rr, -Math.PI / 2], [w / 2 - rr, h / 2 - rr, 0], [-w / 2 + rr, h / 2 - rr, Math.PI / 2], [-w / 2 + rr, -h / 2 + rr, Math.PI]];
  for (const [x, y, a0] of corners) for (let i = 0; i <= segs; i++) {
    const a = a0 + (i / segs) * (Math.PI / 2);
    pts.push([cx + x + rr * Math.cos(a), cy + y + rr * Math.sin(a)]);
  }
  return [pts];
}

/** Regular polygon. */
export function polygon(sides: number, r: number, cx = 0, cy = 0, phase = Math.PI / 2): Region {
  return [Array.from({length: sides}, (_, i) => [cx + r * Math.cos(phase + (i / sides) * TAU), cy + r * Math.sin(phase + (i / sides) * TAU)] as V2)];
}

/** Any closed polygon from points. */
export const poly = (pts: V2[]): Region => [pts.map(p => [p[0], p[1]] as V2)];

/**
 * Symmetric silhouette from (half-width, height) stations, bottom first, mirrored about x = cx. Concave is fine.
 * e.g. profile([[150, 0], [120, 200], [160, 380]]) is a waisted upright 380 tall.
 */
export function profile(stations: [number, number][], cx = 0): Region {
  const right = stations.map(([w, y]) => [cx + w, y] as V2);
  const left = [...stations].reverse().map(([w, y]) => [cx - w, y] as V2);
  return [[...right, ...left]];
}

/**
 * Stepped (ziggurat) silhouette, symmetric about cx: tiers from the bottom up, each [half-width, tier height].
 * stepped([[150, 120], [120, 80], [90, 60]]) is three set-backs, 260 tall.
 */
export function stepped(tiers: [number, number][], cx = 0, y0 = 0): Region {
  const right: V2[] = [];
  let y = y0;
  for (const [hw, h] of tiers) { right.push([cx + hw, y], [cx + hw, y + h]); y += h; }
  const left = [...right].reverse().map(([x, yy]) => [2 * cx - x, yy] as V2);
  return [[...right, ...left]];
}

/** Ziggurat from a base width to a top width in `steps` equal set-backs over height h. */
export function ziggurat(baseW: number, topW: number, h: number, steps: number, cx = 0, y0 = 0): Region {
  const tiers: [number, number][] = Array.from({length: steps}, (_, i) => [(baseW - ((baseW - topW) * i) / Math.max(1, steps - 1)) / 2, h / steps]);
  return stepped(tiers, cx, y0);
}

/**
 * Sunburst / fan: tapered rays between radii r0 and r1 around (cx, cy), spread over [from, to] radians
 * (default a full circle). Each ray is `fill` of its angular slot (0–1). Returns the rays (cut them out, or keep them).
 */
export function sunburst(o: {cx?: number; cy?: number; r0: number; r1: number; rays: number; from?: number; to?: number; fill?: number; taper?: number}): Region {
  const {cx = 0, cy = 0, r0, r1, rays, from = 0, to = TAU, fill = 0.5, taper = 0.4} = o;
  const span = to - from, full = Math.abs(span - TAU) < 1e-9, slot = span / (full ? rays : Math.max(1, rays));
  const out: Region = [];
  for (let i = 0; i < rays; i++) {
    const a = from + slot * (i + 0.5), half0 = (slot * fill) / 2, half1 = half0 * (1 - taper);
    // Wide at the outer radius, narrower at the inner one.
    const p = (r: number, ang: number): V2 => [cx + r * Math.cos(ang), cy + r * Math.sin(ang)];
    out.push([p(r0, a - half1), p(r1, a - half0), p(r1, a + half0), p(r0, a + half1)]);
  }
  return union(out);
}

/** A fan of rays rising from a point on an edge (an upright's base, a seat's back edge): a half sunburst. */
export const fan = (cx: number, cy: number, r0: number, r1: number, rays: number, fill = 0.5) =>
  sunburst({cx, cy, r0, r1, rays, from: 0, to: Math.PI, fill});

/** Stacked chevrons (V shapes pointing up), each `bar` thick, inside a w × h box centred on (cx, cy). */
export function chevrons(o: {cx?: number; cy?: number; w: number; h: number; count: number; bar: number; gap?: number}): Region {
  const {cx = 0, cy = 0, w, h, count, bar} = o, gap = o.gap ?? bar;
  const pitch = bar + gap, drop = h - (count - 1) * pitch, out: Region = [];
  for (let i = 0; i < count; i++) {
    const y = cy - h / 2 + i * pitch;
    out.push([[cx - w / 2, y], [cx, y + drop], [cx + w / 2, y], [cx + w / 2, y + bar], [cx, y + drop + bar], [cx - w / 2, y + bar]]);
  }
  return union(out);
}

/** Arch opening rising from y = base: half-ellipse of half-width hw and height h, open below (cut it from a bottom edge). */
export function arch(cx: number, hw: number, h: number, base = 0, segs = 32): Region {
  const pts: V2[] = [[cx - hw, base - 50], [cx + hw, base - 50]];
  for (let i = 0; i <= segs; i++) { const a = (i / segs) * Math.PI; pts.push([cx + hw * Math.cos(a), base + h * Math.sin(a)]); }
  return [pts];
}

/** Pointed (gothic / deco) arch: two circular arcs meeting at the apex. */
export function pointedArch(cx: number, hw: number, h: number, base = 0, segs = 24): Region {
  // Each side is an arc of radius R centred on the opposite springing line, R chosen to reach height h.
  const R = (hw * hw * 4 + h * h) / (4 * hw), right: V2[] = [], left: V2[] = [];
  for (let i = 0; i <= segs; i++) {
    const y = (h * i) / segs, xr = cx - hw + Math.sqrt(Math.max(0, R * R - y * y));
    right.push([Math.min(xr, cx + hw), base + y]);
    left.push([2 * cx - Math.min(xr, cx + hw), base + y]);
  }
  return [[[cx - hw, base - 50], [cx + hw, base - 50], ...right, ...left.reverse()]];
}

/** Closed Catmull–Rom spline through the points (a smooth blob or a flowing outline). */
export function spline(points: V2[], samples = 12): Region {
  const n = points.length, out: V2[] = [];
  for (let i = 0; i < n; i++) {
    const p0 = points[(i - 1 + n) % n], p1 = points[i], p2 = points[(i + 1) % n], p3 = points[(i + 2) % n];
    for (let s = 0; s < samples; s++) {
      const t = s / samples, t2 = t * t, t3 = t2 * t;
      const f = (a: number, b: number, c: number, d: number) => 0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
      out.push([f(p0[0], p1[0], p2[0], p3[0]), f(p0[1], p1[1], p2[1], p3[1])]);
    }
  }
  return [out];
}

/** Open spline from a to b through `via`, thickened to a band `w` wide (a curved stretcher or rib). */
export function curveBand(pts: V2[], w: number, samples = 16): Region {
  const n = pts.length, path: V2[] = [];
  for (let i = 0; i < n - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)], p1 = pts[i], p2 = pts[i + 1], p3 = pts[Math.min(n - 1, i + 2)];
    for (let s = 0; s < samples; s++) {
      const t = s / samples, t2 = t * t, t3 = t2 * t;
      const f = (a: number, b: number, c: number, d: number) => 0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
      path.push([f(p0[0], p1[0], p2[0], p3[0]), f(p0[1], p1[1], p2[1], p3[1])]);
    }
  }
  path.push(pts[n - 1]);
  const left: V2[] = [], right: V2[] = [];
  path.forEach((p, i) => {
    const a = path[Math.max(0, i - 1)], b = path[Math.min(path.length - 1, i + 1)], dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1;
    left.push([p[0] - (dy / l) * (w / 2), p[1] + (dx / l) * (w / 2)]);
    right.push([p[0] + (dy / l) * (w / 2), p[1] - (dx / l) * (w / 2)]);
  });
  return [[...left, ...right.reverse()]];
}

/** Copies of a shape turned about (cx, cy): count copies over a full turn. */
export function radial(shape: Region, count: number, cx = 0, cy = 0): Region {
  return union(...Array.from({length: count}, (_, i) => rotate(shape, (i / count) * TAU, cx, cy)));
}

/** A shape and its mirror image across x = at (or y = at). */
export const symmetric = (shape: Region, axis: 'x' | 'y' = 'x', at = 0): Region => union(shape, mirror(shape, axis, at));

/** A row of copies spaced dx, dy apart. */
export const repeat = (shape: Region, count: number, dx: number, dy = 0): Region =>
  union(...Array.from({length: count}, (_, i) => shape.map(l => l.map(([x, y]) => [x + dx * i, y + dy * i] as V2))));

export {difference, mirror, rotate, union};
