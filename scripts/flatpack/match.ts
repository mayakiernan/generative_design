/**
 * The match op: the vision model traces one picture of a stool for a like-for-like replica (the top's outline from
 * above, each leg's silhouette, where each leg stands and which way it faces, proportions, edges, material) and
 * answers in the shared schema. It measures what it sees; the page builds the replica and the judge checks it, so
 * nothing here decides a design.
 */
import {z} from 'zod';
import {MAX_REQUEST_BYTES} from '../../src/flatpack/moodboard.js';
import {cleanRead, ReadProposal, type StoolRead} from '../../src/flatpack/stoolRead.js';
import {imageBlock, type Ask, type Usage} from './vision.js';

export const MatchRequest = z.object({
  op: z.literal('match'),
  picture: z.string().max(MAX_REQUEST_BYTES).regex(/^data:image\/(jpeg|png|webp);base64,/, 'the picture must be a data URL'),
});

const SYSTEM = `You trace a picture of a stool, side table or similar small piece so a maker can build a like-for-like replica of it: the same outline, the same legs in the same places, the same proportions. Measure what is in the picture as exactly as you can; do not tidy it up, simplify it or improve it, and do not plan how it will be built.

Work in the top's own frame: x along the top's longest direction, from -0.5 at one end to 0.5 at the other, y across it in the same units. Undo the perspective: trace the top as it would look from directly above, keeping any asymmetry (one end fuller, a flatter side). Say how the legs stand to each other seen from above (parallel, square to each other, crossing, spread round the centre, or a single support): this matters more than exact angles, and perspective makes legs at right angles look closer to parallel than they are. For each leg, say whether it is a slab or a post, and give where the middle of its top edge meets the underside of the top, which way its broad face runs seen from above, and its silhouette seen square-on to that face, keeping straight edges straight and curved edges curved, and its true width at the top and at the floor. A leg hidden behind another still counts; estimate it from what shows. Proportions are ratios read off the picture; the one size in millimetres is your best guess at the real height from the kind of piece and cues such as the floor or wall.

If the picture does not show such a piece, say so with isStool false and fill the rest as best you can.`;

export async function readMatch(ask: Ask, r: z.infer<typeof MatchRequest>): Promise<{read: StoolRead; model: string; usage: Usage}> {
  const out = await ask({
    schema: ReadProposal, system: SYSTEM, effort: 'high', maxTokens: 16000,
    content: [{type: 'text', text: 'The picture:'}, imageBlock(r.picture)],
  });
  return {read: cleanRead(out.parsed), model: out.model, usage: out.usage};
}
