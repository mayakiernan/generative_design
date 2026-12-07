/**
 * Nesting parts on one fixed sheet: bottom-left fill on an occupancy grid, confirmed exactly.
 *
 * Each part is grown by half the kerf and half the part gap, so two grown parts may touch and the real ones keep
 * kerf + gap between them. The grown part is rasterised at cell centres and searched bottom row first, left to
 * right (or column first); a blocked row jumps straight past the cell that blocked it. The raster only proposes;
 * every placement is checked exactly with manifold (no overlap with any grown neighbour, inside the usable sheet).
 * Holes in placed parts stay free, so wedges and small parts drop into cutouts.
 *
 * Rotations follow the grain: a part whose grain matters turns only 0° or 180° (or 90°/270° when its grain runs
 * along its second axis); a part marked 'any' may take all four. A failed run means this heuristic found no
 * layout, not that none exists.
 */
import type {V2} from '../slots/math.js';
import type {SheetSpec} from './brief.js';
import type {MachineProfile} from './machine.js';
import type {Grain} from './part.js';
import {area, bounds, intersect, offset, rectRegion, region, rotate, translate, union, difference, type Region} from './region.js';

export interface NestItem {id: number; name: string; region: Region; grain: Grain}
export type Rot = 0 | 90 | 180 | 270;
/** Sheet point = rotate(local, rot) + (dx, dy). Sheet coordinates in mm, y up, origin at the sheet's corner. */
export interface Placement {id: number; rot: Rot; dx: number; dy: number}
export type NestExtent = {x0: number; y0: number; x1: number; y1: number};

export interface NestResult {
  fits: boolean;
  placements: Placement[];
  unplaced: number[];
  utilization: number;
  sheet: {w: number; h: number};
  /** The sheet's outline when it is not a rectangle (mm, y up). */
  outline?: V2[];
  /** Bounds of the usable area. */
  usable: {x0: number; y0: number; x1: number; y1: number};
  /** The axis the sheet's face grain runs along. */
  grain?: 'x' | 'y';
  /** Defects kept clear, as given. */
  keepOut?: SheetSpec['keepOut'];
  grow: number;
  ms: number;
  /** Box the placed parts (with their spacing) take up on the sheet, mm. */
  extent?: NestExtent;
}

export const placeRegion = (r: Region, p: Placement): Region => translate(rotate(r, (p.rot * Math.PI) / 180), p.dx, p.dy);

function allowed(grain: Grain, sheetGrain: 'x' | 'y'): Rot[] {
  if (grain === 'any') return [0, 90, 180, 270];
  return (grain === 0) === (sheetGrain === 'x') ? [0, 180] : [90, 270];
}

/** Row spans (inclusive cell ranges) of a region sampled at cell centres, after growing it by `pad`. */
function spans(r: Region, cell: number, pad: number): {w: number; h: number; rows: [number, number][][]; ox: number; oy: number} {
  const g = pad > 0 ? offset(r, pad, 'Round', 24) : r, b = bounds(g);
  const ox = b.lo[0], oy = b.lo[1], w = Math.max(1, Math.ceil((b.hi[0] - ox) / cell)), h = Math.max(1, Math.ceil((b.hi[1] - oy) / cell));
  const edges: [V2, V2][] = g.flatMap(l => l.map((a, i) => [a, l[(i + 1) % l.length]] as [V2, V2]));
  const rows: [number, number][][] = [];
  for (let j = 0; j < h; j++) {
    const y = oy + (j + 0.5) * cell, xs: number[] = [];
    for (const [a, c] of edges) if ((a[1] > y) !== (c[1] > y)) xs.push(a[0] + ((y - a[1]) * (c[0] - a[0])) / (c[1] - a[1]));
    xs.sort((p, q) => p - q);
    const row: [number, number][] = [];
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const i0 = Math.max(0, Math.floor((xs[k] - ox) / cell)), i1 = Math.min(w - 1, Math.floor((xs[k + 1] - ox) / cell));
      if (i1 >= i0) row.push([i0, i1]);
    }
    rows.push(row);
  }
  return {w, h, rows, ox, oy};
}

/**
 * Where parts may go: the sheet (cut to the machine's bed) less the edge margin, less the measuring inset when the
 * sheet has an outline of its own, and less every keep-out (a defect) grown by its clearance. Null for a plain
 * rectangle with no keep-outs, whose usable area is the box `usable` in nestOnce.
 */
export function usableShape(sheet: SheetSpec, m: MachineProfile): Region | null {
  if (!sheet.outline && !sheet.keepOut?.length) return null;
  const bw = m.bed ? Math.min(sheet.w, m.bed.w) : sheet.w, bh = m.bed ? Math.min(sheet.h, m.bed.h) : sheet.h;
  const s = sheet.outline ? intersect(region([sheet.outline as V2[]]), rectRegion(0, 0, bw, bh)) : rectRegion(0, 0, bw, bh);
  const usable = offset(s, -(m.edgeMargin + (sheet.outline ? sheet.inset ?? 0 : 0)), 'Miter');
  if (!sheet.keepOut?.length) return usable;
  return difference(usable, ...sheet.keepOut.map(k => offset(region([k.outline as V2[]]), k.clear, 'Round', 24)));
}

type Strategy = {scan: 'bottom-left' | 'left-bottom'; order: 'area' | 'longest'};
const STRATEGIES: Strategy[] = [
  {scan: 'bottom-left', order: 'area'}, {scan: 'left-bottom', order: 'area'},
  {scan: 'bottom-left', order: 'longest'}, {scan: 'left-bottom', order: 'longest'},
];

/**
 * Try a few scan orders and item orders; the first that places everything wins, else the one that placed most.
 * compact: try them all and keep, among those that place everything, the one that uses the least length along the
 * sheet's long side (then the least area), so what is left is one piece as big as it can be.
 */
export function nest(items: NestItem[], sheet: SheetSpec, m: MachineProfile, cell = 1, opts: {compact?: boolean; offcutArea?: (extent: NestExtent) => number} = {}): NestResult {
  const t0 = performance.now();
  let best: NestResult | null = null;
  // If the parts' area alone exceeds the usable sheet, one attempt is enough to report how much fits.
  const margin = m.edgeMargin, bw = m.bed ? Math.min(sheet.w, m.bed.w) : sheet.w, bh = m.bed ? Math.min(sheet.h, m.bed.h) : sheet.h;
  const shape = usableShape(sheet, m);
  const hopeless = items.reduce((s2, it) => s2 + area(it.region), 0) > (shape ? area(shape) : (bw - 2 * margin) * (bh - 2 * margin));
  const tall = sheet.h >= sheet.w;
  const length = (x: NestResult) => (x.extent ? (tall ? x.extent.y1 - x.extent.y0 : x.extent.x1 - x.extent.x0) : Infinity);
  const boxArea = (x: NestResult) => (x.extent ? (x.extent.x1 - x.extent.x0) * (x.extent.y1 - x.extent.y0) : Infinity);
  const tighter = (r: NestResult, b: NestResult) => length(r) < length(b) - 1 || (Math.abs(length(r) - length(b)) <= 1 && boxArea(r) < boxArea(b));
  let bestOffcut = 0;
  const compareOffcuts = !!opts.offcutArea;
  for (const st of hopeless && !compareOffcuts ? STRATEGIES.slice(0, 1) : STRATEGIES) {
    const r = nestOnce(items, sheet, m, cell, st, shape);
    const offcut = r.extent ? opts.offcutArea?.(r.extent) ?? 0 : 0;
    const preferred = !best || (compareOffcuts
      ? r.placements.length > best.placements.length ||
        (r.placements.length === best.placements.length &&
          (offcut > bestOffcut + 1 || (Math.abs(offcut - bestOffcut) <= 1 && tighter(r, best))))
      : (r.fits && !best.fits) || (!best.fits && r.utilization > best.utilization) ||
        (opts.compact && r.fits && best.fits && tighter(r, best)));
    if (preferred) { best = r; bestOffcut = offcut; }
    if (best?.fits && !opts.compact && !compareOffcuts) break;
  }
  return {...best!, ms: performance.now() - t0};
}

function nestOnce(items: NestItem[], sheet: SheetSpec, m: MachineProfile, cell: number, st: Strategy, shape: Region | null): NestResult {
  const margin = m.edgeMargin, bw = m.bed ? Math.min(sheet.w, m.bed.w) : sheet.w, bh = m.bed ? Math.min(sheet.h, m.bed.h) : sheet.h;
  const outline = sheet.outline as V2[] | undefined;
  const shapeArea = shape ? area(shape) : 0;
  if (shape && shapeArea < 1) {
    // Nothing usable is left once the margin is taken off the outline.
    return {fits: items.length === 0, placements: [], unplaced: items.map(it => it.id), utilization: 0, sheet: {w: sheet.w, h: sheet.h}, outline, usable: {x0: 0, y0: 0, x1: 0, y1: 0}, grow: (m.kerf + m.partGap) / 2, ms: 0};
  }
  const sb = shape ? bounds(shape) : null;
  const usable = sb ? {x0: sb.lo[0], y0: sb.lo[1], x1: sb.hi[0], y1: sb.hi[1]} : {x0: margin, y0: margin, x1: bw - margin, y1: bh - margin};
  const W = Math.floor((usable.x1 - usable.x0) / cell), H = Math.floor((usable.y1 - usable.y0) / cell);
  const grow = (m.kerf + m.partGap) / 2, sheetGrain = sheet.grain ?? (sheet.w >= sheet.h ? 'x' : 'y');
  const occ = new Uint8Array(W * H);
  // lastOcc[j*W + i]: index of the last occupied cell ≤ i in row j, or −1.
  const lastOcc = new Int32Array(W * H).fill(-1);
  const refreshRow = (j: number) => { let last = -1; for (let i = 0; i < W; i++) { if (occ[j * W + i]) last = i; lastOcc[j * W + i] = last; } };
  const placed: Region[] = [], placements: Placement[] = [], unplaced: number[] = [];
  const usableRect = shape ?? rectRegion(usable.x0, usable.y0, usable.x1, usable.y1);
  if (shape) {
    // Off the sheet counts as taken: every cell starts full and the cells inside the shape are cleared.
    occ.fill(1);
    const sp = spans(shape, cell, 0);
    for (let j = 0; j < Math.min(sp.h, H); j++) for (const [a, b] of sp.rows[j]) for (let i = a; i <= Math.min(b, W - 1); i++) occ[j * W + i] = 0;
    for (let j = 0; j < H; j++) refreshRow(j);
  }
  const longest = (r: Region) => { const b = bounds(r); return Math.max(b.hi[0] - b.lo[0], b.hi[1] - b.lo[1]); };
  const key = (it: NestItem) => (st.order === 'area' ? area(it.region) : longest(it.region));
  const order = [...items].sort((a, b) => key(b) - key(a));

  let unionCache: Region | null = null;
  const placedUnion = () => (unionCache ??= union(...placed));
  for (const it of order) {
    let best: {p: Placement; grown: Region; sp: ReturnType<typeof spans>; i0: number; j0: number} | null = null;
    for (const rot of allowed(it.grain, sheetGrain)) {
      const r = rotate(it.region, (rot * Math.PI) / 180);
      const grown = offset(r, grow, 'Round', 24);
      // Cell centres only: the raster proposes, the exact check below decides.
      const sp = spans(grown, cell, 0);
      if (sp.w > W || sp.h > H) continue;
      const fitsAt = (i0: number, j0: number): number => {
        // 0 if the raster is clear at (i0, j0); otherwise how far right the first blocking row lets us jump.
        for (let r2 = 0; r2 < sp.h; r2++) {
          const row = (j0 + r2) * W;
          for (const [a, b] of sp.rows[r2]) {
            const k = lastOcc[row + i0 + b];
            if (k >= i0 + a) return k - a + 1 - i0;
          }
        }
        return 0;
      };
      const exact = (i0: number, j0: number) => {
        const dx = usable.x0 + i0 * cell - sp.ox, dy = usable.y0 + j0 * cell - sp.oy;
        const g = translate(grown, dx, dy);
        if (area(difference(g, usableRect)) > 1e-3) return null;
        if (placed.length && area(intersect(g, placedUnion())) > 1e-3) return null;
        return {g, dx, dy};
      };
      const better = (i0: number, j0: number) => !best || (st.scan === 'bottom-left' ? j0 < best.j0 || (j0 === best.j0 && i0 < best.i0) : i0 < best.i0 || (i0 === best.i0 && j0 < best.j0));
      if (st.scan === 'bottom-left') {
        search: for (let j0 = 0; j0 + sp.h <= H; j0++) {
          for (let i0 = 0; i0 + sp.w <= W;) {
            const jump = fitsAt(i0, j0);
            if (jump) { i0 += jump; continue; }
            const e = exact(i0, j0);
            if (!e) { i0++; continue; }
            if (better(i0, j0)) best = {p: {id: it.id, rot, dx: e.dx, dy: e.dy}, grown: e.g, sp, i0, j0};
            break search;
          }
        }
      } else {
        search: for (let i0 = 0; i0 + sp.w <= W; i0++) {
          for (let j0 = 0; j0 + sp.h <= H; j0++) {
            if (fitsAt(i0, j0)) continue;
            const e = exact(i0, j0);
            if (!e) continue;
            if (better(i0, j0)) best = {p: {id: it.id, rot, dx: e.dx, dy: e.dy}, grown: e.g, sp, i0, j0};
            break search;
          }
        }
      }
    }
    if (!best) { unplaced.push(it.id); continue; }
    placements.push(best.p);
    placed.push(best.grown);
    unionCache = null;
    const {sp, i0, j0} = best;
    for (let r2 = 0; r2 < sp.h; r2++) {
      for (const [a, b] of sp.rows[r2]) for (let i = a; i <= b; i++) occ[(j0 + r2) * W + i0 + i] = 1;
      refreshRow(j0 + r2);
    }
  }
  const used = items.filter(it => placements.some(p => p.id === it.id)).reduce((s, it) => s + area(it.region), 0);
  const ext = placed.length ? placed.map(g => bounds(g)).reduce((a, b) => ({lo: [Math.min(a.lo[0], b.lo[0]), Math.min(a.lo[1], b.lo[1])], hi: [Math.max(a.hi[0], b.hi[0]), Math.max(a.hi[1], b.hi[1])]})) : null;
  return {
    extent: ext ? {x0: ext.lo[0], y0: ext.lo[1], x1: ext.hi[0], y1: ext.hi[1]} : undefined,
    fits: unplaced.length === 0, placements, unplaced,
    utilization: used / (shape ? shapeArea : (usable.x1 - usable.x0) * (usable.y1 - usable.y0)),
    sheet: {w: sheet.w, h: sheet.h}, ...(outline ? {outline} : {}), usable, grain: sheetGrain, ...(sheet.keepOut?.length ? {keepOut: sheet.keepOut} : {}), grow, ms: 0,
  };
}
