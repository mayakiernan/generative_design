/**
 * 2D regions for flat-pack parts: outlines with holes, concave ornament, offsets for kerf and router reach, and the
 * overlap tests nesting needs. Every operation runs on manifold-3d's CrossSection (Clipper2) and returns plain
 * arrays, so no WebAssembly object outlives the call that made it.
 *
 * A Region is a list of closed loops in millimetres: outer boundaries counter-clockwise, holes clockwise (the way
 * CrossSection.toPolygons returns them). Input loops may be wound either way; they are read with the even-odd rule.
 *
 * The kernel loads asynchronously once (`await initKernel()`); every operation after that is synchronous, so build
 * code can call them freely.
 */
import type {CrossSection, ManifoldToplevel} from 'manifold-3d';
import type {V2} from '../slots/math.js';

export type Region = V2[][];

let K: ManifoldToplevel | null = null;

/** Load manifold once. In the browser pass `locateFile` returning the wasm URL (Vite: `manifold-3d/manifold.wasm?url`). */
export async function initKernel(opts: {locateFile?: () => string} = {}): Promise<ManifoldToplevel> {
  if (K) return K;
  const {default: Module} = await import('manifold-3d');
  const w = await Module(opts.locateFile ? {locateFile: opts.locateFile} : undefined);
  w.setup();
  K = w;
  return w;
}

/** Use a manifold instance loaded elsewhere. */
export function setKernel(w: ManifoldToplevel) { K = w; }

function kernel(): ManifoldToplevel {
  if (!K) throw new Error('the geometry kernel is not loaded: await initKernel() before building');
  return K;
}

type Own = <C extends {delete(): void}>(c: C) => C;

/** Run fn with a collector; everything it owns is deleted afterwards. */
function scope<T>(fn: (own: Own) => T): T {
  const bin: {delete(): void}[] = [];
  try {
    return fn(c => { bin.push(c); return c; });
  } finally {
    for (const c of bin) c.delete();
  }
}

const isEmptyRegion = (r: Region) => !r.length || r.every(l => l.length < 3);

function cs(own: Own, r: Region): CrossSection {
  const {CrossSection} = kernel();
  if (isEmptyRegion(r)) return own(new CrossSection([], 'EvenOdd'));
  return own(new CrossSection(r.filter(l => l.length >= 3), 'EvenOdd'));
}

const out = (c: CrossSection): Region => c.toPolygons().map(l => l.map(([x, y]) => [x, y] as V2));

/** A single loop (any winding) as a region. */
export const loop = (pts: V2[]): Region => [pts];

/** Normalise any loops (any winding, even-odd) into a clean region. */
export function region(r: Region): Region {
  return scope(own => out(cs(own, r)));
}

export function union(...rs: Region[]): Region {
  const parts = rs.filter(r => !isEmptyRegion(r));
  if (!parts.length) return [];
  return scope(own => out(own(kernel().CrossSection.union(parts.map(r => cs(own, r))))));
}

export function difference(a: Region, ...bs: Region[]): Region {
  if (isEmptyRegion(a)) return [];
  const cut = bs.filter(r => !isEmptyRegion(r));
  if (!cut.length) return region(a);
  return scope(own => out(own(cs(own, a).subtract(own(kernel().CrossSection.union(cut.map(r => cs(own, r))))))));
}

export function intersect(a: Region, b: Region): Region {
  if (isEmptyRegion(a) || isEmptyRegion(b)) return [];
  return scope(own => out(own(cs(own, a).intersect(cs(own, b)))));
}

/** Grow (d > 0) or shrink (d < 0) by d mm. Miter keeps the square corners slots need; Round is a true Minkowski sum. */
export function offset(r: Region, d: number, join: 'Miter' | 'Round' | 'Square' = 'Miter', segments = 32): Region {
  if (isEmptyRegion(r)) return [];
  return scope(own => out(own(cs(own, r).offset(d, join, 2, segments))));
}

/** Morphological closing: fills every concave corner and gap a disc of radius rad cannot reach into. */
export const closing = (r: Region, rad: number) => offset(offset(r, rad, 'Round'), -rad, 'Round');
/** Morphological opening: removes every feature thinner than 2·rad. */
export const opening = (r: Region, rad: number) => offset(offset(r, -rad, 'Round'), rad, 'Round');

export function area(r: Region): number {
  if (isEmptyRegion(r)) return 0;
  return scope(own => cs(own, r).area());
}

export function bounds(r: Region): {lo: V2; hi: V2} {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const l of r) for (const [x, y] of l) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  return {lo: [x0, y0], hi: [x1, y1]};
}

/** Connected pieces of material, each with its own holes. */
export function components(r: Region): Region[] {
  if (isEmptyRegion(r)) return [];
  return scope(own => cs(own, r).decompose().map(c => out(own(c))));
}

export function simplify(r: Region, eps = 1e-3): Region {
  if (isEmptyRegion(r)) return [];
  return scope(own => out(own(cs(own, r).simplify(eps))));
}

export const translate = (r: Region, dx: number, dy: number): Region => r.map(l => l.map(([x, y]) => [x + dx, y + dy] as V2));
export const scaleRegion = (r: Region, sx: number, sy = sx): Region => r.map(l => l.map(([x, y]) => [x * sx, y * sy] as V2));
/** Mirror across the vertical line x = at (sx) or horizontal line y = at. Winding is restored. */
export const mirror = (r: Region, axis: 'x' | 'y', at = 0): Region =>
  r.map(l => l.map(([x, y]) => (axis === 'x' ? [2 * at - x, y] : [x, 2 * at - y]) as V2).reverse());
export function rotate(r: Region, radians: number, cx = 0, cy = 0): Region {
  const c = Math.cos(radians), s = Math.sin(radians);
  return r.map(l => l.map(([x, y]) => [cx + (x - cx) * c - (y - cy) * s, cy + (x - cx) * s + (y - cy) * c] as V2));
}

/** Axis-aligned rectangle region. */
export const rectRegion = (x0: number, y0: number, x1: number, y1: number): Region =>
  [[[Math.min(x0, x1), Math.min(y0, y1)], [Math.max(x0, x1), Math.min(y0, y1)], [Math.max(x0, x1), Math.max(y0, y1)], [Math.min(x0, x1), Math.max(y0, y1)]]];

/**
 * Where along one axis (0 = x, 1 = y) the region has material inside the strip lo ≤ other axis ≤ hi.
 * Touching (zero-area) contact does not count. Returns merged, sorted intervals.
 */
export function stripIntervals(r: Region, along: 0 | 1, lo: number, hi: number): [number, number][] {
  if (hi - lo <= 0 || isEmptyRegion(r)) return [];
  const B = 1e7;
  const strip = along === 0 ? rectRegion(-B, lo, B, hi) : rectRegion(lo, -B, hi, B);
  const pieces = components(intersect(r, strip));
  const iv = pieces.map(p => { const b = bounds(p); return [b.lo[along], b.hi[along]] as [number, number]; }).sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const [a, b] of iv) {
    const last = merged[merged.length - 1];
    if (last && a <= last[1] + 1e-6) last[1] = Math.max(last[1], b);
    else merged.push([a, b]);
  }
  return merged;
}

/** Does the region contain the point (even-odd over all loops)? */
export function contains(r: Region, q: V2): boolean {
  let inside = false;
  for (const l of r) for (let i = 0, j = l.length - 1; i < l.length; j = i++) {
    const a = l[i], b = l[j];
    if ((a[1] > q[1]) !== (b[1] > q[1]) && q[0] < ((b[0] - a[0]) * (q[1] - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}

const signed = (l: V2[]) => l.reduce((s, a, i) => { const b = l[(i + 1) % l.length]; return s + a[0] * b[1] - b[0] * a[1]; }, 0) / 2;

/** Loops with a hole filled in: the outer boundaries only. */
export const outers = (r: Region): Region => r.filter(l => signed(l) > 0);
export const holes = (r: Region): Region => r.filter(l => signed(l) < 0);

/**
 * Convex partition of a region with holes: manifold's triangulation, then Hertel–Mehlhorn (drop every diagonal
 * whose removal keeps both sides convex). At most four times the optimal piece count.
 */
export function convexPieces(r: Region): V2[][] {
  const reg = region(r);
  if (isEmptyRegion(reg)) return [];
  const pts = reg.flat();
  const tris = kernel().triangulate(reg, 1e-9) as [number, number, number][];
  const polys = new Map<number, number[]>();
  tris.forEach((t, i) => {
    const [a, b, c] = t, s = (pts[b][0] - pts[a][0]) * (pts[c][1] - pts[a][1]) - (pts[b][1] - pts[a][1]) * (pts[c][0] - pts[a][0]);
    if (Math.abs(s) < 1e-12) return; // degenerate sliver
    polys.set(i, s > 0 ? [a, b, c] : [a, c, b]);
  });
  const key = (a: number, b: number) => (a < b ? `${a},${b}` : `${b},${a}`);
  const edgeOwners = new Map<string, Set<number>>();
  const addEdges = (id: number, p: number[]) => p.forEach((v, i) => {
    const k = key(v, p[(i + 1) % p.length]);
    if (!edgeOwners.has(k)) edgeOwners.set(k, new Set());
    edgeOwners.get(k)!.add(id);
  });
  const dropEdges = (id: number, p: number[]) => p.forEach((v, i) => edgeOwners.get(key(v, p[(i + 1) % p.length]))?.delete(id));
  for (const [id, p] of polys) addEdges(id, p);
  const convex = (p: number[]) => p.every((v, i) => {
    const a = pts[p[(i + p.length - 1) % p.length]], b = pts[v], c = pts[p[(i + 1) % p.length]];
    return (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]) >= -1e-9;
  });
  let changed = true;
  while (changed) {
    changed = false;
    for (const [k, owners] of edgeOwners) {
      if (owners.size !== 2) continue;
      const [i, j] = [...owners], P = polys.get(i)!, Q = polys.get(j)!;
      const [u, v] = k.split(',').map(Number);
      // P runs ... u v ... (or v u); Q runs the shared edge the other way. Splice Q into P across it.
      const pi = P.findIndex((x, n) => (x === u && P[(n + 1) % P.length] === v) || (x === v && P[(n + 1) % P.length] === u));
      if (pi < 0) continue;
      const s = P[pi], e = P[(pi + 1) % P.length];
      const qi = Q.findIndex((x, n) => x === e && Q[(n + 1) % Q.length] === s);
      if (qi < 0) continue;
      const rotP = [...P.slice(pi + 1), ...P.slice(0, pi + 1)]; // starts at e, ends at s
      const rotQ = [...Q.slice(qi + 1), ...Q.slice(0, qi + 1)]; // starts at s, ends at e
      const merged = [...rotP, ...rotQ.slice(1, -1)];
      if (!convex(merged)) continue;
      dropEdges(i, P); dropEdges(j, Q);
      polys.delete(j); polys.set(i, merged); addEdges(i, merged);
      changed = true; // Map iteration tolerates the edits; keep sweeping
    }
  }
  return [...polys.values()].map(p => p.map(v => pts[v]));
}

export const regionArea = area;
