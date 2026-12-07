/**
 * A simple strength solver for a v2 stool: where it is stressed under a seated person, as a share of what the stock
 * can take (utilisation: 1 = at the design strength). Uncalibrated: an estimate to compare designs and find weak
 * spots, never a certificate. The stock (plywood of the measured thickness, or a hardwood species) comes from
 * materials.ts, with strengths along and across its grain.
 *
 * Loads: a person sitting at the middle of the seat, and the same person pushed sideways at seat height (along each
 * axis of the stool; tipping is checked both ways along each).
 *
 *   seat      a grid of small beams (bending and twisting, stiffer along the grain for solid wood) resting on the
 *             uprights' top edges. It presses down on them but cannot pull them up: supports that would pull are let
 *             go and the seat solved again. Its support forces load the uprights, spread along each top edge.
 *   in-plane  each upright on a triangle mesh (plane stress, stiffer along its grain), fixed at its feet (a crossbar
 *             at its tenons), checked against strengths along and across its grain and in shear (Tsai–Hill).
 *   sway      a push across a leg's plane bends it sideways as a frame member, held rigidly at the seat tabs. A
 *             crossbar tenoned between the legs holds it at the crossbar, so the leg below the crossbar bends as a
 *             cantilever and the part above in double curvature. The bending adds to the in-plane stress.
 *   joints    the seat tabs carry that sideways moment into the seat (bending at the tab root) and the push in shear;
 *             the crossbar joints carry the frame's moment (keyed: key and tenon end in shear; flush: the tenon's
 *             edges bearing in the mortise, which is weak).
 *   buckling  each leg as an Euler strut out of its plane at its narrowest, over a length that matches how far the
 *             stool can sway that way, carrying its share of the weight plus the push's overturning load.
 *   tipping   the push at seat height against the sitter's weight, about the edge of the feet.
 */
import type {V2} from '../slots/math.js';
import {GAMMA_BUCKLING} from '../flatpack/machine.js';
import {bounds, components, contains, stripIntervals, type Region} from '../flatpack/region.js';
import {centroid, convexHull, hullMargin, IN, legLocal, material, TUSK, type Build, type Part} from './engine.js';
import {plywoodStock, type Stock} from './materials.js';

export type LoadCase = 'sit' | 'push';
export const CASE_LABEL: Record<LoadCase, string> = {sit: 'Sitting', push: 'Sitting, pushed sideways'};
/** Cell centres (part-local mm) with a utilisation each. */
export interface Heat {part: number; cell: number; pts: V2[]; util: number[]}
export interface Hotspot {part: number; at: V2; util: number; mode: string; text: string}
export interface CaseResult {id: LoadCase; label: string; heats: Heat[]; hotspots: Hotspot[]; perPart: {part: number; util: number; mode: string}[]; worst: number; tips: boolean; notes: string[]}
export interface StrengthResult {
  seatAndLegsOnly?: boolean;
  weightN: number; cases: CaseResult[]; worst: number; worstCase: LoadCase; notes: string[]; ms: number;
  /** The stock the figures are for. */
  stock: string;
  /** Why the stool could not be checked (a part in pieces, or too thin for the mesh); cases is then empty. */
  blocked?: string;
}

/** Sideways push with a seated person, as a share of their weight (about EN 12520's 300 N for 110 kg). */
export const PUSH_SHARE = 0.28;
/** Seat load: the sitter's weight over a circle this wide (radius, mm) at the seat's middle. */
export const SIT_RADIUS = 150;

const PLY65 = plywoodStock(6.5);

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
export interface SeatSupport {part: number; test: (q: V2) => boolean}
/** Plate stiffness (MPa) and design bending strength (MPa) for beams along x and along y. */
export interface SeatMat {Ex: number; Ey: number; G: number; fx: number; fy: number}
export interface SeatSolve {pts: V2[]; util: number[]; sigma: number[]; reactions: {part: number; at: V2; R: number}[]; ok: boolean; total: number; released: number;
  /** Resting only, the plate would turn off its supports (the load is past them). */
  tipsOff: boolean}

const SEAT_DEFAULT: SeatMat = {Ex: (PLY65.Em[0] + PLY65.Em[1]) / 2, Ey: (PLY65.Em[0] + PLY65.Em[1]) / 2, G: PLY65.G, fx: PLY65.bend[1], fy: PLY65.bend[1]};

/**
 * A plate of thickness t over region r (mm), as a grid of beams h apart, resting on `supports` under `loads`.
 * pressOnly: a support may push up but not pull down; those that would pull are let go and the plate solved again
 * (and let-go nodes that would sink into their support are taken back).
 */
export function seatGrillage(r: Region, t: number, supports: SeatSupport[], loads: SeatLoad[], h = 10, mat: SeatMat = SEAT_DEFAULT, pressOnly = true): SeatSolve {
  // Nodes at cell centres, so none sits exactly on the outline.
  const b = bounds(r), nx = Math.max(1, Math.round((b.hi[0] - b.lo[0]) / h)), ny = Math.max(1, Math.round((b.hi[1] - b.lo[1]) / h));
  const x0 = (b.lo[0] + b.hi[0]) / 2 - ((nx - 1) * h) / 2, y0 = (b.lo[1] + b.hi[1]) / 2 - ((ny - 1) * h) / 2;
  const id = new Int32Array(nx * ny).fill(-1), pts: V2[] = [];
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { const q: V2 = [x0 + i * h, y0 + j * h]; if (contains(r, q)) { id[j * nx + i] = pts.length; pts.push(q); } }
  const n = pts.length, K = new Sparse(3 * n), L = h;
  const kbOf = (E: number) => { const EI = (E * h * t ** 3) / 12; return [[12, 6 * L, -12, 6 * L], [6 * L, 4 * L * L, -6 * L, 2 * L * L], [-12, -6 * L, 12, -6 * L], [6 * L, 2 * L * L, -6 * L, 4 * L * L]].map(row => row.map(v => (v * EI) / L ** 3)); };
  const kbs = [kbOf(mat.Ex), kbOf(mat.Ey)], fAllow = [mat.fx, mat.fy], GJ = (mat.G * h * t ** 3) / 6;
  const beams: {a: number; c: number; dir: 0 | 1}[] = [];
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const a = id[j * nx + i]; if (a < 0) continue;
    for (const [di, dj, dir] of [[1, 0, 0], [0, 1, 1]] as const) {
      if (i + di >= nx || j + dj >= ny) continue;
      const c = id[(j + dj) * nx + i + di]; if (c < 0) continue;
      if (!contains(r, [x0 + (i + di / 2) * h, y0 + (j + dj / 2) * h])) continue;
      beams.push({a, c, dir});
      // DOFs per node: w, ∂w/∂x, ∂w/∂y. Along x: bending on (w, ∂w/∂x), torsion on ∂w/∂y; along y the other way.
      const dofs = [3 * a, 3 * a + 1 + dir, 3 * c, 3 * c + 1 + dir], kb = kbs[dir];
      for (let p = 0; p < 4; p++) for (let q = 0; q < 4; q++) K.add(dofs[p], dofs[q], kb[p][q]);
      const ta = 3 * a + 2 - dir, tc = 3 * c + 2 - dir, g = GJ / L;
      K.add(ta, ta, g); K.add(tc, tc, g); K.add(ta, tc, -g); K.add(tc, ta, -g);
    }
  }
  const owner = new Int32Array(n).fill(-1);
  for (let k = 0; k < n; k++) for (const s of supports) if (s.test(pts[k])) { owner[k] = s.part; break; }
  // Nodes no beam reaches cannot move the solve; hold them.
  const used = new Uint8Array(n); for (const bm of beams) { used[bm.a] = 1; used[bm.c] = 1; }
  const f = new Float64Array(3 * n);
  let total = 0;
  for (const ld of loads) {
    const near = pts.map((q, k) => ({k, d: Math.hypot(q[0] - ld.at[0], q[1] - ld.at[1])}));
    let inside = near.filter(o => o.d <= ld.radius && used[o.k] && owner[o.k] < 0);
    if (!inside.length) inside = near.filter(o => used[o.k]).sort((p, q) => p.d - q.d).slice(0, 1);
    for (const o of inside) f[3 * o.k] -= ld.N / inside.length;
    total += ld.N;
  }
  const A = K.csr(), active = new Uint8Array(n);
  for (let k = 0; k < n; k++) if (owner[k] >= 0 && used[k]) active[k] = 1;
  let res: ReturnType<typeof solve> = {x: new Float64Array(3 * n), ok: false, it: 0}, Ku = new Float64Array(3 * n), released = 0;
  for (let round = 0; round < 16; round++) {
    const fixed = new Uint8Array(3 * n);
    for (let k = 0; k < n; k++) { if (!used[k]) fixed[3 * k] = fixed[3 * k + 1] = fixed[3 * k + 2] = 1; else if (active[k]) fixed[3 * k] = 1; }
    res = solve(A, f, fixed); mul(A, res.x, Ku);
    if (!pressOnly) break;
    let changed = false;
    for (let k = 0; k < n; k++) {
      if (owner[k] < 0 || !used[k]) continue;
      if (active[k] && Ku[3 * k] - f[3 * k] < -1e-6 * total) { active[k] = 0; changed = true; }
      else if (!active[k] && res.x[3 * k] < -1e-7) { active[k] = 1; changed = true; }
    }
    if (!changed) break;
    if (!active.some(v => v)) break;
  }
  // Pressing only, the plate can be left free to turn (the load is past every support it still rests on): it would
  // tip off. Report that, with the two-way answer's numbers so nothing downstream sees nonsense.
  let tipsOff = false;
  if (pressOnly && !res.ok) {
    tipsOff = true;
    const fixed = new Uint8Array(3 * n);
    for (let k = 0; k < n; k++) { if (!used[k]) fixed[3 * k] = fixed[3 * k + 1] = fixed[3 * k + 2] = 1; else if (owner[k] >= 0) { fixed[3 * k] = 1; active[k] = 1; } }
    res = solve(A, f, fixed); mul(A, res.x, Ku);
  }
  const u = res.x;
  const reactions: SeatSolve['reactions'] = [];
  for (let k = 0; k < n; k++) if (owner[k] >= 0) { if (!active[k]) { released++; continue; } const R = Ku[3 * k] - f[3 * k]; if (Math.abs(R) > 1e-9) reactions.push({part: owner[k], at: pts[k], R}); }
  const sigma = new Array(n).fill(0), util = new Array(n).fill(0);
  const Wb = (h * t * t) / 6;
  for (const bm of beams) {
    const dofs = [3 * bm.a, 3 * bm.a + 1 + bm.dir, 3 * bm.c, 3 * bm.c + 1 + bm.dir], kb = kbs[bm.dir];
    const ue = dofs.map(d2 => u[d2]);
    const m1 = Math.abs(kb[1].reduce((s2, v, q) => s2 + v * ue[q], 0)) / Wb, m2 = Math.abs(kb[3].reduce((s2, v, q) => s2 + v * ue[q], 0)) / Wb;
    sigma[bm.a] = Math.max(sigma[bm.a], m1); sigma[bm.c] = Math.max(sigma[bm.c], m2);
    util[bm.a] = Math.max(util[bm.a], m1 / fAllow[bm.dir]); util[bm.c] = Math.max(util[bm.c], m2 / fAllow[bm.dir]);
  }
  return {pts, sigma, util, reactions, ok: res.ok && !tipsOff && active.some(v => v), total, released, tipsOff};
}

// ---------------------------------------------------------------- uprights: plane stress

/** A load at a point; with `spread`, shared (tapering) over the free nodes within that distance along the same row. */
export interface PlaneLoad {at: V2; F: V2; spread?: number}
/** In-plane stiffness along (E1) and across (E2) the grain, which runs along local axis `grain`. */
export interface PlaneMat {E1: number; E2: number; G: number; nu: number; grain: 0 | 1}
export interface PlaneSolve {
  pts: V2[]; vm: number[];
  /** Node stresses in the grain's axes: along, across, shear (MPa). */
  sig: [number, number, number][];
  cell: number; ok: boolean; reactions: V2;
  /** Separate pieces of the mesh: more than one means a neck thinner than the grid. */
  pieces: number;
}

/** Plane stress on a grid of triangles h apart over region r (mm, thickness t), fixed where `fix` says, loaded by `loads`. */
export function planeStress(r: Region, t: number, fix: (q: V2) => boolean, loads: PlaneLoad[], h = 6, E: number | PlaneMat = PLY65.Ein[0]): PlaneSolve {
  const m: PlaneMat = typeof E === 'number' ? {E1: E, E2: E, G: E / (2 * 1.25), nu: 0.25, grain: 1} : E;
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
  // Orthotropic plane stress in local axes (u, z): x is along the grain when grain = 0.
  const [Ex, Ey, nxy] = m.grain === 0 ? [m.E1, m.E2, m.nu] : [m.E2, m.E1, (m.nu * m.E2) / m.E1];
  const nyx = (nxy * Ey) / Ex, den = 1 - nxy * nyx;
  const D = [[Ex / den, (nyx * Ex) / den, 0], [(nxy * Ey) / den, Ey / den, 0], [0, 0, m.G]];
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
  // Pieces of the mesh (union–find over triangles).
  const parent = Int32Array.from({length: n}, (_, k) => k);
  const root = (k: number): number => { while (parent[k] !== k) { parent[k] = parent[parent[k]]; k = parent[k]; } return k; };
  for (const [p, q, s2] of tris) { const a = root(p); parent[root(q)] = a; parent[root(s2)] = a; }
  const roots = new Set<number>(); for (let k = 0; k < n; k++) roots.add(root(k));
  const fixed = new Uint8Array(2 * n);
  for (let k = 0; k < n; k++) if (fix(pts[k])) fixed[2 * k] = fixed[2 * k + 1] = 1;
  const f = new Float64Array(2 * n);
  for (const ld of loads) {
    let share: {k: number; w: number}[] = [];
    if (ld.spread) {
      for (let k = 0; k < n; k++) {
        if (fixed[2 * k] || Math.abs(pts[k][1] - ld.at[1]) > 0.75 * h) continue;
        const dx = Math.abs(pts[k][0] - ld.at[0]);
        if (dx < ld.spread) share.push({k, w: 1 - dx / ld.spread});
      }
    }
    if (!share.length) {
      let best = -1, bd = Infinity;
      for (let k = 0; k < n; k++) { if (fixed[2 * k]) continue; const d = Math.hypot(pts[k][0] - ld.at[0], pts[k][1] - ld.at[1]); if (d < bd) { bd = d; best = k; } }
      if (best >= 0) share = [{k: best, w: 1}];
    }
    const sw = share.reduce((s3, o) => s3 + o.w, 0);
    for (const o of share) { f[2 * o.k] += (ld.F[0] * o.w) / sw; f[2 * o.k + 1] += (ld.F[1] * o.w) / sw; }
  }
  const A = K.csr(), res = solve(A, f, fixed);
  const Ku = new Float64Array(2 * n); mul(A, res.x, Ku);
  const reactions: V2 = [0, 0];
  for (let k = 0; k < n; k++) if (fixed[2 * k]) { reactions[0] += Ku[2 * k] - f[2 * k]; reactions[1] += Ku[2 * k + 1] - f[2 * k + 1]; }
  const sum = new Float64Array(n), cnt = new Float64Array(n), sx = new Float64Array(n), sy = new Float64Array(n), txy = new Float64Array(n);
  tris.forEach(([p, q, s2], e) => {
    const ue = [2 * p, 2 * p + 1, 2 * q, 2 * q + 1, 2 * s2, 2 * s2 + 1].map(d2 => res.x[d2]), B = Bs[e];
    const eps = B.map(row => row.reduce((s3, v, c2) => s3 + v * ue[c2], 0));
    const [a, c, d] = D.map(row => row[0] * eps[0] + row[1] * eps[1] + row[2] * eps[2]);
    const vm = Math.sqrt(a * a - a * c + c * c + 3 * d * d);
    for (const k of [p, q, s2]) { sum[k] += vm; cnt[k]++; sx[k] += a; sy[k] += c; txy[k] += d; }
  });
  const sig = Array.from({length: n}, (_, k): [number, number, number] => {
    const c = cnt[k] || 1, a = sx[k] / c, s = sy[k] / c, d = txy[k] / c;
    return m.grain === 0 ? [a, s, d] : [s, a, d];
  });
  return {pts, vm: Array.from(sum, (v, k) => (cnt[k] ? v / cnt[k] : 0)), sig, cell: h, ok: res.ok, reactions, pieces: roots.size};
}

// ---------------------------------------------------------------- the stool

/** 0.73 → "73%", 21.7 → "22×". */
export const fmtUtil = (u: number) => (u >= 10 ? `${Math.round(u)}×` : `${Math.round(u * 100)}%`);
/** "73% of its" or "22× its". */
const ofStrength = (u: number, whose: string) => (u >= 10 ? `${Math.round(u)}× ${whose}` : `${Math.round(u * 100)}% of ${whose}`);
const pct = (xs: number[], p = 0.98) => { if (!xs.length) return 0; const s2 = [...xs].sort((a, b) => a - b); return s2[Math.min(s2.length - 1, Math.floor(p * (s2.length - 1)))]; };
const inches = (mm: number) => `${(mm / IN).toFixed(1)} in`;
const names = (ps: Part[]) => (ps.length === 1 ? ps[0].name : `${ps.slice(0, -1).map(p => p.name).join(', ')} and ${ps[ps.length - 1].name}`);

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

export interface StrengthOpts {
  weightN: number;
  /** The stock (materials.ts stockOf). Plywood of the build's thickness when unset. */
  stock?: Stock;
  /** Parts cut with their grain turned across (the nest could only fit them that way). */
  across?: number[];
  /** Older callers: every upright cut across its grain. */
  grainFree?: boolean;
  cases?: LoadCase[];
  /** Grid spacing, mm (seat grid and upright mesh), for checking mesh sensitivity. */
  mesh?: {seat?: number; plane?: number};
}

export function strength(b: Build, o: StrengthOpts): StrengthResult {
  const posed = b.parts.some(part => part.legPose);
  const seatAndLegsOnly = !!b.crossbarPreview || b.parts.some(part => part.role === 'stretcher' && part.connectorFrame);
  const t0 = performance.now(), t = b.t, H = b.heightMm, under = H - t, W = o.weightN;
  const stock = o.stock ?? plywoodStock(t);
  const notes: string[] = [`An estimate with uncalibrated strengths (${stock.label}, v1 design factors). Use it to compare designs and find weak spots, not as proof of safety.`];
  if (posed) notes.push('For hand-placed legs, each leg is checked against the whole sideways push independently. The estimate gives no bracing credit to leg-to-leg joints and does not rate those joints.');
  const result = (extra: Partial<StrengthResult>): StrengthResult => ({weightN: W, ...(seatAndLegsOnly ? {seatAndLegsOnly: true} : {}), cases: [], worst: 0, worstCase: 'sit', notes, ms: performance.now() - t0, stock: stock.label, ...extra});
  const seatPart = b.parts.find(p => p.role === 'seat');
  if (!seatPart) return result({});
  // Keep the cut legs, including their mortises, and omit the custom bar from every load path.
  const ups = b.parts.filter(p => p.role === 'leg' || (p.role === 'stretcher' && !seatAndLegsOnly));
  const legs = ups.filter(p => p.role === 'leg');
  const split = [seatPart, ...ups].filter(p => components(material(p)).length > 1);
  if (split.length) return result({blocked: `${names(split)} ${split.length === 1 ? 'comes' : 'come'} apart in pieces when cut, so the stool cannot be checked. Fix that on the Design step.`});

  // Grain: which way each part's face grain runs (local axis), after any turn the nest needed.
  const turnedSet = new Set(o.across ?? []);
  if (o.grainFree) for (const X of ups) turnedSet.add(X.id);
  const axis = (p: Part): 0 | 1 | 'any' => (p.grain === 'any' ? 'any' : turnedSet.has(p.id) ? ((1 - p.grain) as 0 | 1) : p.grain);
  /** Index into [along, across] for stress running up an upright (local z). */
  const vert = (X: Part): 0 | 1 => (axis(X) === 0 ? 1 : 0);
  const turned = b.parts.filter(p => turnedSet.has(p.id) && p.grain !== 'any' && (p.role === 'leg' || p.role === 'seat' || (p.role === 'stretcher' && !seatAndLegsOnly)));
  if (turned.length) notes.push(`${names(turned)} ${turned.length === 1 ? 'is' : 'are'} cut with the grain turned across (the only way the parts fit the sheets), which makes ${turned.length === 1 ? 'it' : 'them'} weaker.`);
  const tsaiHill = ([s1, s2, s12]: [number, number, number]) => {
    const F1 = s1 >= 0 ? stock.tens[0] : stock.comp[0], F2 = s2 >= 0 ? stock.tens[1] : stock.comp[1];
    return Math.sqrt(Math.max(0, (s1 / F1) ** 2 - (s1 * s2) / (F1 * F1) + (s2 / F2) ** 2 + (s12 / stock.shear) ** 2));
  };

  // Where each upright's top edge meets the seat: that is where the seat rests.
  const contact = new Map<number, [number, number][]>();
  for (const X of ups) contact.set(X.id, stripIntervals(X.body, 0, under - 1, under));
  const touches = (X: Part) => contact.get(X.id)!.length > 0;
  const hSeat = o.mesh?.seat ?? 10, hPlane = o.mesh?.plane ?? 6;
  // One row of seat nodes along each top edge (the row nearest its mid-plane): two rows would clamp the seat there.
  const supports: SeatSupport[] = ups.filter(touches).map(X => ({part: X.id, test: ([x, y]: V2) => {
    const [u, d] = X.legPose ? legLocal(X.legPose, [x, y]) : X.normal === 'x' ? [y, x - X.offset] : [x, y - X.offset];
    return d > -hSeat / 2 && d <= hSeat / 2 && contact.get(X.id)!.some(([a, c]) => u >= a - 3 && u <= c + 3);
  }}));
  const sa = axis(seatPart);
  const seatMat: SeatMat = sa === 'any'
    ? {Ex: (stock.Em[0] + stock.Em[1]) / 2, Ey: (stock.Em[0] + stock.Em[1]) / 2, G: stock.G, fx: Math.min(...stock.bend), fy: Math.min(...stock.bend)}
    : {Ex: stock.Em[sa], Ey: stock.Em[1 - sa], G: stock.G, fx: stock.bend[sa], fy: stock.bend[1 - sa]};
  const sc = centroid(b.seat);
  const seat = seatGrillage(material(seatPart), t, supports, [{at: sc, radius: SIT_RADIUS, N: W}], hSeat, seatMat);
  const seatNotes: string[] = [];
  if (seat.tipsOff) seatNotes.push('The sitter is past the edges the seat rests on, so the seat would tip off them: move the legs under the middle of the seat.');
  else if (!seat.ok) seatNotes.push('The seat solve did not settle; the seat may rest on too few edges.');
  const Rby = new Map<number, {at: V2; R: number}[]>();
  for (const r of seat.reactions) Rby.set(r.part, [...(Rby.get(r.part) ?? []), r]);
  const carried = (X: Part) => (Rby.get(X.id) ?? []).reduce((s2, r) => s2 + r.R, 0);
  for (const X of legs) if (touches(X) && carried(X) <= 1e-6 * W) seatNotes.push(`The seat lifts off ${X.name}: it carries none of the sitter's weight.`);

  // Footprint, for tipping: each foot is a strip as thick as the stock.
  const footPts = b.feet.flatMap(([p, q]): V2[] => {
    const length = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (!length) return [];
    const nx = (q[1] - p[1]) * t / (2 * length), ny = (p[0] - q[0]) * t / (2 * length);
    return [[p[0] - nx, p[1] - ny], [p[0] + nx, p[1] + ny], [q[0] - nx, q[1] - ny], [q[0] + nx, q[1] + ny]];
  });
  const hull = convexHull(footPts);
  /** How far from the seat's middle the footprint reaches in direction d (0 if the middle is outside it). */
  const reach = (d: V2) => {
    let best = Infinity;
    for (let i = 0; i < hull.length; i++) {
      const a = hull[i], c = hull[(i + 1) % hull.length], ex = c[0] - a[0], ey = c[1] - a[1];
      const den = d[0] * ey - d[1] * ex; if (Math.abs(den) < 1e-12) continue;
      const s = ((a[0] - sc[0]) * ey - (a[1] - sc[1]) * ex) / den, u = ((a[0] - sc[0]) * d[1] - (a[1] - sc[1]) * d[0]) / den;
      if (s >= 0 && u >= -1e-9 && u <= 1 + 1e-9) best = Math.min(best, s);
    }
    return Number.isFinite(best) ? best : 0;
  };

  // Per upright: its material, mesh stiffness, fixings, seat loads, tabs and crossbar.
  const meshMat = (X: Part): PlaneMat => ({E1: stock.Ein[0], E2: stock.Ein[1], G: stock.G, nu: stock.nu, grain: axis(X) === 0 ? 0 : 1});
  const spread = Math.max(20, 2 * t);
  const info = new Map(ups.map(X => {
    const mat = material(X);
    const toU = ([x, y]: V2) => X.legPose ? legLocal(X.legPose, [x, y])[0] : X.normal === 'x' ? y : x;
    const seatLoads: PlaneLoad[] = (Rby.get(X.id) ?? []).map(r => ({at: [toU(r.at), under] as V2, F: [0, -r.R] as V2, spread}));
    const tabs = stripIntervals(X.body, 0, under + 1, under + 2), wTabs = tabs.reduce((s2, [a, c]) => s2 + (c - a), 0);
    const str = X.role === 'leg' ? ups.find(S => S.role === 'stretcher' && b.joints.some(j => j.a === S.id && j.b === X.id && (j.kind === 'tenon' || j.kind === 'tusk'))) : undefined;
    const sb = str ? bounds(str.body) : null;
    const frame = str && sb ? {str, zb: Math.max(0, sb.lo[1]), zt: Math.min(under, sb.hi[1]), top: touches(str), keyed: b.joints.some(j => j.a === str.id && j.b === X.id && j.kind === 'tusk')} : null;
    const fixAt = X.role === 'leg' ? ([, z]: V2) => z < 3.1
      : (q: V2) => b.joints.some(j => j.a === X.id && (j.kind === 'tenon' || j.kind === 'tusk') && Math.abs(q[0] - b.parts[j.b].offset) <= t / 2 + 3);
    const widths = new Map<number, number>();
    const w = (z: number) => { const key = Math.round(z * 10); let v = widths.get(key); if (v === undefined) { v = widthAt(mat, z); widths.set(key, v); } return v; };
    return [X.id, {mat, seatLoads, tabs, wTabs, frame, fixAt, w}] as const;
  }));
  /** Bending moment per unit push share up a leg pushed across its plane (mm), and at the seat tabs and crossbar joint. */
  const swayArm = (X: Part) => {
    const fr = info.get(X.id)!.frame;
    if (!fr) return {at: (z: number) => Math.min(z, under), top: under, joint: 0};
    const {zb, zt, top} = fr, Lu = under - zt;
    const at = (z: number) => {
      if (z <= zb) return z;
      if (z <= zt) return top ? zb * (zt - z) / Math.max(1, zt - zb) : zb + ((Lu / 2 - zb) * (z - zb)) / Math.max(1, zt - zb);
      return top ? 0 : Math.abs(z - (zt + under) / 2);
    };
    return {at, top: top ? 0 : Lu / 2, joint: zb + (top ? 0 : Lu / 2)};
  };
  /** Moment a crossbar joint can hold (N·mm). Keyed: key or tenon end in shear, over the shoulders' lever. Flush: the tenon's
   * edges bearing on the mortise across the leg's thickness, with nothing holding the shoulders on (an estimate: f·t³/5). */
  const jointCapacity = (X: Part) => {
    const fr = info.get(X.id)!.frame!, depth = fr.zt - fr.zb, sh = Math.max(6, 0.2 * depth);
    if (!fr.keyed) return (Math.min(stock.comp[vert(fr.str)], stock.comp[vert(X)]) * t ** 3) / 5;
    const sb = bounds(fr.str.body), side = X.offset > (sb.lo[0] + sb.hi[0]) / 2 ? 1 : -1;
    const slot = fr.str.cuts.map(c => bounds(c)).filter(c => (side > 0 ? c.lo[0] > X.offset : c.hi[0] < X.offset)).sort((p, q) => Math.abs((p.lo[0] + p.hi[0]) / 2 - X.offset) - Math.abs((q.lo[0] + q.hi[0]) / 2 - X.offset))[0];
    const hole = slot ? slot.hi[0] - slot.lo[0] : TUSK.hole, beyond = slot ? (side > 0 ? sb.hi[0] - slot.hi[0] : slot.lo[0] - sb.lo[0]) : TUSK.beyond;
    const F = Math.min(2 * t * Math.max(1, hole - TUSK.taper) * stock.shear, 2 * t * Math.max(1, beyond) * stock.shear);
    return F * Math.max(5, depth / 2 - sh / 2);
  };
  // Buckling: braced against swaying out of a leg's plane when another leg stands across that plane under the seat.
  const buckle = (X: Part, P: number): {u: number; at: V2; bmin: number} => {
    const {mat, frame, w} = info.get(X.id)!;
    let bmin = Infinity, zmin = under / 2;
    for (let k = 1; k < 20; k++) { const z = (under * k) / 20, wz = w(z); if (wz > 1 && wz < bmin) { bmin = wz; zmin = z; } }
    const braced = !X.legPose && legs.some(Y => Y.normal !== X.normal && touches(Y));
    let Le: number;
    if (braced) Le = frame ? Math.max((frame.zb + frame.zt) / 2, under - (frame.zb + frame.zt) / 2) : under;
    else Le = frame ? (frame.top ? 2 * frame.zb : Math.max(2 * frame.zb, under - frame.zt)) : 2 * under;
    const Pcr = (Math.PI ** 2 * stock.Em[vert(X)] * (bmin * t ** 3) / 12) / (Le * Le);
    const iv = stripIntervals(mat, 0, zmin - 1, zmin + 1);
    return {u: (GAMMA_BUCKLING * P) / Pcr, at: [iv.length ? (iv[0][0] + iv[iv.length - 1][1]) / 2 : 0, zmin], bmin};
  };

  const cases: CaseResult[] = [];
  for (const id of o.cases ?? (['sit', 'push'] as LoadCase[])) {
    const caseNotes = [...seatNotes];
    const heats: Heat[] = [{part: seatPart.id, cell: hSeat, pts: seat.pts, util: seat.util}];
    const seatAlong = sa === 'any' ? '' : ' (with its grain)';
    const hotspots: Hotspot[] = hotspotsOf(seatPart.id, seat.pts, seat.util, 'seat bending', u => `The seat bends to ${ofStrength(u, 'its')} strength here${seatAlong}.`);
    const perPart: CaseResult['perPart'] = [{part: seatPart.id, util: pct(seat.util), mode: 'seat bending'}];
    let tips = false;
    const extraP = new Map<number, number>();
    if (id === 'push') {
      // Tipping: the push at seat height against the weight, about the footprint's edge, each way along each axis.
      const Hlb = Math.round((PUSH_SHARE * W) / 4.44822), need = PUSH_SHARE * H, inside = hull.length >= 3 && hullMargin(hull, sc) > 0;
      if (posed) {
        const margin = inside ? hullMargin(hull, sc) : 0;
        const ratio = margin > 0 ? need / margin : 99;
        tips = ratio > 1;
        if (ratio > 0.35) hotspots.push({part: seatPart.id, at: sc, util: ratio, mode: 'tipping',
          text: `In the least stable direction the footprint reaches ${inches(margin)} from the seat’s middle. A ${Hlb} lb push at seat height needs ${inches(need)}.`});
      } else for (const ways of [[[1, 0, 'right'], [-1, 0, 'left']], [[0, 1, 'back'], [0, -1, 'front']]] as const) {
        const [dx, dy, way, d, ratio] = ways.map(([x, y, wy]) => { const d = inside ? reach([x, y]) : 0; return [x, y, wy, d, d > 0 ? need / d : 99] as const; }).sort((p, q) => q[4] - p[4])[0];
        if (ratio > 1) tips = true;
        if (ratio <= 0.35) continue;
        hotspots.push({part: seatPart.id, at: [sc[0] + dx * d, sc[1] + dy * d], util: ratio, mode: 'tipping',
          text: ratio > 1 ? `Pushed toward the ${way} (${Hlb} lb at the seat), the stool tips over: its feet reach ${inches(d)} from the seat's middle that way and need ${inches(need)}.`
            : `Pushed toward the ${way}, it is at ${Math.round(ratio * 100)}% of tipping: its feet reach ${inches(d)} from the seat's middle that way, and ${inches(need)} is the limit.`});
      }
    }
    const pushes: ('x' | 'y' | null)[] = id === 'push' ? (posed ? ['x', 'x', 'y', 'y'] : ['x', 'y']) : [null];
    const worstBy = new Map<number, {util: number[]; pts: V2[]; mode: string; hs: Hotspot[]}>();
    const joints = new Map<number, {u: number; legs: Part[]; keyed: boolean; at: V2}>();
    for (const [index, dir] of pushes.entries()) {
      const Hn = dir ? PUSH_SHARE * W : 0;
      const inPlane = dir && !posed ? ups.filter(X => X.normal !== dir && touches(X)) : [];
      const inPlaneLegs = inPlane.filter(X => X.role === 'leg');
      const outLegs = dir && !posed && !inPlaneLegs.length ? legs.filter(X => X.normal === dir) : [];
      // The push turns the stool over the floor; legs standing across it take that as extra up-and-down load
      // (the seat being stiff), each the worst of the two ways.
      const dP = new Map<number, number>();
      if (outLegs.length > 1) {
        const mean = outLegs.reduce((s2, X) => s2 + X.offset, 0) / outLegs.length, S2 = outLegs.reduce((s2, X) => s2 + (X.offset - mean) ** 2, 0);
        if (S2 > 1) for (const X of outLegs) { const v = Math.abs((Hn * under * (X.offset - mean)) / S2); dP.set(X.id, v); extraP.set(X.id, Math.max(extraP.get(X.id) ?? 0, v)); }
      }
      for (const X of ups) {
        const I = info.get(X.id)!, c = contact.get(X.id)!;
        const loads: PlaneLoad[] = [...I.seatLoads];
        const pts3 = c.flatMap(([a, e]) => [0.2, 0.5, 0.8].map(fr => a + (e - a) * fr));
        const extra = dP.get(X.id) ?? 0;
        if (extra && pts3.length) for (const u of pts3) loads.push({at: [u, under], F: [0, -extra / pts3.length], spread});
        const along = dir && X.legPose ? Hn * (dir === 'x' ? X.legPose.dx : X.legPose.dy) * (index % 2 ? -1 : 1) : 0;
        const across = dir && X.legPose ? Hn * Math.abs(dir === 'x' ? X.legPose.dy : X.legPose.dx) : 0;
        if (along && pts3.length) for (const u of pts3) loads.push({at: [u, under], F: [along / pts3.length, 0], spread});
        if (dir && inPlaneLegs.includes(X) && pts3.length) {
          const share = Hn / inPlaneLegs.length;
          for (const u of pts3) loads.push({at: [u, under], F: [share / pts3.length, 0], spread});
        }
        // A leg pushed across its plane bends sideways as a frame member.
        let sway: ((z: number) => number) | null = null;
        const arm = across || outLegs.includes(X) ? swayArm(X) : null;
        if (arm) {
          const share = across || Hn / outLegs.length, f = stock.bend[vert(X)];
          sway = z => { if (z > under) return 0; const wz = I.w(z); return wz > 1 ? (6 * share * arm.at(z)) / (wz * t * t) / f : 0; };
        }
        if (X.role === 'stretcher' && !loads.length) continue;
        const sol = planeStress(I.mat, t, I.fixAt, loads, hPlane, meshMat(X));
        if (sol.pieces > 1) return result({blocked: `${X.name} narrows somewhere to less than the check's ${hPlane} mm grid, too thin to check. Widen it on the Design step.`});
        if (!sol.ok) caseNotes.push(`${X.name}'s solve did not settle; it may be loose.`);
        const swayU = sol.pts.map(([, z]) => (sway ? sway(z) : 0));
        const util = sol.sig.map((s, k) => tsaiHill(s) + swayU[k]);
        const prev = worstBy.get(X.id);
        if (!prev || pct(util) > pct(prev.util)) {
          const swayMax = Math.max(0, ...swayU), inMax = Math.max(0, ...sol.sig.map(tsaiHill));
          const mode = sway && swayMax >= inMax ? 'sideways bending' : 'in-plane stress';
          const hs = hotspotsOf(X.id, sol.pts, util, mode, u => mode === 'sideways bending' ? `${X.name} bends sideways to ${ofStrength(u, 'its')} strength here when the stool is pushed across the legs.` : `${X.name} is stressed to ${ofStrength(u, 'its')} strength here.`);
          worstBy.set(X.id, {util, pts: sol.pts, mode, hs});
        }
        if (!dir || !I.wTabs) continue;
        const tabAt: V2 = [(I.tabs[0][0] + I.tabs[0][1]) / 2, under];
        // Tabs into the seat carry the push in shear: in-plane uprights share it; legs across it share it unless a
        // crossbar up to the seat takes it.
        const shearShare = X.legPose && touches(X) ? Hn : inPlane.includes(X) ? Hn / inPlane.length : outLegs.includes(X) && !I.frame?.top ? Hn / outLegs.length : 0;
        if (shearShare) {
          const u = shearShare / (stock.shear * t * I.wTabs);
          if (u > 0.35) hotspots.push({part: X.id, at: tabAt, util: u, mode: 'tab shear', text: `${X.name}'s tabs into the seat carry the push at ${ofStrength(u, 'their')} shear strength.`});
        }
        if (arm) {
          const share = across || Hn / outLegs.length;
          // The sideways moment reaches the seat through the tabs alone (the top edge can only press).
          if (arm.top > 0) {
            // The tab bends (its own grain runs up it) and bears on the seat's mortise walls in the push direction.
            const bear = sa === 'any' ? Math.min(...stock.comp) : stock.comp[(dir === 'x' ? 0 : 1) === sa ? 0 : 1];
            const u = (6 * share * arm.top) / (I.wTabs * t * t) / Math.min(stock.bend[vert(X)], bear);
            if (u > 0.35) hotspots.push({part: X.id, at: tabAt, util: u, mode: 'tab bending', text: `${X.name}'s tabs bend at ${ofStrength(u, 'their')} strength where they enter the seat: they carry the leg's sideways moment when the stool is pushed across the legs.`});
          }
          if (I.frame && arm.joint > 0) {
            const u = (share * arm.joint) / jointCapacity(X), j = joints.get(I.frame.str.id);
            if (!j || u > j.u + 1e-9) joints.set(I.frame.str.id, {u, legs: j && Math.abs(j.u - u) < 0.02 * u ? [...j.legs, X] : [X], keyed: I.frame.keyed, at: [X.offset, (I.frame.zb + I.frame.zt) / 2]});
            else if (Math.abs(j.u - u) < 0.02 * u) j.legs.push(X);
          }
        }
      }
    }
    // One line per crossbar for its end joints (the worst, both ends when they match).
    for (const [sid, j] of joints) {
      if (j.u <= 0.35) continue;
      const S = b.parts[sid], where = j.legs.length > 1 ? 'the legs' : j.legs[0].name, many = j.legs.length > 1;
      hotspots.push({part: sid, at: j.at, util: j.u, mode: 'crossbar joint',
        text: j.keyed ? `The keyed joint${many ? 's' : ''} where ${S.name} meets ${where} hold${many ? '' : 's'} the legs square at ${ofStrength(j.u, many ? 'their' : 'its')} strength when the stool is pushed across the legs.`
          : `The flush tenon${many ? 's' : ''} where ${S.name} meets ${where} hold${many ? '' : 's'} the legs square at ${ofStrength(j.u, `what ${many ? 'their' : 'its'} edges can bear`)} when the stool is pushed across the legs${j.u > 1 ? `: ${many ? 'they' : 'it'} would work loose and the legs rack. Keyed tenons hold much better` : ''}.`});
    }
    for (const [pid, w] of worstBy) {
      heats.push({part: pid, cell: hPlane, pts: w.pts, util: w.util});
      hotspots.push(...w.hs);
      perPart.push({part: pid, util: pct(w.util), mode: w.mode});
    }
    for (const X of legs) {
      const P = Math.max(0, carried(X)) + (extraP.get(X.id) ?? 0);
      if (P <= 0) continue;
      const k = buckle(X, P);
      if (k.u > 0.35) hotspots.push({part: X.id, at: k.at, util: k.u, mode: 'buckling', text: `${X.name} carries ${P.toFixed(0)} N; at its narrowest (${inches(k.bmin)}) it is at ${ofStrength(k.u, 'its')} buckling load, with a safety factor of 2.`});
      const pp = perPart.find(p => p.part === X.id);
      if (pp && k.u > pp.util) { pp.util = k.u; pp.mode = 'buckling'; }
    }
    hotspots.sort((a, c) => c.util - a.util);
    const worst = Math.max(0, ...perPart.map(p => p.util), ...hotspots.map(h2 => h2.util));
    cases.push({id, label: CASE_LABEL[id], heats, hotspots, perPart, worst, tips, notes: caseNotes});
  }
  const wc = cases.reduce((a, c) => (c.worst > a.worst ? c : a), cases[0]);
  return result({cases, worst: wc?.worst ?? 0, worstCase: wc?.id ?? 'sit'});
}

/** Bands for showing utilisation: what the colour means. */
export function band(u: number): 'low' | 'moderate' | 'high' | 'over' {
  return u < 0.5 ? 'low' : u < 0.8 ? 'moderate' : u <= 1 ? 'high' : 'over';
}
