/**
 * A filled calibration (from the test cuts in coupon.ts) and what it does to a machine profile: the measured sheet
 * thickness, the fit that felt snug per joint type, the relief that seated best, and capacity factors (measured ÷
 * predicted, per joint type and failure mode). No geometry here, so a brief can carry a calibration anywhere.
 */
import {z} from 'zod';
import {MACHINES, type JointTypeId, type MachineId, type MachineProfile} from './machine.js';

/** The lever arm of the racking specimens, mm. */
export const L_ARM = 200;

/**
 * Failure mechanisms. Each joint capacity is a material strength times a geometry: bearing modes rest on fc,d, shear
 * modes on fv,d, and hinges on how a joint's contacts turn. A test of one mode calibrates every mode with the same
 * mechanism, in every joint type that has it.
 */
export const MECHANISMS = ['bearing', 'shear', 'tab hinge', 'lap hinge'] as const;
export type Mechanism = (typeof MECHANISMS)[number];
const BEARING = new Set(['side bearing', 'slit-bottom bearing', 'shoulder bearing', 'tab bearing', 'wedge crush']), SHEAR = new Set(['tab shear', 'tusk shear-out']);
export function mechanismOf(joint: JointTypeId, mode: string): Mechanism | null {
  if (BEARING.has(mode)) return 'bearing';
  if (SHEAR.has(mode)) return 'shear';
  if (mode === 'hinge moment') return joint === 'cross-lap' ? 'lap hinge' : 'tab hinge';
  return null;
}
/** Specimens loaded by hanging weight on a lever arm: their measured load becomes a moment. */
export const LEVER_TESTS = new Set(['tab-racking', 'lap-racking']);

/** The fit steps a pair is cut at, around the machine's own fit. */
export const fitSteps = (m: MachineProfile) => (m.process === 'laser' ? [-0.05, 0, 0.05] : [-0.1, 0, 0.1]);

const Fit = z.enum(['tight', 'snug', 'loose']);
export const Calibration = z.object({
  version: z.literal(1),
  machine: z.enum(['laser-6.35', 'cnc-12.7']),
  date: z.string(),
  /** The comb's answer, mm. */
  tMeasured: z.number().positive().nullable(),
  /** The fit pairs' answers: the feel of each fit step, per joint type, in the order the steps were cut. */
  fits: z.record(z.enum(['cross-lap', 'through-tab']), z.array(z.object({fitDelta: z.number(), feel: Fit.nullable()}))),
  /** Failure loads, by specimen id: what broke and at what load (N; for racking, the hanging load at the arm's end). */
  // Files filled from the first template have no mechanism and call the tab racking test "racking": both are mapped.
  tests: z.array(z.preprocess(t => {
    if (!t || typeof t !== 'object') return t;
    const o = {...(t as Record<string, unknown>)};
    if (o.id === 'racking') o.id = 'tab-racking';
    if (o.mechanism === undefined && typeof o.joint === 'string' && typeof o.mode === 'string') o.mechanism = mechanismOf(o.joint as JointTypeId, o.mode) ?? undefined;
    return o;
  }, z.object({id: z.string(), joint: z.enum(['cross-lap', 'through-tab', 'seat-capture', 'tusk-tenon']), mode: z.string(), mechanism: z.enum(MECHANISMS), predicted: z.number().nullable(), units: z.enum(['N', 'N·m']), measured: z.number().positive().nullable()}))),
  relief: z.enum(['dogbone', 'tbone']).nullable().default(null),
  notes: z.string().default(''),
});
export type Calibration = z.infer<typeof Calibration>;

/**
 * A machine profile with a filled calibration: the measured thickness, the snug fit per joint type, the relief that
 * seated best, and factors (measured ÷ predicted, averaged per mechanism) for the mechanisms tested.
 */
export function loadCalibration(c: Calibration, file = 'calibration.json'): MachineProfile {
  const base = MACHINES[c.machine as MachineId], fit = {...base.fit}, factors: Partial<Record<Mechanism, number>> = {};
  for (const [joint, steps] of Object.entries(c.fits) as ['cross-lap' | 'through-tab', {fitDelta: number; feel: 'tight' | 'snug' | 'loose' | null}[]][]) {
    const snug = steps.filter(s => s.feel === 'snug');
    if (snug.length) {
      fit[joint] = base.fit[joint] + snug.reduce((a, s) => a + s.fitDelta, 0) / snug.length;
      // Seat capture cuts the same tab holes as a through-tab.
      if (joint === 'through-tab') fit['seat-capture'] = fit['through-tab'];
    }
  }
  const ratios = new Map<Mechanism, number[]>();
  for (const t of c.tests) {
    if (t.measured === null || !t.predicted) continue;
    const measured = LEVER_TESTS.has(t.id) ? (t.measured * L_ARM) / 1000 : t.measured;
    ratios.set(t.mechanism, [...(ratios.get(t.mechanism) ?? []), measured / t.predicted]);
  }
  for (const [k, rs] of ratios) factors[k] = rs.reduce((a, b) => a + b, 0) / rs.length;
  return {...base, tMeasured: c.tMeasured, fit, relief: base.process === 'cnc' ? c.relief ?? base.relief : base.relief, calibration: {file, date: c.date, factors}};
}
