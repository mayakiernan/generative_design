/**
 * Defects on a reclaimed sheet: what the page sends the vision model (a top-down map of the sheet with an inch grid
 * and numbered candidate spots found by colour), and what comes back (each candidate named, or dismissed as grain
 * or shadow, plus any defect the colour pass missed). Shared by the page and the server, so both read one schema.
 */
import {z} from 'zod';

export const DEFECT_KINDS = ['hole', 'crack', 'split', 'knot', 'rot', 'delamination', 'missing', 'metal', 'stain', 'paint', 'dent', 'scratch', 'other'] as const;
export const DefectKind = z.enum(DEFECT_KINDS);
export type DefectKind = z.infer<typeof DefectKind>;

export const DEFECT_LABEL: Record<DefectKind, string> = {
  hole: 'Hole', crack: 'Crack', split: 'Split', knot: 'Knot', rot: 'Rot', delamination: 'Delaminated veneer', missing: 'Missing chunk',
  metal: 'Nail, screw or staple', stain: 'Stain', paint: 'Paint or finish', dent: 'Dent', scratch: 'Scratch', other: 'Other',
};
/** Short names for counting: one and many. */
export const DEFECT_COUNT: Record<DefectKind, [string, string]> = {
  hole: ['hole', 'holes'], crack: ['crack', 'cracks'], split: ['split', 'splits'], knot: ['knot', 'knots'], rot: ['patch of rot', 'patches of rot'],
  delamination: ['delaminated patch', 'delaminated patches'], missing: ['missing chunk', 'missing chunks'], metal: ['nail or screw', 'nails or screws'],
  stain: ['stain', 'stains'], paint: ['painted patch', 'painted patches'], dent: ['dent', 'dents'], scratch: ['scratch', 'scratches'], other: ['other mark', 'other marks'],
};
/** Kinds that weaken a part cut across them; kept clear unless the user says otherwise. */
export const STRUCTURAL: ReadonlySet<DefectKind> = new Set(['hole', 'crack', 'split', 'rot', 'delamination', 'missing', 'metal']);

/** A spot the colour pass found, as a box on the sheet in inches (from its top-left corner, y down, as in the map). */
export const Candidate = z.object({id: z.number().int().min(1).max(99), x: z.number().min(0).max(400), y: z.number().min(0).max(400), w: z.number().min(0).max(400), h: z.number().min(0).max(400), dark: z.boolean()});
export type Candidate = z.infer<typeof Candidate>;

/** What the vision model answers. */
export const DefectsProposal = z.object({
  candidates: z.array(z.object({
    id: z.number().describe('The candidate number as given.'),
    defect: z.boolean().describe('True for a real defect; false for wood grain, a veneer seam, a shadow, glare, the paper or the marker.'),
    kind: DefectKind,
    structural: z.boolean().describe('True when it weakens a part cut across it (through-holes, cracks, splits, rot, delamination, missing chunks, metal); false for surface marks.'),
    note: z.string().describe('A few words: what it is and how big.'),
  })),
  missed: z.array(z.object({
    kind: DefectKind, structural: z.boolean(),
    x: z.number().describe('Left edge of a box round it, inches from the sheet’s left, read off the grid.'),
    y: z.number().describe('Top edge, inches from the sheet’s top.'),
    w: z.number().describe('Width in inches.'), h: z.number().describe('Height in inches.'),
    note: z.string(),
  })).describe('Defects the numbered boxes miss. Leave empty when there are none.'),
  summary: z.string().describe('One or two sentences on the sheet’s condition.'),
});
export type DefectsProposal = z.infer<typeof DefectsProposal>;

/** The answer as the page uses it: ids that were sent, boxes on the sheet, short notes. */
export interface DefectsRead {
  candidates: {id: number; defect: boolean; kind: DefectKind; structural: boolean; note: string}[];
  missed: {kind: DefectKind; structural: boolean; x: number; y: number; w: number; h: number; note: string}[];
  summary: string;
}

/** Keep only what can be trusted: candidates that were sent (once each), missed boxes clamped onto the sheet. */
export function cleanDefects(p: DefectsProposal, sent: Candidate[], sheet: {w: number; h: number}): DefectsRead {
  const ids = new Set(sent.map(c => c.id)), seen = new Set<number>();
  const candidates = p.candidates.filter(c => ids.has(c.id) && !seen.has(c.id) && seen.add(c.id)).map(c => ({...c, note: c.note.trim().slice(0, 200)}));
  const missed = p.missed.flatMap(m => {
    const x0 = Math.max(0, Math.min(sheet.w, m.x)), y0 = Math.max(0, Math.min(sheet.h, m.y));
    const x1 = Math.max(0, Math.min(sheet.w, m.x + Math.max(0, m.w))), y1 = Math.max(0, Math.min(sheet.h, m.y + Math.max(0, m.h)));
    return x1 - x0 >= 0.1 && y1 - y0 >= 0.1 ? [{kind: m.kind, structural: m.structural, x: x0, y: y0, w: x1 - x0, h: y1 - y0, note: m.note.trim().slice(0, 200)}] : [];
  }).slice(0, 20);
  return {candidates, missed, summary: p.summary.trim().slice(0, 400)};
}
