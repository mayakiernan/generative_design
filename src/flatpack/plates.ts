/**
 * Stresses inside each plate. The plates are rigid in the joint model; here each one is cut by section lines every
 * 10 mm across both of its axes, and through every joint cut and ornament edge (where the material narrows). The
 * forces acting on the part to one side of a cut (joint forces at joint centres, floor reactions, its share of its
 * own weight, loads on it) give the section's resultants: axial force, in-plane and out-of-plane shear, in-plane
 * and flatwise bending, and torsion. Each becomes a stress on the material the cut crosses and is compared with the
 * plywood's design strength along or across the face grain.
 *
 * Upright plates are also checked for buckling out of their plane: as a wide column between floor and top (pinned,
 * since every joint is a hinge), or, where a cross-lap or tab line braces the plate, as a free-edged outstand
 * (k = 0.43). Elastic buckling stresses carry a factor of GAMMA_BUCKLING.
 *
 * Joint forces act at the joint centre, so sections right at a joint are approximate.
 */
import {cross, sub, type V2, type V3} from '../slots/math.js';
import {GAMMA_BUCKLING, designRolling, designShear, designStrength, type Ply} from './machine.js';
import {AX, PLANE, localIndex, material, toWorld, unit, type FlatPart} from './part.js';
import {bounds, type Region} from './region.js';
import type {Joint} from './joints.js';

export interface Action {p: V3; f: V3; mo: V3}

export interface SectionHit {
  util: number;
  /** Which way the cut runs: across the part's first drawing axis or its second. */
  cut: 'a' | 'b';
  at: number;
  mode: 'normal' | 'shear' | 'rolling shear';
  /** True when the stresses that go with thickness squared (bending flatwise, twisting) outweigh the rest. */
  flat: boolean;
  detail: string;
}

/** Material chords on the line where coordinate `axis` (0 or 1) equals v. */
function chords(r: Region, axis: 0 | 1, v: number): [number, number][] {
  const o = 1 - axis, xs: number[] = [];
  for (const l of r) for (let i = 0; i < l.length; i++) {
    const a = l[i], b = l[(i + 1) % l.length];
    if ((a[axis] > v) !== (b[axis] > v)) xs.push(a[o] + ((v - a[axis]) * (b[o] - a[o])) / (b[axis] - a[axis]));
  }
  xs.sort((x, y) => x - y);
  const out: [number, number][] = [];
  for (let i = 0; i + 1 < xs.length; i += 2) if (xs[i + 1] - xs[i] > 1e-6) out.push([xs[i], xs[i + 1]]);
  return out;
}

export interface PlatePrep {
  part: FlatPart;
  m: Region;
  /** Cut positions along each local axis. */
  cuts: [number[], number[]];
  /** Cumulative area and first moments of material above each fine station, for self-weight on a side. */
  area: number;
  weight: number;
  bracedLines: number[];
  /** Material area below each 1 mm station along each axis (from the part's low bound), to tell a tip from a section. */
  below: [{lo: number; cum: Float64Array}, {lo: number; cum: Float64Array}];
}

const areaBelow = (b: {lo: number; cum: Float64Array}, v: number) => {
  const i = Math.max(0, Math.min(b.cum.length - 1, Math.floor(v - b.lo)));
  return b.cum[i];
};

/** Section positions and geometry for a part (independent of loads, computed once). */
export function preparePlate(p: FlatPart, joints: Joint[], weight: number): PlatePrep {
  const m = material(p), b = bounds(m), cuts: [number[], number[]] = [[], []];
  for (const ax of [0, 1] as const) {
    const lo = b.lo[ax], hi = b.hi[ax], set = new Set<number>();
    for (let v = lo + 1; v < hi - 1; v += 10) set.add(+v.toFixed(3));
    for (const c of [...p.jointCuts.map(j => j.region), ...p.ornament]) {
      const cb = bounds(c);
      for (const v of [cb.lo[ax] - 0.2, cb.hi[ax] + 0.2]) if (v > lo + 0.5 && v < hi - 0.5) set.add(+v.toFixed(3));
    }
    for (const c of p.ornament) { const cb = bounds(c); const v = (cb.lo[ax] + cb.hi[ax]) / 2; if (v > lo + 0.5 && v < hi - 0.5) set.add(+v.toFixed(3)); }
    // Joint forces are spread along each joint's line; a cut lying on that line cannot say which side they act on.
    const lines = joints.filter(j => (j.host === p.id || j.guest === p.id) && j.l !== p.normal).map(j => {
      const w = (['x', 'y', 'z'] as const).find(a => a !== p.normal && a !== j.l)!;
      return {ax: localIndex(p.normal, w), at: j.center[AX[w]]};
    });
    cuts[ax] = [...set].filter(v => !lines.some(l => l.ax === ax && Math.abs(l.at - v) < 0.5)).sort((x, y) => x - y);
  }
  // Lines along which another plate braces this one (a joint whose crossing line runs up the plate).
  const bracedLines = p.normal === 'z' ? [] : joints.filter(j => (j.host === p.id || j.guest === p.id) && j.l === 'z').map(j => j.center[AX[PLANE[p.normal][0]]]);
  let a = 0;
  for (const l of m) for (let i = 0; i < l.length; i++) { const q = l[i], r = l[(i + 1) % l.length]; a += q[0] * r[1] - r[0] * q[1]; }
  const below = ([0, 1] as const).map(ax => {
    const lo = b.lo[ax], n = Math.max(1, Math.ceil(b.hi[ax] - lo)), cum = new Float64Array(n + 1);
    for (let i = 0; i < n; i++) cum[i + 1] = cum[i] + chords(m, ax, lo + i + 0.5).reduce((s2, [x0, x1]) => s2 + x1 - x0, 0);
    return {lo, cum};
  }) as PlatePrep['below'];
  return {part: p, m, cuts, area: a / 2, weight, bracedLines, below};
}

/** Worst section and buckling utilisation of one plate under one set of actions (world coordinates). */
/** modes: the worst utilisation over all sections in each way of failing (bending flat, in its own plane, shear, rolling shear). */
export type PlateMode = 'bending flat' | 'in-plane' | 'shear' | 'rolling shear';
export function checkPlate(prep: PlatePrep, acts: Action[], ply: Ply): {worst: SectionHit | null; buckling: number; bucklingAt: number | null; modes: Record<PlateMode, number>} {
  const p = prep.part, [A, B] = PLANE[p.normal], ah = unit(A), bh = unit(B), nh = unit(p.normal), t = p.t;
  // Actions in local terms, plus the part's weight spread over its area (a coarse grid of lumps).
  const loc = acts.map(x => ({q: [x.p[AX[A]], x.p[AX[B]]] as V2, w: x.p, f: x.f, mo: x.mo}));
  const grid: {q: V2; w: V3; f: V3; mo: V3}[] = [];
  {
    const b = bounds(prep.m), step = 15, lumps: V2[] = [];
    for (let x = b.lo[0] + step / 2; x < b.hi[0]; x += step) for (const [y0, y1] of chords(prep.m, 0, x)) for (let y = y0 + step / 2; y < y1; y += step) lumps.push([x, y]);
    const each = lumps.length ? prep.weight / lumps.length : 0;
    for (const q of lumps) grid.push({q, w: toWorld(p.normal, p.offset, q), f: [0, 0, -each], mo: [0, 0, 0]});
  }
  const all = loc.concat(grid);
  let worst: SectionHit | null = null, buckling = 0, bucklingAt: number | null = null;
  const modes: Record<PlateMode, number> = {'bending flat': 0, 'in-plane': 0, shear: 0, 'rolling shear': 0};
  const fvd = designShear(ply);
  for (const ax of [0, 1] as const) {
    // A cut where local coordinate `ax` = v; the free body is the side with greater `ax`.
    const nCut = ax === 0 ? ah : bh, lineDir = ax === 0 ? bh : ah;
    const grainAlong: 0 | 1 = p.grain === ax ? 0 : 1; // stress along the cut normal: with or across the grain
    const fc = designStrength(ply, 'fc', grainAlong), ft = designStrength(ply, 'ft', grainAlong), fm = designStrength(ply, 'fm', grainAlong);
    const fEdge = Math.min(fc, ft), fr = designRolling(ply, grainAlong);
    for (const v of prep.cuts[ax]) {
      const ch = chords(prep.m, ax, v);
      if (!ch.length) continue;
      const L = ch.reduce((s, [x0, x1]) => s + x1 - x0, 0);
      if (L < 0.5) continue;
      // A cut that only clips a tip (a foot's corner, a sliver) is not a section the part relies on.
      const lowA = areaBelow(prep.below[ax], v);
      if (Math.min(lowA, prep.area - lowA) < 4 * t * t) continue;
      const mid = ch.reduce((s, [x0, x1]) => s + ((x0 + x1) / 2) * (x1 - x0), 0) / L;
      const I = ch.reduce((s, [x0, x1]) => s + t * ((x1 - x0) ** 3 / 12 + (x1 - x0) * ((x0 + x1) / 2 - mid) ** 2), 0);
      const cMax = Math.max(...ch.map(([x0, x1]) => Math.max(Math.abs(x0 - mid), Math.abs(x1 - mid))));
      const cq: V2 = ax === 0 ? [v, mid] : [mid, v], C = toWorld(p.normal, p.offset, cq);
      let F: V3 = [0, 0, 0], M: V3 = [0, 0, 0];
      for (const x of all) {
        if (x.q[ax] <= v) continue;
        F = [F[0] + x.f[0], F[1] + x.f[1], F[2] + x.f[2]];
        const m = cross(sub(x.w, C), x.f);
        M = [M[0] + m[0] + x.mo[0], M[1] + m[1] + x.mo[1], M[2] + m[2] + x.mo[2]];
      }
      const d3 = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
      const N = d3(F, nCut), Vin = d3(F, lineDir), Vout = d3(F, nh);
      const Min = d3(M, nh), Mflat = d3(M, lineDir), T = d3(M, nCut);
      const Asec = L * t;
      const sN = N / Asec, sIn = (Math.abs(Min) * cMax) / I, sFlat = Math.abs(Mflat) / ((L * t * t) / 6);
      const uNormal = Math.abs(sN) / (sN >= 0 ? ft : fc) + sIn / fEdge + sFlat / fm;
      const uShear = (1.5 * Math.abs(Vin)) / Asec / fvd;
      // A moment about the cut's normal twists the strip. A wide plate carries it as out-of-plane shear that varies
      // along the cut (a shear couple, in rolling shear); a narrow one by twisting (St Venant). Take the easier path.
      // Lever of the shear couple: material either side of the chords' centre, weighted by its distance from it
      // (L²/4 for one chord; about 2·w·d for two tabs of width w a distance d either side).
      const Jc = ch.reduce((s2, [x0, x1]) => {
        const a = x0 - mid, b = x1 - mid;
        return s2 + (a >= 0 || b <= 0 ? Math.abs((b * Math.abs(b) - a * Math.abs(a)) / 2) : (a * a + b * b) / 2);
      }, 0);
      const tOut = (1.5 * Math.abs(Vout)) / Asec, tCouple = Math.abs(T) / (t * Math.max(Jc, 1e-9)), tTwist = (3 * Math.abs(T)) / (L * t * t);
      const uViaCouple = (tOut + tCouple) / fr, uViaTwist = Math.max(tOut / fr, tTwist / fvd);
      const uOut = Math.min(uViaCouple, uViaTwist);
      const util = Math.max(uNormal, uShear, uOut);
      modes['bending flat'] = Math.max(modes['bending flat'], sFlat / fm);
      modes['in-plane'] = Math.max(modes['in-plane'], Math.abs(sN) / (sN >= 0 ? ft : fc) + sIn / fEdge);
      modes.shear = Math.max(modes.shear, uShear);
      modes['rolling shear'] = Math.max(modes['rolling shear'], uOut);
      if (!worst || util > worst.util) {
        const mode = util === uNormal ? 'normal' : util === uShear ? 'shear' : 'rolling shear';
        const flat = mode === 'normal' ? sFlat / fm > Math.abs(sN) / (sN >= 0 ? ft : fc) + sIn / fEdge : mode === 'rolling shear' && uViaTwist < uViaCouple && tTwist / fvd > tOut / fr;
        worst = {util, cut: ax === 0 ? 'a' : 'b', at: v, mode, flat, detail: mode === 'normal'
          ? `axial ${sN.toFixed(1)} MPa, in-plane bending ${sIn.toFixed(1)} MPa, flatwise bending ${sFlat.toFixed(1)} MPa on ${L.toFixed(0)} mm of material`
          : mode === 'shear' ? `in-plane shear ${((1.5 * Math.abs(Vin)) / Asec).toFixed(2)} MPa on ${L.toFixed(0)} mm` : `out-of-plane shear ${tOut.toFixed(2)} MPa and twist ${(uViaCouple <= uViaTwist ? tCouple : tTwist).toFixed(2)} MPa on ${L.toFixed(0)} mm`};
      }
      // Buckling: upright plates, horizontal cuts (local y is height), in compression.
      const hb = bounds(prep.m), hFrac = (v - hb.lo[1]) / (hb.hi[1] - hb.lo[1]);
      if (p.normal !== 'z' && ax === 1 && sN < 0 && hFrac > 0.15 && hFrac < 0.85) {
        const grainUp: 0 | 1 = p.grain === 1 ? 0 : 1, E = ply.Etc[grainUp];
        const b = hb, h = b.hi[1] - b.lo[1];
        let scr = (Math.PI ** 2 * E * t * t) / (12 * h * h);
        if (prep.bracedLines.length) {
          const bf = Math.max(...ch.flatMap(([x0, x1]) => prep.bracedLines.map(s => Math.max(Math.abs(x0 - s), Math.abs(x1 - s)))));
          scr = Math.max(scr, (0.43 * Math.PI ** 2 * E) / (12 * (1 - 0.09)) * (t / bf) ** 2);
        }
        const u = -sN / (scr / GAMMA_BUCKLING);
        if (u > buckling) { buckling = u; bucklingAt = v; }
      }
    }
  }
  return {worst, buckling, bucklingAt, modes};
}
