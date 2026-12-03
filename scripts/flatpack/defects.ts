/**
 * The defects op: the vision model reads a top-down map of a reclaimed sheet. It names each spot the page's colour
 * pass found (or dismisses it as grain, shadow or the marker) and adds any defect the pass missed, boxed in inches
 * off the map's grid. The page keeps the colour pass's own shapes for the spots it found; the model's boxes are
 * used only for what it adds, and marked approximate.
 */
import {z} from 'zod';
import {Candidate, cleanDefects, DefectsProposal, type DefectsRead} from '../../src/flatpack/defects.js';
import {MAX_REQUEST_BYTES} from '../../src/flatpack/moodboard.js';
import {imageBlock, type Ask, type Usage} from './vision.js';

export const DefectsRequest = z.object({
  op: z.literal('defects'),
  map: z.string().max(MAX_REQUEST_BYTES).regex(/^data:image\/(jpeg|png|webp);base64,/, 'the map must be a data URL'),
  sheet: z.object({w: z.number().positive().max(400), h: z.number().positive().max(400)}),
  candidates: z.array(Candidate).max(40),
});

const SYSTEM = `You inspect reclaimed plywood for a maker who will cut flat-pack furniture parts from it on a laser cutter or CNC router. You see a top-down map of one sheet: everything outside the sheet is grey, thin lines are an inch grid, and the bold lines every 6 inches are numbered along the top and left in inches from the sheet's top-left corner. A white printed page with a black-and-white square on it is the scale marker, not a defect. Numbered yellow boxes mark spots a colour pass found; many are only wood grain, knots in the face veneer that are sound, veneer seams, shadows or glare.

For every numbered box: say whether it is a real defect, what kind, and whether it is structural (it would weaken a part cut across it: a hole through the sheet, a crack or split, rot, delamination, a missing chunk, or metal such as a nail, screw, staple or broken bolt) or only on the surface (a stain, paint, a shallow dent or scratch, a tight sound knot). Call metal "metal" whenever you can see a nail head, screw or staple: a laser cannot cut it and a router bit hitting it is dangerous. Then list any defect the boxes miss, as a box in inches read off the grid; leave that list empty rather than guess. Be plain and brief.`;

export async function readDefects(ask: Ask, r: z.infer<typeof DefectsRequest>): Promise<DefectsRead & {model: string; usage: Usage}> {
  const lines = r.candidates.map(c => `#${c.id}: box from (${c.x.toFixed(1)}, ${c.y.toFixed(1)}) in, ${c.w.toFixed(1)} × ${c.h.toFixed(1)} in${c.dark ? ', darker than the wood' : ''}`);
  const out = await ask({
    schema: DefectsProposal, system: SYSTEM, effort: 'low', maxTokens: 6000,
    content: [
      {type: 'text', text: `The sheet is ${r.sheet.w.toFixed(1)} × ${r.sheet.h.toFixed(1)} in across.${lines.length ? `\nNumbered boxes:\n${lines.join('\n')}` : '\nThe colour pass found no spots.'}\nThe map:`},
      imageBlock(r.map),
    ],
  });
  return {...cleanDefects(out.parsed, r.candidates, r.sheet), model: out.model, usage: out.usage};
}
