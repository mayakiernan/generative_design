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
}

export const PLY: Record<'6.5' | '12', Ply> = {
  '6.5': {label: 'birch 6.5 mm, 5-ply', tRef: 6.4, fm: [50.9, 29.0], fc: [29.3, 22.8], ft: [42.2, 32.8], Em: [12737, 4763], Etc: [9844, 7656], fv: 9.5, fr: [3.2, 1.78], density: 680},
  '12': {label: 'birch 12 mm, 9-ply', tRef: 12.0, fm: [42.9, 33.2], fc: [27.7, 24.3], ft: [40.0, 35.0], Em: [10719, 6781], Etc: [9333, 8167], fv: 9.5, fr: [2.78, 2.22], density: 680},
};

export const plyFor = (m: MachineProfile): Ply => (thickness(m) < 9 ? PLY['6.5'] : PLY['12']);

/** Design-value factors: fd = kmod · fk / γm · project. kmod 0.9 short-term load, γm 1.3 (handbook basis). */
export const FACTORS = {kmod: 0.9, gammaM: 1.3, project: 0.7, note: 'project factor 0.7 for non-certified plywood (UNCALIBRATED)'};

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
