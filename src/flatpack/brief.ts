/**
 * A brief: one sheet, one machine, one load, a style, and what the base may be. Height is a result, not a gate,
 * unless the brief sets a band. Nothing here assumes a number of feet.
 */
import {z} from 'zod';
import {MACHINES, type MachineProfile} from './machine.js';
import {Calibration, loadCalibration} from './calibration.js';
import {Motif} from './motif-schema.js';
import {FAMILY_IDS} from './families.js';
import {MAX_REFS, refById} from './familyRefs.js';

export const IN = 25.4;
export const LBF = 4.448222;

export const Brief = z.object({
  title: z.string().max(200).default('Stool'),
  /** Style in words; optional when a moodboard is given. */
  vibe: z.string().max(600).default(''),
  /** A style family the design must belong to (families.ts); it leads, and the moodboard's motifs become theme details. */
  family: z.enum(FAMILY_IDS).optional(),
  /** Reference pictures of the family put first (familyRefs.ts ids); each becomes a must the critic checks with its picture. */
  familyRefs: z.array(z.string().max(40)).max(MAX_REFS).optional(),
  sheet: z.object({
    w: z.number().positive(), h: z.number().positive(), grain: z.enum(['x', 'y']).optional(),
    /** The sheet's own outline when it is not a rectangle (an offcut, a broken sheet, a disc): mm, y up, inside [0, w] × [0, h], so w and h are its bounds. */
    outline: z.array(z.tuple([z.number(), z.number()])).min(3).max(400).optional(),
    /** Kept clear inside the outline, on top of the machine's edge margin, for how precisely the outline was measured (mm). */
    inset: z.number().min(0).max(200).optional(),
    /**
     * Places on the sheet no part may cover (drill holes, cracks, nails…), in the same frame as the outline, each kept
     * `clear` mm away. A part's cut-out may still sit round one, and waste may cover it.
     */
    keepOut: z.array(z.object({kind: z.string().max(40), outline: z.array(z.tuple([z.number(), z.number()])).min(3).max(200), clear: z.number().min(0).max(100)})).max(60).optional(),
  }).refine(s => !s.outline || s.outline.every(([x, y]) => x >= -0.5 && y >= -0.5 && x <= s.w + 0.5 && y <= s.h + 0.5), {message: 'the sheet outline must lie inside its w × h bounds'}),
  machine: z.enum(['laser-6.35', 'cnc-12.7']),
  /**
   * 4: a 1:4 test model, cut on the laser from 1/4 in plywood, of a full-size stool cut on the CNC router from 1/2 in
   * plywood. The sheet and seat sizes are the model's; the load is the full-size stool's, and strength is judged on
   * the full-size stool (scale.ts). Absent for a full-size brief, so older briefs read exactly as before.
   */
  scale: z.literal(4).optional(),
  /** A test model's full-size stool is solid hardwood: which (machine.ts WOODS). Default white oak. */
  fullWood: z.enum(['white-oak', 'red-oak', 'sugar-maple', 'white-ash', 'black-walnut', 'black-cherry', 'yellow-birch']).optional(),
  /** Measured sheet thickness, if known (mm). */
  tMeasured: z.number().positive().nullable().default(null),
  load: z.object({kind: z.enum(['object', 'seated-adult']), N: z.number().positive(), label: z.string().max(120)}),
  seat: z.object({
    minWidth: z.number().positive().nullable().default(null),
    heightBand: z.tuple([z.number(), z.number()]).nullable().default(null),
  }).default({minWidth: null, heightBand: null}),
  base: z.object({
    contacts: z.union([z.number().int().positive(), z.tuple([z.number().int().positive(), z.number().int().positive()])]).optional(),
    kind: z.enum(['points', 'edges', 'face', 'any']).optional(),
  }).optional(),
  /** Motifs read from the moodboard and approved on the page; designs reach them with fp.motif(id). */
  motifs: z.array(Motif).default([]),
  /** A filled calibration from test cuts on this machine and sheet: measured thickness, fits, joint strengths. */
  calibration: Calibration.nullable().default(null),
}).refine(b => !b.familyRefs?.length || (!!b.family && b.familyRefs.every(id => refById(id)?.family === b.family)), {message: 'priority references must be pictures of the brief\'s style family', path: ['familyRefs']});
export type Brief = z.infer<typeof Brief>;
export type BriefInput = z.input<typeof Brief>;

export function parseBrief(b: BriefInput): Brief {
  const out = Brief.parse(b);
  if (out.scale && out.machine !== 'laser-6.35') throw new Error('a 1:4 test model is cut on the laser from 1/4 in plywood');
  return out;
}

/** The machine profile for a brief, with its measured thickness if given. */
export function machineFor(b: Brief): MachineProfile {
  if (b.calibration && b.calibration.machine !== b.machine) throw new Error(`the calibration is for ${b.calibration.machine}, but the brief is cut on ${b.machine}`);
  // A fresh copy every time: nothing that holds a profile can change the shared one.
  const m = structuredClone(b.calibration ? loadCalibration(b.calibration) : MACHINES[b.machine]) as MachineProfile;
  return b.tMeasured ? {...m, tMeasured: b.tMeasured} : m;
}

/** Face grain runs along the sheet's longer side unless the brief says otherwise. */
export const sheetGrain = (b: Brief): 'x' | 'y' => b.sheet.grain ?? (b.sheet.w >= b.sheet.h ? 'x' : 'y');

/** The sheet as nesting takes it: its bounds, grain, and its outline when it is not a rectangle. */
export interface KeepOut {kind: string; outline: [number, number][]; clear: number}
export interface SheetSpec {w: number; h: number; grain?: 'x' | 'y'; outline?: [number, number][]; inset?: number; keepOut?: KeepOut[]}
export function sheetOf(b: Brief): SheetSpec & {grain: 'x' | 'y'} {
  const {w, h, outline, inset, keepOut} = b.sheet;
  return {w, h, grain: sheetGrain(b), ...(outline ? {outline, ...(inset ? {inset} : {})} : {}), ...(keepOut?.length ? {keepOut} : {})};
}
/** The sheet in words: "610 × 610 mm sheet", or "irregular piece 610 × 480 mm across". */
export const sheetWords = (b: Pick<Brief, 'sheet'>) => `${b.sheet.outline ? `irregular piece ${b.sheet.w.toFixed(0)} × ${b.sheet.h.toFixed(0)} mm across` : `${b.sheet.w.toFixed(0)} × ${b.sheet.h.toFixed(0)} mm sheet`}${b.sheet.keepOut?.length ? ` with ${b.sheet.keepOut.length} defect${b.sheet.keepOut.length === 1 ? '' : 's'} kept clear` : ''}`;

/** Golden briefs used by tests and the page's examples. */
export const GOLDEN = {
  artDecoLaser: parseBrief({title: 'Art deco plant stool', vibe: 'art deco', sheet: {w: 24 * IN, h: 24 * IN}, machine: 'laser-6.35', load: {kind: 'object', N: 15 * LBF, label: '15 lb'}}),
  artDecoCnc: parseBrief({title: 'Art deco plant stool', vibe: 'art deco', sheet: {w: 24 * IN, h: 24 * IN}, machine: 'cnc-12.7', load: {kind: 'object', N: 15 * LBF, label: '15 lb'}}),
  seatedLaser: parseBrief({title: 'Stool for a seated adult', vibe: 'plain', sheet: {w: 24 * IN, h: 24 * IN}, machine: 'laser-6.35', load: {kind: 'seated-adult', N: 110 * 9.81, label: 'seated adult (110 kg)'}}),
};
