/**
 * Machine profiles and plywood properties.
 *
 * The 3D model is built at nominal size: a slot is exactly one sheet thickness wide and parts touch. Fit (which may be
 * negative, a press fit) and kerf are applied only when cut files are written, because they depend on the machine,
 * the sheet actually loaded and calibration, not on the design.
 *
 * Every number here that has not been measured on the user's own machine and sheet is marked UNCALIBRATED and is
 * reported as such. Calibration coupons (a later milestone) replace them.
 */
import type {Mechanism} from './calibration.js';

export type MachineId = 'laser-6.35' | 'cnc-12.7';
export type JointTypeId = 'cross-lap' | 'through-tab' | 'seat-capture' | 'tusk-tenon';

export interface MachineProfile {
  id: MachineId;
  label: string;
  process: 'laser' | 'cnc';
  /** Nominal sheet thickness, mm. */
  tNominal: number;
  /** Measured thickness of the sheet actually used; null until measured (then tNominal is used and flagged). */
  tMeasured: number | null;
  /** Width of material the cut removes: the beam for a laser, the bit diameter for a router. */
  kerf: number;
  /** Router bit diameter (cnc only). Inside corners cannot be sharper than its radius. */
  bitDiameter?: number;
  /** How a router clears an inside corner that a joint needs sharp. */
  relief?: 'dogbone' | 'tbone';
  /** Smallest feature (slot width, web between holes) the machine can cut cleanly. */
  minFeature: number;
  /** Smallest web of material allowed beside a slot or hole. */
  minBridge: number;
  /** Least distance from a joint cut to the part edge. */
  edgeDistance: number;
  /** Gap left between parts on the sheet, on top of kerf. */
  partGap: number;
  /** Margin kept clear at the sheet edge. */
  edgeMargin: number;
  /** Cutting bed, mm; null means the sheet fits. */
  bed: {w: number; h: number} | null;
  /** Clearance added to each joint's cut width at export (mm, may be negative). UNCALIBRATED until coupons. */
  fit: Record<JointTypeId | 'wedge', number>;
  /** Laser press-fit tabs (CMU recipe): sides tapered, tip drawn slightly wide. */
  tabTaper: {deg: number; tipPlus: number} | null;
  /**
   * Where the numbers came from. factors: measured ÷ predicted capacity per failure mechanism (calibration.ts), from
   * test cuts (coupon.ts); capacities with a factor are then marked 'coupon' instead of 'UNCALIBRATED'.
   */
  calibration: {file: string | null; date: string | null; factors?: Partial<Record<Mechanism, number>>};
  /** What the sheet is, when not the birch plywood its thickness implies (plyFor): solid hardwood for a full-size stool. */
  material?: Ply;
}

export const MACHINES: Record<MachineId, MachineProfile> = {
  'laser-6.35': {
    id: 'laser-6.35', label: 'Laser, 1/4 in plywood', process: 'laser',
    tNominal: 6.35, tMeasured: null, kerf: 0.2,
    minFeature: 1.5, minBridge: 6, edgeDistance: 6.35, partGap: 3, edgeMargin: 5, bed: null,
    fit: {'cross-lap': 0.1, 'through-tab': 0.1, 'seat-capture': 0.1, 'tusk-tenon': 0.15, wedge: 0.2},
    tabTaper: {deg: 2, tipPlus: 0.2},
    calibration: {file: null, date: null},
  },
  'cnc-12.7': {
    id: 'cnc-12.7', label: 'CNC router, 1/2 in plywood', process: 'cnc',
    tNominal: 12.7, tMeasured: null, kerf: 3.175, bitDiameter: 3.175, relief: 'dogbone',
    minFeature: 3.4, minBridge: 10, edgeDistance: 12.7, partGap: 6, edgeMargin: 12, bed: null,
    fit: {'cross-lap': 0.2, 'through-tab': 0.2, 'seat-capture': 0.2, 'tusk-tenon': 0.25, wedge: 0.3},
    tabTaper: null,
    calibration: {file: null, date: null},
  },
};

/** Freeze an object and everything in it, so shared profiles cannot be changed by whoever holds them. */
export function deepFreeze<T>(o: T): T {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.freeze(o); for (const v of Object.values(o)) deepFreeze(v); }
  return o;
}
deepFreeze(MACHINES);

export const thickness = (m: MachineProfile) => m.tMeasured ?? m.tNominal;
export const calibrated = (m: MachineProfile) => m.calibration.file !== null && m.tMeasured !== null;

/**
 * Birch plywood characteristic values, MPa (Handbook of Finnish Plywood, tables 3-2 and 3-7), parallel / perpendicular
 * to the face grain. Strengths are 5th percentiles, stiffnesses means. Hobby-grade Baltic birch may fall below these,
 * so design values carry a project factor (below).
 */
export interface Ply {
  label: string; tRef: number;
  fm: [number, number]; fc: [number, number]; ft: [number, number];
  Em: [number, number]; Etc: [number, number];
  fv: number; fr: [number, number]; density: number;
  /**
   * Compression through the thickness (a face crushed), MPa. When set, joints bear by the surface they crush: a face
   * at this value, an edge at fc along or across its grain. When absent, every joint bears at fc across the grain,
   * the rule the plywood gates were built on (kept, so their verdicts do not move).
   */
  fcFace?: number;
}

export const PLY: Record<'6.5' | '12', Ply> = {
  '6.5': {label: 'birch 6.5 mm, 5-ply', tRef: 6.4, fm: [50.9, 29.0], fc: [29.3, 22.8], ft: [42.2, 32.8], Em: [12737, 4763], Etc: [9844, 7656], fv: 9.5, fr: [3.2, 1.78], density: 680},
  '12': {label: 'birch 12 mm, 9-ply', tRef: 12.0, fm: [42.9, 33.2], fc: [27.7, 24.3], ft: [40.0, 35.0], Em: [10719, 6781], Etc: [9333, 8167], fv: 9.5, fr: [2.78, 2.22], density: 680},
};

export const plyFor = (m: MachineProfile): Ply => m.material ?? (thickness(m) < 9 ? PLY['6.5'] : PLY['12']);

/**
 * Solid hardwoods, clear wood at 12% moisture: means from the USDA Wood Handbook (FPL-GTR-282, 2021), Table 5-3a;
 * coefficients of variation from its Table 5-6 (bending strength 16%, compression along 18%, across 28%, shear 14%,
 * tension across 25%, stiffness 22%); stiffness across the grain from Table 5-1 (the mean of E_R/E_L and E_T/E_L).
 * Compression across the grain is the stress at the proportional limit (the handbook gives no ultimate for it).
 * Sugar maple has no tension-across value in Table 5-3a; black maple's (4.6 MPa) stands in.
 */
export type WoodId = 'white-oak' | 'red-oak' | 'sugar-maple' | 'white-ash' | 'black-walnut' | 'black-cherry' | 'yellow-birch';
export interface Wood {label: string; sg: number; mor: number; E: number; cPar: number; cPerp: number; shear: number; tPerp: number; ratioT: number; ratioR: number; note?: string}
export const WOODS: Record<WoodId, Wood> = {
  'white-oak': {label: 'white oak', sg: 0.68, mor: 105, E: 12300, cPar: 51.3, cPerp: 7.4, shear: 13.8, tPerp: 5.5, ratioT: 0.072, ratioR: 0.163},
  'red-oak': {label: 'northern red oak', sg: 0.63, mor: 99, E: 12500, cPar: 46.6, cPerp: 7.0, shear: 12.3, tPerp: 5.5, ratioT: 0.082, ratioR: 0.154},
  'sugar-maple': {label: 'hard (sugar) maple', sg: 0.63, mor: 109, E: 12600, cPar: 54.0, cPerp: 10.1, shear: 16.1, tPerp: 4.6, ratioT: 0.065, ratioR: 0.132, note: 'tension across the grain is black maple\'s'},
  'white-ash': {label: 'white ash', sg: 0.60, mor: 106, E: 12000, cPar: 51.1, cPerp: 8.0, shear: 13.2, tPerp: 6.5, ratioT: 0.080, ratioR: 0.125},
  'black-walnut': {label: 'black walnut', sg: 0.55, mor: 101, E: 11600, cPar: 52.3, cPerp: 7.0, shear: 9.4, tPerp: 4.8, ratioT: 0.056, ratioR: 0.106},
  'black-cherry': {label: 'black cherry', sg: 0.50, mor: 85, E: 10300, cPar: 49.0, cPerp: 4.8, shear: 11.7, tPerp: 3.9, ratioT: 0.086, ratioR: 0.197},
  'yellow-birch': {label: 'yellow birch', sg: 0.62, mor: 114, E: 13900, cPar: 56.3, cPerp: 6.7, shear: 13.0, tPerp: 6.3, ratioT: 0.050, ratioR: 0.078},
};
const COV = {mor: 0.16, cPar: 0.18, cPerp: 0.28, shear: 0.14, tPerp: 0.25};
/** Fifth percentile from a mean, for a normal spread. */
const p5 = (mean: number, cov: number) => mean * (1 - 1.645 * cov);

/**
 * A solid hardwood as a sheet material. 'characteristic' (5th percentiles, like PLY) is what the pass/fail checks
 * use; 'mean' is what a physical test compares. Along the grain: bending at the modulus of rupture, tension at it too
 * (clear wood is stronger in tension than in bending), compression at the crushing strength. Across the grain: a
 * board bent flat across its grain, or pulled across it, splits at the tension-across strength. Out-of-plane shear
 * along the grain is the shear strength; across it, rolling shear, taken as a quarter of that (an assumption).
 */
export function woodPly(id: WoodId, basis: 'characteristic' | 'mean' = 'characteristic', t = 12.7): Ply {
  const w = WOODS[id], k = (v: number, cov: number) => (basis === 'mean' ? v : p5(v, cov));
  const mor = k(w.mor, COV.mor), tPerp = k(w.tPerp, COV.tPerp), cPerp = k(w.cPerp, COV.cPerp), fv = k(w.shear, COV.shear);
  const Eperp = w.E * (w.ratioT + w.ratioR) / 2;
  return {
    label: `solid ${w.label} ${t} mm${basis === 'mean' ? ' (mean values)' : ''}`, tRef: t,
    fm: [mor, tPerp], fc: [k(w.cPar, COV.cPar), cPerp], ft: [mor, tPerp],
    Em: [w.E, Eperp], Etc: [w.E, Eperp], fv, fr: [fv, fv / 4], density: w.sg * 1000, fcFace: cPerp,
  };
}

/**
 * Birch plywood at mean strength, for comparing with a test: characteristic values ÷ (1 − 1.645 × 12%) (an assumed
 * spread for plywood, which varies less than solid wood). Its faces crush like birch across the grain (yellow birch's
 * 6.7 MPa mean, Wood Handbook Table 5-3a), since every ply is then loaded across its grain.
 */
export function plyMean(p: Ply): Ply {
  const k = 1 / (1 - 1.645 * 0.12), two = (v: [number, number]) => [v[0] * k, v[1] * k] as [number, number];
  return {...p, label: `${p.label} (mean values)`, fm: two(p.fm), fc: two(p.fc), ft: two(p.ft), fv: p.fv * k, fr: two(p.fr), fcFace: WOODS['yellow-birch'].cPerp};
}

/**
 * Design strength a joint bears at: a face crushed through its thickness, or an edge crushed along or across its
 * grain. Materials without fcFace bear at fc across the grain whatever the surface (see Ply.fcFace).
 */
export function bearingStrength(p: Ply, surface: 'face' | 'edge-along' | 'edge-across'): number {
  if (p.fcFace === undefined) return designStrength(p, 'fc', 1);
  const f = surface === 'face' ? p.fcFace : p.fc[surface === 'edge-along' ? 0 : 1];
  return (FACTORS.kmod * f / FACTORS.gammaM) * FACTORS.project;
}

/** Design-value factors: fd = kmod · fk / γm · project. kmod 0.9 short-term load, γm 1.3 (handbook basis). */
export const FACTORS = {kmod: 0.9, gammaM: 1.3, project: 0.7, note: 'project factor 0.7 for non-certified plywood (UNCALIBRATED)'};
/** Design strength ÷ the strength it comes from (kmod ÷ γm × project): a utilisation × this is one against that strength itself. */
export const DESIGN_SHARE = (FACTORS.kmod / FACTORS.gammaM) * FACTORS.project;

export type Strength = 'fm' | 'fc' | 'ft';
/** Design strength in MPa (N/mm²) along (0) or across (1) the face grain. */
export const designStrength = (p: Ply, kind: Strength, across: 0 | 1) => (FACTORS.kmod * p[kind][across] / FACTORS.gammaM) * FACTORS.project;
export const designShear = (p: Ply) => (FACTORS.kmod * p.fv / FACTORS.gammaM) * FACTORS.project;
/** Rolling shear (out-of-plane shear across the plies), MPa. */
export const designRolling = (p: Ply, across: 0 | 1) => (FACTORS.kmod * p.fr[across] / FACTORS.gammaM) * FACTORS.project;
/** Safety factor on elastic buckling stresses. */
export const GAMMA_BUCKLING = 2;
/** Mass density in g/mm³. */
export const densityGmm3 = (p: Ply) => p.density * 1e-6;
