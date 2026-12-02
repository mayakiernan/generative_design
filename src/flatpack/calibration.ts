/**
 * A filled calibration (from the test cuts in coupon.ts) and what it does to a machine profile: the measured sheet
 * thickness, the fit that felt snug per joint type, the relief that seated best, and capacity factors (measured ÷
 * predicted, per joint type and failure mode). No geometry here, so a brief can carry a calibration anywhere.
 */
import {z} from 'zod';
import {MACHINES, type JointTypeId, type MachineId, type MachineProfile} from './machine.js';

/** The lever arm of the racking specimen, mm. */
export const L_ARM = 200;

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
  /** Failure loads, by specimen id: what broke and at what load (N; for racking, the hanging load). */
  tests: z.array(z.object({id: z.string(), joint: z.enum(['cross-lap', 'through-tab', 'seat-capture', 'tusk-tenon']), mode: z.string(), predicted: z.number().nullable(), units: z.enum(['N', 'N·m']), measured: z.number().positive().nullable()})),
  relief: z.enum(['dogbone', 'tbone']).nullable().default(null),
  notes: z.string().default(''),
});
export type Calibration = z.infer<typeof Calibration>;

/**
 * A machine profile with a filled calibration: the measured thickness, the snug fit per joint type, the relief that
 * seated best, and factors (measured ÷ predicted, averaged per joint type and mode) for the capacities tested.
 */
export function loadCalibration(c: Calibration, file = 'calibration.json'): MachineProfile {
  const base = MACHINES[c.machine as MachineId], fit = {...base.fit}, factors: NonNullable<MachineProfile['calibration']['factors']> = {};
  for (const [joint, steps] of Object.entries(c.fits) as ['cross-lap' | 'through-tab', {fitDelta: number; feel: 'tight' | 'snug' | 'loose' | null}[]][]) {
    const snug = steps.filter(s => s.feel === 'snug');
    if (snug.length) {
      fit[joint] = base.fit[joint] + snug.reduce((a, s) => a + s.fitDelta, 0) / snug.length;
      // Seat capture cuts the same tab holes as a through-tab.
      if (joint === 'through-tab') fit['seat-capture'] = fit['through-tab'];
    }
  }
  const sums = new Map<string, number[]>();
  for (const t of c.tests) {
    if (t.measured === null || !t.predicted) continue;
    const measured = t.id === 'racking' ? (t.measured * L_ARM) / 1000 : t.measured;
    const k = `${t.joint}|${t.mode}`;
    sums.set(k, [...(sums.get(k) ?? []), measured / t.predicted]);
  }
  for (const [k, rs] of sums) {
    const [joint, mode] = k.split('|') as [JointTypeId, string];
    (factors[joint] ??= {})[mode] = rs.reduce((a, b) => a + b, 0) / rs.length;
  }
  // The racking test loads a through-tab; seat captures are tab joints too and share its hinge factor.
  if (factors['through-tab']?.['hinge moment'] && !factors['seat-capture']?.['hinge moment']) (factors['seat-capture'] ??= {})['hinge moment'] = factors['through-tab']['hinge moment'];
  return {...base, tMeasured: c.tMeasured, fit, relief: base.process === 'cnc' ? c.relief ?? base.relief : base.relief, calibration: {file, date: c.date, factors}};
}

