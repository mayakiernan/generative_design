/**
 * What the strength check knows about the stock: stiffness and strength along and across the face grain, for plywood
 * of the measured thickness or a solid hardwood species. Characteristic values (5th percentile, MPa) become design
 * values with v1's factors (kmod 0.9, γm 1.3, project factor 0.7: uncalibrated, so an estimate, never a certificate).
 *
 * Plywood (birch): v1's two Handbook of Finnish Plywood rows, 6.5 mm (5-ply) and 12 mm (9-ply), with straight-line
 * steps between them. Outside that range the figures follow the ply layup (equal veneers about 1.35 mm thick, outer
 * plies along the face grain): along the grain from the share of the section in along-grain plies, across it from
 * the first along-grain ply under the face. Only decreases are taken from the layup, never increases, so thin
 * three-ply sheet loses strength across the grain and thick sheet loses a little along it, and nothing is stronger
 * than the nearest handbook row. Those figures are derived, not handbook values.
 *
 * Hardwood: clear wood at 12% moisture, USDA Wood Handbook (FPL-GTR-282, 2021): means from Table 5-3a, spreads from
 * Table 5-6, stiffness across the grain from Table 5-1. The 5th percentile is mean × (1 − 1.645 × spread). Across the
 * grain a board bent flat or pulled splits at the tension-across strength, which is why a solid seat must span with
 * its grain. Solid wood's strengths do not depend on its thickness here; thickness enters through the geometry.
 * The shear modulus is taken as E/16 (a common rule for hardwoods; an assumption).
 */
import {FACTORS, PLY, type Ply} from '../flatpack/machine.js';
import type {Inputs} from './engine.js';

export type WoodId = 'white-oak' | 'red-oak' | 'sugar-maple' | 'white-ash' | 'black-walnut' | 'black-cherry' | 'yellow-birch';
export interface Wood {label: string; sg: number; mor: number; E: number; cPar: number; cPerp: number; shear: number; tPerp: number; ratioT: number; ratioR: number}
export const WOODS: Record<WoodId, Wood> = {
  'white-oak': {label: 'white oak', sg: 0.68, mor: 105, E: 12300, cPar: 51.3, cPerp: 7.4, shear: 13.8, tPerp: 5.5, ratioT: 0.072, ratioR: 0.163},
  'red-oak': {label: 'red oak', sg: 0.63, mor: 99, E: 12500, cPar: 46.6, cPerp: 7.0, shear: 12.3, tPerp: 5.5, ratioT: 0.082, ratioR: 0.154},
  // Sugar maple has no tension-across value in Table 5-3a; black maple's stands in.
  'sugar-maple': {label: 'hard maple', sg: 0.63, mor: 109, E: 12600, cPar: 54.0, cPerp: 10.1, shear: 16.1, tPerp: 4.6, ratioT: 0.065, ratioR: 0.132},
  'white-ash': {label: 'white ash', sg: 0.60, mor: 106, E: 12000, cPar: 51.1, cPerp: 8.0, shear: 13.2, tPerp: 6.5, ratioT: 0.080, ratioR: 0.125},
  'black-walnut': {label: 'black walnut', sg: 0.55, mor: 101, E: 11600, cPar: 52.3, cPerp: 7.0, shear: 9.4, tPerp: 4.8, ratioT: 0.056, ratioR: 0.106},
  'black-cherry': {label: 'black cherry', sg: 0.50, mor: 85, E: 10300, cPar: 49.0, cPerp: 4.8, shear: 11.7, tPerp: 3.9, ratioT: 0.086, ratioR: 0.197},
  'yellow-birch': {label: 'yellow birch', sg: 0.62, mor: 114, E: 13900, cPar: 56.3, cPerp: 6.7, shear: 13.0, tPerp: 6.3, ratioT: 0.050, ratioR: 0.078},
};
export const WOOD_IDS = Object.keys(WOODS) as WoodId[];
export const DEFAULT_SPECIES: WoodId = 'white-oak';
export const speciesOf = (i: Pick<Inputs, 'species'>): WoodId => (i.species && i.species in WOODS ? i.species : DEFAULT_SPECIES);
const COV = {mor: 0.16, cPar: 0.18, cPerp: 0.28, shear: 0.14, tPerp: 0.25};
const p5 = (mean: number, cov: number) => mean * (1 - 1.645 * cov);

/** Design figures, MPa. Pairs are [along, across] the face grain. */
export interface Stock {
  kind: 'plywood' | 'hardwood';
  /** "birch plywood 18.0 mm (13-ply)", "solid white oak 19.1 mm". */
  label: string;
  /** Bending stiffness (plate bending, buckling) and in-plane stiffness. */
  Em: [number, number]; Ein: [number, number];
  /** In-plane shear modulus, also the plate's twisting modulus. */
  G: number;
  /** Poisson's ratio, strain across for a stress along. */
  nu: number;
  bend: [number, number]; comp: [number, number]; tens: [number, number];
  /** In-plane (panel) shear for plywood; shear along the grain for solid wood. */
  shear: number;
}

const design = (v: number) => (FACTORS.kmod * v / FACTORS.gammaM) * FACTORS.project;

// ---------------------------------------------------------------- plywood by thickness

/** Plies in birch plywood of this thickness: the odd count nearest to t / 1.35 mm, at least 3. */
export const pliesOf = (t: number) => Math.max(3, 2 * Math.round((t / 1.35 - 1) / 2) + 1);

/** Shares of the section for n equal plies, outer plies along the grain (unit thickness). */
export function layup(n: number) {
  const h = 1 / n, I = (z0: number, z1: number) => (z1 ** 3 - z0 ** 3) / 3;
  let along = 0, across = 0;
  for (let i = 0; i < n; i++) { const v = I(-0.5 + i * h, -0.5 + (i + 1) * h); if (i % 2 === 0) along += v; else across += v; }
  const tot = 1 / 12;
  return {
    /** Bending along the face grain: share of the second moment in along-grain plies (stiffness and strength). */
    bendAlong: along / tot,
    /** Bending across: across-direction plies' share, read at the first of them under the face (strength). */
    bendAcross: (across / tot) * (0.5 / (0.5 - h)),
    /** Bending stiffness across. */
    stiffAcross: across / tot,
    /** In-plane: share of the thickness along / across the grain. */
    inAlong: (n + 1) / (2 * n), inAcross: (n - 1) / (2 * n),
  };
}

const ROWS: {t: number; n: number; p: Ply}[] = [{t: 6.5, n: 5, p: PLY['6.5']}, {t: 12, n: 9, p: PLY['12']}];

/** Characteristic birch plywood figures at thickness t (mm). */
export function plywoodAt(t: number): Ply & {plies: number; derived: boolean} {
  const n = pliesOf(t);
  const [a, b] = ROWS;
  if (t >= a.t && t <= b.t) {
    const s = (t - a.t) / (b.t - a.t), mix = (x: number, y: number) => x + (y - x) * s;
    const two = (x: [number, number], y: [number, number]) => [mix(x[0], y[0]), mix(x[1], y[1])] as [number, number];
    return {...a.p, label: `birch plywood ${t.toFixed(1)} mm`, tRef: t, fm: two(a.p.fm, b.p.fm), fc: two(a.p.fc, b.p.fc), ft: two(a.p.ft, b.p.ft), Em: two(a.p.Em, b.p.Em), Etc: two(a.p.Etc, b.p.Etc), fr: two(a.p.fr, b.p.fr), plies: n, derived: false};
  }
  const ref = t < a.t ? a : b, L = layup(n), R = layup(ref.n);
  const k = (x: number, y: number) => Math.min(1, x / y); // never stronger than the handbook row
  const kb = k(L.bendAlong, R.bendAlong), kx = k(L.bendAcross, R.bendAcross), ks = k(L.stiffAcross, R.stiffAcross), ka = k(L.inAlong, R.inAlong), kc = k(L.inAcross, R.inAcross);
  const p = ref.p;
  return {...p, label: `birch plywood ${t.toFixed(1)} mm (${n}-ply)`, tRef: t, fm: [p.fm[0] * kb, p.fm[1] * kx], fc: [p.fc[0] * ka, p.fc[1] * kc], ft: [p.ft[0] * ka, p.ft[1] * kc],
    Em: [p.Em[0] * kb, p.Em[1] * ks], Etc: [p.Etc[0] * ka, p.Etc[1] * kc], plies: n, derived: kb < 1 || kx < 1 || ks < 1 || ka < 1 || kc < 1};
}

export function plywoodStock(t: number): Stock {
  const p = plywoodAt(t), two = (v: [number, number]) => [design(v[0]), design(v[1])] as [number, number];
  return {kind: 'plywood', label: `${p.label}${p.derived ? ', figures derived from its layup' : ''}`, Em: p.Em, Ein: p.Etc, G: 600, nu: 0.1,
    bend: two(p.fm), comp: two(p.fc), tens: two(p.ft), shear: design(p.fv)};
}

// ---------------------------------------------------------------- hardwood

export function hardwoodStock(id: WoodId, t: number): Stock {
  const w = WOODS[id];
  const mor = p5(w.mor, COV.mor), tPerp = p5(w.tPerp, COV.tPerp), cPar = p5(w.cPar, COV.cPar), cPerp = p5(w.cPerp, COV.cPerp), fv = p5(w.shear, COV.shear);
  const Eperp = w.E * (w.ratioT + w.ratioR) / 2;
  // Clear wood is stronger in tension than in bending along the grain; the modulus of rupture stands in for both.
  return {kind: 'hardwood', label: `solid ${w.label} ${t.toFixed(1)} mm`, Em: [w.E, Eperp], Ein: [w.E, Eperp], G: w.E / 16, nu: 0.4,
    bend: [design(mor), design(tPerp)], comp: [design(cPar), design(cPerp)], tens: [design(mor), design(tPerp)], shear: design(fv)};
}

/** The stock a design is cut from. */
export function stockOf(i: Pick<Inputs, 'material' | 'species' | 'tMm'>): Stock {
  return i.material === 'hardwood' ? hardwoodStock(speciesOf(i), i.tMm) : plywoodStock(i.tMm);
}
