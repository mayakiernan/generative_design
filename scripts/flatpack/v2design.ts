/**
 * The v2design op (Stools v2): Claude lays out a stool around two drawings it may not change. The page sends the
 * measurements of the drawn seat and leg piece, the material, the current layout and the designer's message, plus
 * what the engine found wrong with the last layout; Claude answers with a layout (a handful of numbers and switches)
 * and a short reply. The engine on the page rebuilds and checks every answer, so nothing here decides geometry.
 */
import {z} from 'zod';
import type {Ask, Usage} from './vision.js';

const Num = z.number().finite();
const Pts = z.array(z.tuple([Num, Num])).max(400);

export const V2Layout = z.object({
  arrangement: z.enum(['parallel', 'cross', 'sides4']),
  turn: z.boolean(),
  cx: Num, cy: Num,
  spread: Num, spread2: Num, slide: Num,
  flip: z.boolean(),
  stretcher: z.object({on: z.boolean(), bottom: Num, top: Num}),
  tabs: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  seatScale: Num,
});
export type V2LayoutT = z.infer<typeof V2Layout>;

export const V2DesignRequest = z.object({
  op: z.literal('v2design'),
  material: z.object({sheetW: Num, sheetH: Num, tMm: Num, heightIn: Num, legCount: z.union([z.literal(2), z.literal(4)])}),
  seat: z.object({outline: Pts, width: Num, depth: Num, centre: z.tuple([Num, Num])}),
  leg: z.object({outline: Pts, width: Num, height: Num, feet: z.array(z.tuple([Num, Num])).max(12), topContacts: z.array(z.tuple([Num, Num])).max(12), solidAt: z.array(z.object({u: Num, z: z.array(z.tuple([Num, Num])).max(12)})).max(40), symmetric: z.boolean()}),
  arrangements: z.array(z.enum(['parallel', 'cross', 'sides4'])).max(3),
  current: V2Layout.nullable(),
  issues: z.array(z.string().max(400)).max(20),
  history: z.array(z.object({role: z.enum(['user', 'agent']), text: z.string().max(2000)})).max(12),
  message: z.string().max(2000),
});

const Answer = z.object({
  layout: V2Layout,
  reply: z.string().describe('Two or three plain sentences to the designer: what you set and why, and anything you could not do.'),
});

const SYSTEM = `You lay out a flat-pack plywood stool, cut on a laser from 1/4 in plywood, around two drawings by the designer: the seat seen from above and one leg piece seen square-on. Both drawings are fixed. The seat is cut exactly as drawn (you may only scale it evenly with seatScale, and only when the designer asks or it cannot fit otherwise), and every leg piece is cut exactly from the leg drawing. You choose only the layout. Keeping the designer's shapes is the whole point: never suggest changing them unless nothing else works, and then say so.

Coordinates are inches. The seat drawing's frame: x right, y up (away from the viewer) seen from above; its centre and size are given. A leg piece's frame: u across the piece (0 is the drawing's centre line), z up from the floor. Leg pieces stand upright under the seat, square to the seat's x or y axis, and their top edge pushes tabs up through slots in the seat.

Layout fields:
- arrangement: "parallel" (two identical pieces side by side in parallel planes, like a trestle, usually joined by a stretcher), "cross" (two pieces slotted into a + with a cross-lap where they cross), or "sides4" (four one-foot pieces in two pairs, each pair joined by a stretcher). Use only the arrangements listed as allowed: they are the ones that give the designer's number of feet with this leg drawing.
- turn: false stands the main pieces in planes of constant x (their faces look along x, so each piece runs along y); true turns the whole base a quarter turn.
- cx, cy: where the middle of the base sits under the seat (usually the seat's centre).
- spread: parallel, the distance between the two pieces' planes; sides4, between the two pairs. spread2 (sides4 only): between the two legs of a pair, along the pieces' planes. slide: parallel, moves both pieces along their length; cross, where the second piece crosses the first, measured along the first (0 is the middle). Ignored fields can be 0.
- flip: mirror the leg drawing (only matters if it is not symmetric; in sides4 the legs of a pair are already mirrored so their u > 0 side faces outward).
- stretcher: a plate between the pieces (parallel and sides4), from bottom to top inches above the floor. It joins each leg through a mortise at the leg's centre line (u = 0), so it must sit where the leg drawing is solid at u = 0 (see solidAt) with about 1/4 in of material above and below. A top at or above the seat's underside also tabs it into the seat, which stiffens the stool a lot. Turn it off only if the designer asks; without it the stool can rack.
- tabs: the most tabs per stretch of a piece's top edge (1 to 3).

Make it stand: the feet should spread under the seat's middle, every piece's top edge must be under the seat with at least 3/8 in of seat beyond each slot, the seat should not reach more than about 4 in past the feet, and every part has to nest on the sheet together. A good default puts the pieces about 55 to 70 percent of the seat's extent apart. When the designer asks for something (in their message), do it as closely as these rules allow and say what you changed. When the engine reports problems with the current layout, fix them first.`;

export async function askV2Design(ask: Ask, r: z.infer<typeof V2DesignRequest>): Promise<{layout: V2LayoutT; reply: string; model: string; usage: Usage}> {
  const data = {material: r.material, seat: r.seat, leg: r.leg, allowedArrangements: r.arrangements, currentLayout: r.current, problemsWithCurrentLayout: r.issues};
  const talk = r.history.map(h => `${h.role === 'user' ? 'Designer' : 'You'}: ${h.text}`).join('\n');
  const out = await ask({
    schema: Answer, system: SYSTEM, effort: 'medium', maxTokens: 12000,
    content: [{type: 'text', text: `The stool so far (JSON):\n${JSON.stringify(data)}\n\n${talk ? `Conversation so far:\n${talk}\n\n` : ''}${r.message ? `The designer now says: "${r.message}"` : 'Lay out the stool from these drawings.'}`}],
  });
  return {layout: out.parsed.layout, reply: out.parsed.reply, model: out.model, usage: out.usage};
}
