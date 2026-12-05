/**
 * A simple strength solver for a v2 stool: where it is stressed under load, as a share of what the plywood can take
 * (utilisation: 1 = at the design strength). Uncalibrated, like v1: an estimate to compare designs and find weak
 * spots, never a certificate.
 *
 * What it models, in order of what usually breaks a 1/4 in plywood stool:
 *   seat     a grid of small beams (a grillage: bending and twisting) on line supports where each upright's top edge
 *            meets it, loaded by a seated person (centre or edge). Its support reactions load the uprights.
 *   sway     a push across a leg's plane bends the leg sideways: a cantilever from the seat (or from a stretcher that
 *            tabs into the seat) down to the floor, stress 6M/(b·t²) with b the drawn width at each height.
 *   buckling each leg as an Euler strut out of its plane, at its narrowest, between the floor, stretcher and seat.
 *   joints   tabs into the seat in shear under a push, and the tusk keys and tenon ends in shear.
 *   in-plane each upright on a triangle mesh (plane stress), fixed at its feet (or a stretcher at its tenons), loaded
 *            by the seat reactions and any push in its plane: necks, arches and slot ends.
 * Strengths: v1's birch 6.5 mm plywood with v1's factors (designStrength), across the grain wherever the grain may
 * turn. Load cases: sitting, sitting on the edge, and sitting with a sideways push each way.
 */
import type {V2} from '../slots/math.js';
import {designShear, designStrength, PLY} from '../flatpack/machine.js';
import {bounds, contains, stripIntervals, type Region} from '../flatpack/region.js';
import {centroid, convexHull, hullMargin, material, TUSK, type Build, type Part} from './engine.js';

export type LoadCase = 'sit' | 'edge' | 'push';
export const CASE_LABEL: Record<LoadCase, string> = {sit: 'Sitting', edge: 'Sitting on the edge', push: 'Sitting, pushed sideways'};
/** Cell centres (part-local mm) with a utilisation each. */
export interface Heat {part: number; cell: number; pts: V2[]; util: number[]}
export interface Hotspot {part: number; at: V2; util: number; mode: string; text: string}
export interface CaseResult {id: LoadCase; label: string; heats: Heat[]; hotspots: Hotspot[]; perPart: {part: number; util: number; mode: string}[]; worst: number; tips: boolean; notes: string[]}
export interface StrengthResult {weightN: number; cases: CaseResult[]; worst: number; worstCase: LoadCase; notes: string[]; ms: number}

// Plywood figures for the stock in use: v1's 6.5 mm birch for thin sheet, its 12 mm birch for anything thicker.
// Set by strength() for each check (the solver runs one check at a time in its worker).
let PLY6 = PLY['6.5'];
let E_ALONG = PLY6.Em[0], E_MEAN = (PLY6.Em[0] + PLY6.Em[1]) / 2;
const G_PLATE = 600, NU = 0.25;
export const STRENGTH = {
  bendAlong: designStrength(PLY6, 'fm', 0), bendAcross: designStrength(PLY6, 'fm', 1),
  compAlong: designStrength(PLY6, 'fc', 0), compAcross: designStrength(PLY6, 'fc', 1),
  shear: designShear(PLY6),
};
/** Sideways push with a seated person, as a share of their weight (about EN 12520's 300 N for 110 kg). */
export const PUSH_SHARE = 0.28;

// ---------------------------------------------------------------- sparse solve

class Sparse {
  rows: Map<number, number>[];
  constructor(public n: number) { this.rows = Array.from({length: n}, () => new Map()); }
  add(i: number, j: number, v: number) { const r = this.rows[i]; r.set(j, (r.get(j) ?? 0) + v); }
  csr() {
    const ptr = new Int32Array(this.n + 1); let nnz = 0;
    for (let i = 0; i < this.n; i++) { ptr[i] = nnz; nnz += this.rows[i].size; }
    ptr[this.n] = nnz;
    const col = new Int32Array(nnz), val = new Float64Array(nnz);
    for (let i = 0, k = 0; i < this.n; i++) for (const [j, v] of this.rows[i]) { col[k] = j; val[k++] = v; }
    return {n: this.n, ptr, col, val};
  }
}
type CSR = ReturnType<Sparse['csr']>;
const mul = (A: CSR, x: Float64Array, y: Float64Array) => { for (let i = 0; i < A.n; i++) { let s = 0; for (let k = A.ptr[i]; k < A.ptr[i + 1]; k++) s += A.val[k] * x[A.col[k]]; y[i] = s; } };

/** Jacobi-preconditioned conjugate gradients with the fixed degrees of freedom held at zero. */
export function solve(A: CSR, b: Float64Array, fixed: Uint8Array, tol = 1e-9, maxIt = 30000): {x: Float64Array; ok: boolean; it: number} {
  const n = A.n, x = new Float64Array(n), r = new Float64Array(n), z = new Float64Array(n), p = new Float64Array(n), q = new Float64Array(n), d = new Float64Array(n);
  for (let i = 0; i < n; i++) { let v = 0; for (let k = A.ptr[i]; k < A.ptr[i + 1]; k++) if (A.col[k] === i) v = A.val[k]; d[i] = v > 0 ? 1 / v : 0; }
  let bn = 0;
  for (let i = 0; i < n; i++) { r[i] = fixed[i] ? 0 : b[i]; bn += r[i] * r[i]; }
  if (bn === 0) return {x, ok: true, it: 0};
  for (let i = 0; i < n; i++) { z[i] = r[i] * d[i]; p[i] = z[i]; }
  let rz = 0; for (let i = 0; i < n; i++) rz += r[i] * z[i];
  let it = 0;
  for (; it < maxIt; it++) {
    mul(A, p, q);
    let pq = 0; for (let i = 0; i < n; i++) { if (fixed[i]) q[i] = 0; pq += p[i] * q[i]; }
    if (!(pq > 0)) return {x, ok: false, it};
    const a = rz / pq; let rn = 0;
    for (let i = 0; i < n; i++) { x[i] += a * p[i]; r[i] -= a * q[i]; rn += r[i] * r[i]; }
    if (rn < tol * tol * bn) return {x, ok: true, it};
    let rz2 = 0; for (let i = 0; i < n; i++) { z[i] = r[i] * d[i]; rz2 += r[i] * z[i]; }
    const beta = rz2 / rz; rz = rz2;
    for (let i = 0; i < n; i++) p[i] = z[i] + beta * p[i];
  }
  return {x, ok: false, it};
}

// ---------------------------------------------------------------- seat: grillage

export interface SeatLoad {at: V2; radius: number; N: number}
export interface SeatSupport {part: number; /** Contact line: world points it runs between, and the plane's half width. */ test: (q: V2) => boolean}
export interface SeatSolve {pts: V2[]; util: number[]; sigma: number[]; reactions: {part: number; at: V2; R: number}[]; ok: boolean; total: number}

/** A plate of thickness t over region r (mm), as a grid of beams h apart, supported at `supports`, under `loads`. */
export function seatGrillage(r: Region, t: number, supports: SeatSupport[], loads: SeatLoad[], h = 10, fAllow = STRENGTH.bendAcross): SeatSolve {
  // Nodes at cell centres, so none sits exactly on the outline.
  const b = bounds(r), nx = Math.max(1, Math.round((b.hi[0] - b.lo[0]) / h)), ny = Math.max(1, Math.round((b.hi[1] - b.lo[1]) / h));
  const x0 = (b.lo[0] + b.hi[0]) / 2 - ((nx - 1) * h) / 2, y0 = (b.lo[1] + b.hi[1]) / 2 - ((ny - 1) * h) / 2;
  const id = new Int32Array(nx * ny).fill(-1), pts: V2[] = [];
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { const q: V2 = [x0 + i * h, y0 + j * h]; if (contains(r, q)) { id[j * nx + i] = pts.length; pts.push(q); } }
  const n = pts.length, K = new Sparse(3 * n);
  const EI = (E_MEAN * h * t ** 3) / 12, GJ = (G_PLATE * h * t ** 3) / 6, L = h;
  const kb = [[12, 6 * L, -12, 6 * L], [6 * L, 4 * L * L, -6 * L, 2 * L * L], [-12, -6 * L, 12, -6 * L], [6 * L, 2 * L * L, -6 * L, 4 * L * L]].map(row => row.map(v => (v * EI) / L ** 3));
  const beams: {a: number; c: number; dir: 0 | 1}[] = [];
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const a = id[j * nx + i]; if (a < 0) continue;
    for (const [di, dj, dir] of [[1, 0, 0], [0, 1, 1]] as const) {
      if (i + di >= nx || j + dj >= ny) continue;
      const c = id[(j + dj) * nx + i + di]; if (c < 0) continue;
      if (!contains(r, [x0 + (i + di / 2) * h, y0 + (j + dj / 2) * h])) continue;
      beams.push({a, c, dir});
      // DOFs per node: w, a = ∂w/∂x, b = ∂w/∂y. Along x: bending on (w, a), torsion on b; along y the other way.
      const dofs = [3 * a, 3 * a + 1 + dir, 3 * c, 3 * c + 1 + dir];
      for (let p = 0; p < 4; p++) for (let q = 0; q < 4; q++) K.add(dofs[p], dofs[q], kb[p][q]);
      const ta = 3 * a + 2 - dir, tc = 3 * c + 2 - dir, g = GJ / L;
      K.add(ta, ta, g); K.add(tc, tc, g); K.add(ta, tc, -g); K.add(tc, ta, -g);
    }
  }
  const fixed = new Uint8Array(3 * n), owner = new Int32Array(n).fill(-1);
  for (let k = 0; k < n; k++) for (const s of supports) if (s.test(pts[k])) { fixed[3 * k] = 1; owner[k] = s.part; break; }
  // Nodes no beam reaches cannot move the solve; hold them.
  const used = new Uint8Array(n); for (const bm of beams) { used[bm.a] = 1; used[bm.c] = 1; }
  for (let k = 0; k < n; k++) if (!used[k]) { fixed[3 * k] = fixed[3 * k + 1] = fixed[3 * k + 2] = 1; }
  const f = new Float64Array(3 * n);
  let total = 0;
  for (const ld of loads) {
    const near = pts.map((q, k) => ({k, d: Math.hypot(q[0] - ld.at[0], q[1] - ld.at[1])}));
    let inside = near.filter(o => o.d <= ld.radius && used[o.k] && !fixed[3 * o.k]);
    if (!inside.length) inside = near.filter(o => used[o.k]).sort((p, q) => p.d - q.d).slice(0, 1);
    for (const o of inside) f[3 * o.k] -= ld.N / inside.length;
    total += ld.N;
  }
  const A = K.csr(), res = solve(A, f, fixed);
  const u = res.x, Ku = new Float64Array(3 * n); mul(A, u, Ku);
  const reactions: SeatSolve['reactions'] = [];
  for (let k = 0; k < n; k++) if (owner[k] >= 0) { const R = Ku[3 * k] - f[3 * k]; if (Math.abs(R) > 1e-9) reactions.push({part: owner[k], at: pts[k], R}); }
  const sigma = new Array(n).fill(0);
  const Wb = (h * t * t) / 6;
  for (const bm of beams) {
    const dofs = [3 * bm.a, 3 * bm.a + 1 + bm.dir, 3 * bm.c, 3 * bm.c + 1 + bm.dir];
    const ue = dofs.map(d2 => u[d2]);
    const m1 = kb[1].reduce((s2, v, q) => s2 + v * ue[q], 0), m2 = kb[3].reduce((s2, v, q) => s2 + v * ue[q], 0);
    sigma[bm.a] = Math.max(sigma[bm.a], Math.abs(m1) / Wb); sigma[bm.c] = Math.max(sigma[bm.c], Math.abs(m2) / Wb);
  }
  return {pts, sigma, util: sigma.map(s2 => s2 / fAllow), reactions, ok: res.ok, total};
}

// ---------------------------------------------------------------- uprights: plane stress

export interface PlaneLoad {at: V2; F: V2}
export interface PlaneSolve {pts: V2[]; vm: number[]; cell: number; ok: boolean; reactions: V2}

/** Plane stress on a grid of triangles h apart over region r (mm, thickness t), fixed where `fix` says, loaded by `loads`. */
export function planeStress(r: Region, t: number, fix: (q: V2) => boolean, loads: PlaneLoad[], h = 6, E = E_ALONG): PlaneSolve {
  const b = bounds(r), nx = Math.ceil((b.hi[0] - b.lo[0]) / h) + 1, ny = Math.ceil((b.hi[1] - b.lo[1]) / h) + 1;
  const cellIn = new Uint8Array((nx - 1) * (ny - 1));
  for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) cellIn[j * (nx - 1) + i] = contains(r, [b.lo[0] + (i + 0.5) * h, b.lo[1] + (j + 0.5) * h]) ? 1 : 0;
  const id = new Int32Array(nx * ny).fill(-1), pts: V2[] = [];
  const node = (i: number, j: number) => { const k = j * nx + i; if (id[k] < 0) { id[k] = pts.length; pts.push([b.lo[0] + i * h, b.lo[1] + j * h]); } return id[k]; };
  const tris: [number, number, number][] = [];
  for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) if (cellIn[j * (nx - 1) + i]) {
    const a = node(i, j), c = node(i + 1, j), d = node(i + 1, j + 1), e = node(i, j + 1);
    tris.push([a, c, d], [a, d, e]);
  }
  const n = pts.length, K = new Sparse(2 * n);
  const D = [[1, NU, 0], [NU, 1, 0], [0, 0, (1 - NU) / 2]].map(row => row.map(v => (v * E) / (1 - NU * NU)));
  const Bs: number[][][] = [];
  for (const [p, q, s2] of tris) {
    const [x1, y1] = pts[p], [x2, y2] = pts[q], [x3, y3] = pts[s2];
    const A2 = (x2 - x1) * (y3 - y1) - (x3 - x1) * (y2 - y1);
    const bb = [y2 - y3, y3 - y1, y1 - y2], cc = [x3 - x2, x1 - x3, x2 - x1];
    const B = [[bb[0], 0, bb[1], 0, bb[2], 0], [0, cc[0], 0, cc[1], 0, cc[2]], [cc[0], bb[0], cc[1], bb[1], cc[2], bb[2]]].map(row => row.map(v => v / A2));
    Bs.push(B);
    const DB = D.map(row => [0, 1, 2, 3, 4, 5].map(c2 => row[0] * B[0][c2] + row[1] * B[1][c2] + row[2] * B[2][c2]));
    const dofs = [2 * p, 2 * p + 1, 2 * q, 2 * q + 1, 2 * s2, 2 * s2 + 1], w = (t * Math.abs(A2)) / 2;
    for (let a = 0; a < 6; a++) for (let c2 = 0; c2 < 6; c2++) K.add(dofs[a], dofs[c2], w * (B[0][a] * DB[0][c2] + B[1][a] * DB[1][c2] + B[2][a] * DB[2][c2]));
  }
  const fixed = new Uint8Array(2 * n);
  for (let k = 0; k < n; k++) if (fix(pts[k])) fixed[2 * k] = fixed[2 * k + 1] = 1;
  const f = new Float64Array(2 * n);
  for (const ld of loads) {
    let best = -1, bd = Infinity;
    for (let k = 0; k < n; k++) { if (fixed[2 * k]) continue; const d = Math.hypot(pts[k][0] - ld.at[0], pts[k][1] - ld.at[1]); if (d < bd) { bd = d; best = k; } }
    if (best >= 0) { f[2 * best] += ld.F[0]; f[2 * best + 1] += ld.F[1]; }
  }
  const A = K.csr(), res = solve(A, f, fixed);
  const Ku = new Float64Array(2 * n); mul(A, res.x, Ku);
  const reactions: V2 = [0, 0];
  for (let k = 0; k < n; k++) if (fixed[2 * k]) { reactions[0] += Ku[2 * k] - f[2 * k]; reactions[1] += Ku[2 * k + 1] - f[2 * k + 1]; }
  const sum = new Float64Array(n), cnt = new Float64Array(n);
  tris.forEach(([p, q, s2], e) => {
    const ue = [2 * p, 2 * p + 1, 2 * q, 2 * q + 1, 2 * s2, 2 * s2 + 1].map(d2 => res.x[d2]), B = Bs[e];
    const eps = B.map(row => row.reduce((s3, v, c2) => s3 + v * ue[c2], 0));
    const [sx, sy, txy] = D.map(row => row[0] * eps[0] + row[1] * eps[1] + row[2] * eps[2]);
    const vm = Math.sqrt(sx * sx - sx * sy + sy * sy + 3 * txy * txy);
    for (const k of [p, q, s2]) { sum[k] += vm; cnt[k]++; }
  });
  return {pts, vm: Array.from(sum, (v, k) => (cnt[k] ? v / cnt[k] : 0)), cell: h, ok: res.ok, reactions};
}

// ---------------------------------------------------------------- the stool

/** 0.73 → "73%", 21.7 → "22×". */
export const fmtUtil = (u: number) => (u >= 10 ? `${Math.round(u)}×` : `${Math.round(u * 100)}%`);
/** "73% of its" or "22× its". */
const ofStrength = (u: number, whose: string) => (u >= 10 ? `${Math.round(u)}× ${whose}` : `${Math.round(u * 100)}% of ${whose}`);

const pct = (xs: number[], p = 0.98) => { if (!xs.length) return 0; const s2 = [...xs].sort((a, b) => a - b); return s2[Math.min(s2.length - 1, Math.floor(p * (s2.length - 1)))]; };

/** Total width of material across a part at height z. */
const widthAt = (r: Region, z: number) => stripIntervals(r, 0, z - 1, z + 1).reduce((s2, [a, b]) => s2 + (b - a), 0);

function hotspotsOf(part: number, pts: V2[], util: number[], mode: string, text: (u: number) => string, keep = 3): Hotspot[] {
  const order = util.map((u, k) => ({u, k})).filter(o => o.u > 0.35).sort((a, b) => b.u - a.u), out: Hotspot[] = [];
  for (const o of order) {
    if (out.length >= keep) break;
    if (out.some(h2 => Math.hypot(h2.at[0] - pts[o.k][0], h2.at[1] - pts[o.k][1]) < 40)) continue;
    // Report the area's level (its 90th percentile nearby), not a single staircase node.
    const near = util.filter((_, k) => Math.hypot(pts[k][0] - pts[o.k][0], pts[k][1] - pts[o.k][1]) < 18);
    const u = pct(near, 0.9);
    out.push({part, at: pts[o.k], util: u, mode, text: text(u)});
  }
  return out;
}

export interface StrengthOpts {weightN: number; grainFree?: boolean; cases?: LoadCase[]}

function usePly(tMm: number) {
  PLY6 = tMm < 9 ? PLY['6.5'] : PLY['12'];
  E_ALONG = PLY6.Em[0]; E_MEAN = (PLY6.Em[0] + PLY6.Em[1]) / 2;
  Object.assign(STRENGTH, {bendAlong: designStrength(PLY6, 'fm', 0), bendAcross: designStrength(PLY6, 'fm', 1), compAlong: designStrength(PLY6, 'fc', 0), compAcross: designStrength(PLY6, 'fc', 1), shear: designShear(PLY6)});
}

export function strength(b: Build, o: StrengthOpts): StrengthResult {
  if (b.parts.some(part => part.legPose)) throw new Error('The strength model does not yet cover asymmetrical leg layouts.');
  usePly(b.t);
  if (b.parts.some(part => part.connectorFrame)) throw new Error('The strength model does not yet cover custom connector bars.');
  const t0 = performance.now(), t = b.t, H = b.heightMm, under = H - t, W = o.weightN;
  const notes: string[] = [`An estimate with uncalibrated plywood strengths (${PLY6.label}, v1 design factors). Use it to compare designs and find weak spots, not as proof of safety.`];
  const seatPart = b.parts.find(p => p.role === 'seat');
  if (!seatPart) return {weightN: W, cases: [], worst: 0, worstCase: 'sit', notes, ms: 0};
  const seatMat = material(seatPart);
  const ups = b.parts.filter(p => p.role === 'leg' || p.role === 'stretcher');
  const legs = ups.filter(p => p.role === 'leg');
  const bendLeg = o.grainFree ? STRENGTH.bendAcross : STRENGTH.bendAlong, compLeg = o.grainFree ? STRENGTH.compAcross : STRENGTH.compAlong;
  const ELeg = o.grainFree ? PLY6.Em[1] : E_ALONG;
  // Where each upright's top edge meets the seat: that is where the seat is held up.
  const contact = new Map<number, [number, number][]>();
  for (const X of ups) contact.set(X.id, stripIntervals(X.body, 0, under - 1, under));
  const toWorld = (X: Part, u: number): V2 => (X.normal === 'x' ? [X.offset, u] : [u, X.offset]);
  const supports: SeatSupport[] = ups.filter(X => contact.get(X.id)!.length).map(X => ({part: X.id, test: ([x, y]: V2) => {
    const n = X.normal === 'x' ? x : y, u = X.normal === 'x' ? y : x;
    // One column of nodes along each top edge: the seat rests on the leg there, it is not clamped.
    return Math.abs(n - X.offset) <= 5 && contact.get(X.id)!.some(([a, c]) => u >= a - 3 && u <= c + 3);
  }}));
  const feetPts = b.feet.flatMap(([p, q]) => [p, q]);
  const hull = convexHull(feetPts.flatMap(p => [[p[0] - t / 2, p[1] - t / 2], [p[0] + t / 2, p[1] + t / 2]] as V2[]));
  const sc = centroid(b.seat);
  // The edge load goes where the seat reaches farthest past its supports.
  const supportPts = ups.flatMap(X => contact.get(X.id)!.flatMap(([a, c]) => [toWorld(X, a), toWorld(X, c), toWorld(X, (a + c) / 2)]));
  let edge: V2 = sc, far = -1;
  for (const l of b.seat) for (const q of l) { const d = Math.min(...supportPts.map(s2 => Math.hypot(q[0] - s2[0], q[1] - s2[1]))); if (d > far) { far = d; edge = q; } }
  const inward = (() => { const dx = sc[0] - edge[0], dy = sc[1] - edge[1], L = Math.hypot(dx, dy) || 1; return [edge[0] + (dx / L) * 80, edge[1] + (dy / L) * 80] as V2; })();

  const legHeat = (X: Part, extra: {pts: V2[]; util: number[]} | null, oop: ((q: V2) => number) | null, loads: PlaneLoad[], fixAt: (q: V2) => boolean) => {
    const sol = planeStress(material(X), t, fixAt, loads, 6, ELeg);
    const util = sol.vm.map((v, k) => Math.max(v / compLeg, oop ? oop(sol.pts[k]) : 0));
    return {sol, util, extra};
  };

  const cases: CaseResult[] = [];
  for (const id of o.cases ?? (['sit', 'edge', 'push'] as LoadCase[])) {
    const caseNotes: string[] = [];
    const load: SeatLoad = id === 'edge' ? {at: inward, radius: 80, N: W} : {at: sc, radius: 150, N: W};
    let tips = false;
    if (id === 'edge' && hull.length >= 3 && hullMargin(hull, inward) < 0) { tips = true; caseNotes.push('Sitting on that edge puts the weight outside the feet: the stool tips over before anything breaks.'); }
    const seat = seatGrillage(seatMat, t, supports, [load]);
    if (!seat.ok) caseNotes.push('The seat solve did not settle; the seat may be held on too few lines.');
    const heats: Heat[] = [{part: seatPart.id, cell: 10, pts: seat.pts, util: seat.util}];
    const hotspots: Hotspot[] = hotspotsOf(seatPart.id, seat.pts, seat.util, 'seat bending', u => `The seat bends to ${ofStrength(u, 'its')} strength here.`);
    if (tips) hotspots.unshift({part: seatPart.id, at: inward, util: 9.99, mode: 'tipping', text: 'Weight here tips the stool over.'});
    const perPart: CaseResult['perPart'] = [{part: seatPart.id, util: pct(seat.util), mode: 'seat bending'}];
    // Each upright's share of the seat's weight, and of a push.
    const Rby = new Map<number, {at: V2; R: number}[]>();
    for (const r of seat.reactions) Rby.set(r.part, [...(Rby.get(r.part) ?? []), r]);
    const pushes: ('x' | 'y' | null)[] = id === 'push' ? ['x', 'y'] : [null];
    const worstBy = new Map<number, {util: number[]; pts: V2[]; mode: string; hs: Hotspot[]}>();
    for (const dir of pushes) {
      const Hn = dir ? PUSH_SHARE * W : 0;
      const inPlane = dir ? ups.filter(X => X.normal !== dir && contact.get(X.id)!.length && (X.role === 'leg' || ups.some(L2 => L2.role === 'leg'))) : [];
      const inPlaneLegs = inPlane.filter(X => X.role === 'leg');
      const outLegs = dir && !inPlaneLegs.length ? legs.filter(X => X.normal === dir) : [];
      for (const X of ups) {
        const loads: PlaneLoad[] = [];
        const toU = ([x, y]: V2) => (X.normal === 'x' ? y : x);
        for (const r of Rby.get(X.id) ?? []) loads.push({at: [toU(r.at), under], F: [0, -r.R]});
        if (dir && inPlaneLegs.includes(X)) {
          const share = Hn / inPlaneLegs.length, c = contact.get(X.id)!, nPts = Math.max(1, c.length * 3);
          for (const [a, cEnd] of c) for (const fr of [0.2, 0.5, 0.8]) loads.push({at: [a + (cEnd - a) * fr, under], F: [share / nPts, 0]});
        }
        // Sideways bending of a leg pushed across its plane (out of plane): a cantilever from the seat or from a
        // stretcher that tabs into the seat, down to the floor.
        let oop: ((q: V2) => number) | null = null, lever = under;
        const str = ups.find(S => S.role === 'stretcher' && b.joints.some(j => j.a === S.id && j.b === X.id));
        const strTop = str ? contact.get(str.id)!.length > 0 : false;
        if (str && strTop) { const sb = bounds(str.body); lever = Math.min(under, (sb.lo[1] + under) / 2); }
        if (outLegs.includes(X)) {
          const share = Hn / outLegs.length, mat = material(X);
          oop = ([, z]) => { if (z > lever) return 0; const w = widthAt(mat, z); return w > 1 ? (6 * share * z) / (w * t * t) / bendLeg : 0; };
        }
        const fixAt = X.role === 'leg' ? ([, z]: V2) => z < 3.1
          : (q: V2) => b.joints.some(j => j.a === X.id && (j.kind === 'tenon' || j.kind === 'tusk') && Math.abs(q[0] - b.parts[j.b].offset) <= t / 2 + 3);
        if (X.role === 'stretcher' && !loads.length) continue;
        const r = legHeat(X, null, oop, loads, fixAt);
        if (!r.sol.ok) caseNotes.push(`${X.name}'s solve did not settle; it may be loose.`);
        const prev = worstBy.get(X.id);
        if (!prev || pct(r.util) > pct(prev.util)) {
          const mode = oop && Math.max(...r.sol.pts.map(q => oop!(q))) >= Math.max(...r.sol.vm) / compLeg ? 'sideways bending' : 'in-plane stress';
          const hs = hotspotsOf(X.id, r.sol.pts, r.util, mode, u => mode === 'sideways bending' ? `${X.name} bends sideways to ${ofStrength(u, 'its')} strength here when the stool is pushed across the legs.` : `${X.name} is stressed to ${ofStrength(u, 'its')} strength here.`);
          worstBy.set(X.id, {util: r.util, pts: r.sol.pts, mode, hs});
        }
        // Tabs into the seat carry the push in shear.
        if (dir && (inPlane.includes(X) || outLegs.includes(X))) {
          const tabs = stripIntervals(X.body, 0, under + 1, under + 2), wSum = tabs.reduce((s2, [a, c]) => s2 + (c - a), 0);
          const share = Hn / Math.max(1, inPlane.includes(X) ? inPlane.length : outLegs.length);
          if (wSum > 0) { const u = share / (STRENGTH.shear * t * wSum); if (u > 0.35) hotspots.push({part: X.id, at: [(tabs[0][0] + tabs[0][1]) / 2, under], util: u, mode: 'tab shear', text: `${X.name}'s tabs into the seat carry the push at ${ofStrength(u, 'their')} shear strength.`}); }
        }
      }
      // Tusk keys: a push across the legs pulls the stretcher's tenons through them.
      if (dir) for (const j of b.joints.filter(j2 => j2.kind === 'tusk')) {
        const S = b.parts[j.a], L2 = b.parts[j.b];
        if (L2.normal !== dir) continue;
        const T = Hn / 2;
        const u = Math.max(T / (STRENGTH.shear * 2 * t * (TUSK.hole - TUSK.taper)), T / (STRENGTH.shear * 2 * t * TUSK.beyond));
        if (u > 0.35) hotspots.push({part: S.id, at: [L2.offset, bounds(S.body).lo[1] + 20], util: u, mode: 'key shear', text: `The key and tenon end at ${L2.name} are at ${ofStrength(u, 'their')} shear strength under the push.`});
      }
    }
    for (const [pid, w] of worstBy) {
      heats.push({part: pid, cell: 6, pts: w.pts, util: w.util});
      hotspots.push(...w.hs);
      perPart.push({part: pid, util: pct(w.util), mode: w.mode});
    }
    // Buckling: each leg as a strut out of its plane, at its narrowest.
    for (const X of legs) {
      const P = (Rby.get(X.id) ?? []).reduce((s2, r) => s2 + r.R, 0);
      if (P <= 0) continue;
      const mat = material(X);
      let bmin = Infinity, zmin = under / 2;
      for (let k = 1; k < 20; k++) { const z = (under * k) / 20; const w = widthAt(mat, z); if (w > 1 && w < bmin) { bmin = w; zmin = z; } }
      const str = ups.find(S => S.role === 'stretcher' && b.joints.some(j => j.a === S.id && j.b === X.id));
      let Lb = under;
      if (str) { const sb = bounds(str.body); const zm = (sb.lo[1] + Math.min(sb.hi[1], under)) / 2; Lb = Math.max(zm, under - zm); }
      const Pcr = (Math.PI ** 2 * ELeg * (bmin * t ** 3) / 12) / (Lb * Lb), u = (2 * P) / Pcr;
      const at: V2 = [(() => { const iv = stripIntervals(mat, 0, zmin - 1, zmin + 1); return iv.length ? (iv[0][0] + iv[iv.length - 1][1]) / 2 : 0; })(), zmin];
      if (u > 0.35) hotspots.push({part: X.id, at, util: u, mode: 'buckling', text: `${X.name} carries ${P.toFixed(0)} N; at its narrowest (${(bmin / 25.4).toFixed(1)} in) it is at ${ofStrength(u, 'its')} buckling load, with a safety factor of 2.`});
      const pp = perPart.find(p => p.part === X.id);
      if (pp && u > pp.util) { pp.util = u; pp.mode = 'buckling'; }
    }
    hotspots.sort((a, c) => c.util - a.util);
    const worst = Math.max(0, ...perPart.map(p => p.util), ...hotspots.map(h2 => h2.util));
    cases.push({id, label: CASE_LABEL[id], heats, hotspots, perPart, worst, tips, notes: caseNotes});
  }
  const wc = cases.reduce((a, c) => (c.worst > a.worst ? c : a), cases[0]);
  return {weightN: W, cases, worst: wc?.worst ?? 0, worstCase: wc?.id ?? 'sit', notes, ms: performance.now() - t0};
}

/** Bands for showing utilisation: what the colour means. */
export function band(u: number): 'low' | 'moderate' | 'high' | 'over' {
  return u < 0.5 ? 'low' : u < 0.8 ? 'moderate' : u <= 1 ? 'high' : 'over';
}
