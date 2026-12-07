/**
 * Making a stool cuttable on a CNC router. A round bit of radius r cannot cut an inside corner sharper than r, a
 * gap narrower than 2r, or a hole smaller than its own diameter. Two jobs:
 *   1. Joints: every corner of a receiving cut (mortise, cross-lap slot, key slot) and every inside corner where a
 *      tab or tenon leaves its part gets a dogbone, a circle the bit can reach, so the mating part seats fully.
 *   2. Drawings: find where a drawn seat, leg pane or crossbar has a feature the bit cannot cut, and fix it with
 *      the smallest change: widen a narrow notch or small hole to the bit's width, fill only what is tiny, keep
 *      the number of holes and feet, stay out of protected boxes, and keep a symmetric drawing symmetric.
 */
import type {V2} from '../slots/math.js';
import {area, bounds, components, contains, difference, intersect, offset, rectRegion, region, union, type Region} from '../flatpack/region.js';

export const IN_MM = 25.4;
/** Common end mills, mm. */
export const BITS = [{label: '1/8 in', mm: 3.175}, {label: '1/4 in', mm: 6.35}] as const;

const signedArea = (l: V2[]) => l.reduce((s, a, i) => { const b = l[(i + 1) % l.length]; return s + a[0] * b[1] - b[0] * a[1]; }, 0) / 2;

/** Narrowest width of a polygon (rotating calipers on its hull). */
export function minWidth(poly: V2[]): number {
  const p = [...poly].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return 0;
  const cr = (o: V2, a: V2, b: V2) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo: V2[] = [], hi: V2[] = [];
  for (const q of p) { while (lo.length >= 2 && cr(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
  for (const q of [...p].reverse()) { while (hi.length >= 2 && cr(hi[hi.length - 2], hi[hi.length - 1], q) <= 0) hi.pop(); hi.push(q); }
  const h = lo.slice(0, -1).concat(hi.slice(0, -1));
  let best = Infinity;
  for (let i = 0; i < h.length; i++) {
    const a = h[i], b = h[(i + 1) % h.length], L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    let far = 0;
    for (const q of h) far = Math.max(far, Math.abs((b[0] - a[0]) * (q[1] - a[1]) - (b[1] - a[1]) * (q[0] - a[0])) / L);
    best = Math.min(best, far);
  }
  return best;
}

/** A dogbone circle at corner v whose edges run in along e1 and out along e2, on the void side. */
function bone(v: V2, a: V2, b: V2, r: number): Region | null {
  const e1 = norm([v[0] - a[0], v[1] - a[1]]), e2 = norm([b[0] - v[0], b[1] - v[1]]);
  const u = norm([e2[0] - e1[0], e2[1] - e1[1]]);
  if (!Number.isFinite(u[0])) return null;
  return circle(v[0] + u[0] * r, v[1] + u[1] * r, r);
}
const norm = (v: V2): V2 => { const L = Math.hypot(v[0], v[1]); return [v[0] / L, v[1] / L]; };
export function circle(cx: number, cy: number, r: number, n = 28): Region {
  return [Array.from({length: n}, (_, k) => [cx + r * Math.cos((2 * Math.PI * k) / n), cy + r * Math.sin((2 * Math.PI * k) / n)] as V2)];
}

/**
 * Dogbones for a part: `mat` is the part's material (fit already applied to its cuts), `cuts` its receiving cuts as
 * drawn into it (fit applied). Every corner of every cut gets one; so does every inside corner of the material
 * near 90° between two straight edges at least 3 mm long (where a tab or tenon meets its shoulder).
 */
export function dogbones(mat: Region, cuts: Region, bitMm: number): {region: Region; count: number} {
  const r = bitMm / 2 + 0.1, bones: Region[] = [];
  // Corners of receiving cuts: material is outside the cut, so the void is inside it.
  for (const l of cuts) {
    const ccw = signedArea(l) > 0;
    for (let i = 0; i < l.length; i++) {
      const a = l[(i - 1 + l.length) % l.length], v = l[i], b = l[(i + 1) % l.length];
      const turn = (v[0] - a[0]) * (b[1] - v[1]) - (v[1] - a[1]) * (b[0] - v[0]);
      if ((ccw ? turn : -turn) <= 0) continue; // only the cut's own convex corners
      const e1 = norm([v[0] - a[0], v[1] - a[1]]), e2 = norm([b[0] - v[0], b[1] - v[1]]);
      // At a convex corner of the cut, e2 − e1 points into the cut (the void) whichever way the loop runs.
      const dir = norm([e2[0] - e1[0], e2[1] - e1[1]]);
      if (!Number.isFinite(dir[0])) continue;
      bones.push(circle(v[0] + dir[0] * r, v[1] + dir[1] * r, r));
    }
  }
  // Inside corners of the material at a tab or tenon base (material on the left of each loop).
  for (const l of mat) for (let i = 0; i < l.length; i++) {
    const a = l[(i - 1 + l.length) % l.length], v = l[i], b = l[(i + 1) % l.length];
    const la = Math.hypot(v[0] - a[0], v[1] - a[1]), lb = Math.hypot(b[0] - v[0], b[1] - v[1]);
    if (la < 3 || lb < 3) continue;
    const e1 = norm([v[0] - a[0], v[1] - a[1]]), e2 = norm([b[0] - v[0], b[1] - v[1]]);
    const cross = e1[0] * e2[1] - e1[1] * e2[0], dot = e1[0] * e2[0] + e1[1] * e2[1];
    if (cross >= 0 || Math.abs(dot) > 0.09) continue; // a right turn of about 90°: an inside corner of the material
    const c = bone(v, a, b, r);
    if (c && !contains(mat, [c[0].reduce((s, q) => s + q[0], 0) / c[0].length, c[0].reduce((s, q) => s + q[1], 0) / c[0].length])) bones.push(c);
  }
  return {region: bones.length ? difference(mat, ...bones) : mat, count: bones.length};
}

// ---------------------------------------------------------------- drawings

const largest = (r: Region): V2[] => r.reduce((m, l) => (Math.abs(signedArea(l)) > Math.abs(signedArea(m)) ? l : m), r[0]);

export interface CncSpot {at: V2; kind: 'gap' | 'hole' | 'corner'; text: string}
export interface CncCheck {ok: boolean; spots: CncSpot[]; missing: Region}

/**
 * Is a piece the bit would leave uncut too slight to matter? True when it is nowhere thicker than half the bit's
 * radius (so the cut edge moves less than that anywhere: a rounded inside corner, a gentle curve tighter than the
 * bit), or when it is a tiny corner. Thickness is measured on the piece itself, by shrinking it: a long curved
 * hairline along a smooth edge has a wide convex hull but no thickness, and must not be flagged.
 */
function negligible(piece: Region, rad: number): boolean {
  const b = bounds(piece);
  if (area(piece) < 0.6 * rad * rad && Math.max(b.hi[0] - b.lo[0], b.hi[1] - b.lo[1]) < 1.6 * rad) return true;
  return area(offset(piece, -0.25 * rad, 'Round', 16)) < 1e-6;
}

/**
 * Where a drawing (region in mm) has features the bit cannot cut: what a closing by the bit's radius fills in,
 * ignoring slivers that are only the rounding of an inside corner or a curve (the bit leaves those rounded on its own).
 */
export function checkCnc(r: Region, bitMm: number): CncCheck {
  const rad = bitMm / 2;
  const closed = offset(offset(r, rad, 'Round', 32), -rad, 'Round', 32);
  const missing = difference(closed, r);
  const spots: CncSpot[] = [];
  const holes0 = r.filter(l => signedArea(l) < 0);
  for (const piece of components(missing)) {
    const b = bounds(piece), a = area(piece);
    const w = b.hi[0] - b.lo[0], h = b.hi[1] - b.lo[1];
    const isHole = holes0.some(l => { const hb = bounds([l]); return hb.lo[0] >= b.lo[0] - 0.5 && hb.hi[0] <= b.hi[0] + 0.5 && hb.lo[1] >= b.lo[1] - 0.5 && hb.hi[1] <= b.hi[1] + 0.5; });
    // The bit only rounds it slightly (a corner fillet, a shallow wave in a freehand edge): ignore it. Flag it when
    // the shape would change by more than half the bit's radius, or when a whole hole would not be cut.
    if (!isHole && negligible(piece, rad)) continue;
    const at: V2 = [(b.lo[0] + b.hi[0]) / 2, (b.lo[1] + b.hi[1]) / 2];
    spots.push({at, kind: isHole ? 'hole' : Math.max(w, h) > 3 * rad ? 'gap' : 'corner', text: isHole ? `A hole smaller than the ${(bitMm / IN_MM).toFixed(3).replace(/0+$/, '')} in bit` : 'A gap or notch narrower than the bit'});
  }
  return {ok: spots.length === 0, spots, missing};
}

/**
 * The smallest change that makes a drawing cuttable: widen each narrow gap and small hole until the bit fits
 * (bit diameter plus 0.4 mm), and fill a piece only when it is tiny. Protected boxes (mm) are never changed.
 * Returns null when no fix keeps the holes and protected areas as they are.
 */
export function fixCnc(r: Region, bitMm: number, protect: Region[] = [], depth = 0): {region: Region; changed: Region} | null {
  const rad = bitMm / 2, want = bitMm + 0.4;
  const check = checkCnc(r, bitMm);
  if (check.ok) return {region: r, changed: []};
  const holeLoops = r.filter(l => signedArea(l) < 0);
  let cur = r;
  for (const piece of components(check.missing)) {
    const b = bounds(piece);
    const isHole = holeLoops.some(l => { const hb = bounds([l]); return hb.lo[0] >= b.lo[0] - 0.5 && hb.hi[0] <= b.hi[0] + 0.5 && hb.lo[1] >= b.lo[1] - 0.5 && hb.hi[1] <= b.hi[1] + 0.5; });
    if (!isHole && negligible(piece, rad)) continue;
    // Widen just enough: grow the narrow void until it is the bit's width plus 0.4 mm.
    const loop = piece.reduce((m, l) => (Math.abs(signedArea(l)) > Math.abs(signedArea(m)) ? l : m), piece[0]);
    const grow = Math.max(0.3, (want - minWidth(loop)) / 2);
    const widened = difference(cur, difference(offset(piece, grow, 'Round', 32), ...protect));
    if (!isHole && area(piece) < Math.PI * rad * rad * 0.5) {
      // A small notch (not a hole): filling it moves less material than widening it.
      const filled = union(cur, difference(piece, ...protect));
      cur = area(difference(filled, cur)) <= area(difference(cur, widened)) ? filled : widened;
    } else cur = widened;
  }
  cur = region(cur);
  const holes = (x: Region) => x.filter(l => signedArea(l) < 0).length;
  if (holes(cur) < holes(r)) return null;
  const after = checkCnc(cur, bitMm);
  if (!after.ok) {
    // A widening can leave a new tight spot next to it: one more pass, then give up.
    if (depth >= 2 || after.spots.length >= check.spots.length + 1) return null;
    const next = fixCnc(cur, bitMm, protect, depth + 1);
    return next ? {region: next.region, changed: union(difference(next.region, r), difference(r, next.region))} : null;
  }
  return {region: cur, changed: union(difference(cur, r), difference(r, cur))};
}

/** Region (mm) → pad outline and holes (inches): the largest outer loop is the outline. */
export function toPad(r: Region, scale = IN_MM): {outline: [number, number][]; holes: [number, number][][]} | null {
  const outers = r.filter(l => signedArea(l) > 0).sort((a, b) => signedArea(b) - signedArea(a));
  if (!outers.length) return null;
  const main = outers[0];
  const holes = r.filter(l => signedArea(l) < 0 && contains([main], l[0]));
  return {outline: main.map(([x, y]) => [x / scale, y / scale] as [number, number]), holes: holes.map(l => l.map(([x, y]) => [x / scale, y / scale] as [number, number]))};
}

export const rectMm = (b: [number, number, number, number], s = IN_MM) => rectRegion(b[0] * s, b[1] * s, b[2] * s, b[3] * s);
