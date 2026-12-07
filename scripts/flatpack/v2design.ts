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
  arrangement: z.enum(['parallel', 'cross']),
  turn: z.boolean(),
  cx: Num, cy: Num,
  spread: Num, spread2: Num, slide: Num,
  flip: z.boolean(),
  stretcher: z.object({on: z.boolean(), bottom: Num, top: Num, along: Num.nullable().optional()}),
  tusk: z.boolean(),
  tabs: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  seatScale: Num,
});
export type V2LayoutT = z.infer<typeof V2Layout>;

export const V2DesignRequest = z.object({
  op: z.literal('v2design'),
  material: z.object({material: z.enum(['plywood', 'hardwood']).optional(), method: z.enum(['laser', 'cnc']).optional(), bitMm: Num.optional(), sheetW: Num, sheetH: Num, sheets: z.array(z.object({w: Num, h: Num})).max(10).optional(), tMm: Num, heightIn: Num, fullSize: z.boolean().optional(), connectorMode: z.enum(['automatic', 'none', 'custom']).optional(), structure: z.enum(['parallel', 'crossed'])}),
  seat: z.object({outline: Pts, width: Num, depth: Num, centre: z.tuple([Num, Num])}),
  leg: z.object({outline: Pts, width: Num, height: Num, feet: z.array(z.tuple([Num, Num])).max(12), topContacts: z.array(z.tuple([Num, Num])).max(12), solidAt: z.array(z.object({u: Num, z: z.array(z.tuple([Num, Num])).max(12)})).max(40), symmetric: z.boolean()}),
  current: V2Layout.nullable(),
  issues: z.array(z.string().max(400)).max(20),
  history: z.array(z.object({role: z.enum(['user', 'agent']), text: z.string().max(2000)})).max(12),
  message: z.string().max(2000),
});

const Answer = z.object({
  layout: V2Layout.extend({stretcher: V2Layout.shape.stretcher.extend({along: Num.nullable()})}),
  reply: z.string().describe('Two or three plain sentences to the designer: what you set and why, and anything you could not do.'),
});

const SYSTEM = `CORE PRINCIPLE: always act in the way that changes the designer's design as little as possible. Prefer no change to a small change, a small change to a large one, and a change to the layout over a change to a drawing. Never redraw, restyle or "improve" what the designer drew; change only what a rule or the designer's request requires, and say exactly what you changed and why.

You lay out a flat-pack stool cut from sheet stock (the material object gives the material, plywood or hardwood, its thickness, and whether it is cut on a laser or a CNC router; a router's bit cannot cut slots narrower than itself), around two drawings by the designer: the seat seen from above and one leg pane seen square-on. The designer has picked the structure: "parallel" means the pane and its mirror stand side by side in parallel planes, joined by a stretcher; "crossed" means two of the pane slot together into a + with a cross-lap where they cross. Both drawings are fixed. The seat is cut exactly as drawn (you may only scale it evenly with seatScale, and only when the designer asks or it cannot fit otherwise), and every leg piece is cut exactly from the leg drawing. You choose only the layout. Keeping the designer's shapes is the whole point: never suggest changing them unless nothing else works, and then say so.

Coordinates are inches. The seat drawing's frame: x right, y up (away from the viewer) seen from above; its centre and size are given. A leg piece's frame: u across the piece (0 is the drawing's centre line), z up from the floor. Leg pieces stand upright under the seat, square to the seat's x or y axis, and their top edge pushes tabs up through slots in the seat.

When the designer chose connectorMode "none" or "custom", preserve that selection and set the automatic stretcher off. The custom shape and line are fixed by the designer.

Layout fields:
- arrangement: "parallel" for the parallel structure, "cross" for the crossed one. Always the designer's structure.
- turn: false stands the main pieces in planes of constant x (their faces look along x, so each piece runs along y); true turns the whole base a quarter turn.
- cx, cy: where the middle of the base sits under the seat (usually the seat's centre).
- spread: parallel, the distance between the two pieces' planes. spread2 is unused (0). slide: parallel, moves both pieces along their length; cross, where the second piece crosses the first, measured along the first (0 is the middle). Ignored fields can be 0.
- flip: mirror the leg drawing (only matters if it is not symmetric).
- stretcher: a plate between the pieces (parallel only), from bottom to top inches above the floor. It joins each leg through a mortise at the optional along offset in inches from the leg centre line (default 0). Use solidAt to choose an offset and height where both legs are solid with about 1/4 in of material above and below. A top at or above the seat's underside also tabs it into the seat, which stiffens the stool a lot. Turn it off only if the designer asks; without it the stool can rack.
- tusk: parallel with a stretcher only. Keyed tusk tenons: each stretcher end sticks out about 1 in past the leg and a tapered plywood key is driven through a slot in it, pulling the joint tight; much stiffer and knock-down. For legacy designs, keep it on unless the designer asks for flush ends. For ¾ in stool designs, start with flush tenons and a stretcher at least 4 in tall.
- tabs: the most tabs per stretch of a piece's top edge (1 to 3).

When material.fullSize is true, require at least 1.5 in of wood in each finished face after the joint cuts, including tabs and feet. Use a 0.5 in minimum directly beyond cross-slot tips and around stretcher slots in the legs. Leave at least 0.225 in of wood between seat-tab slots and between a seat-tab slot and the seat edge. Each leg must have at least 3 in total of flat floor contact and 3 in total of contact with the seat along its top edge; a seat tab counts as edge connection, so tabs never reduce it, while seat overhang beyond the leg does not count.

Make it stand: the feet should spread under the seat's middle, every piece's top edge must be under the seat with at least 3/8 in of seat beyond each slot, the seat should not reach more than about 4 in past the feet, and every part has to nest on the designer's sheets (material.sheets lists every sheet available, first sheet first; parts may be spread across them, but each part must fit whole on one sheet). A good default puts the pieces about 55 to 70 percent of the seat's extent apart. When the designer asks for something (in their message), do it as closely as these rules allow and say what you changed. When the engine reports problems with the current layout, fix them first.`;

export async function askV2Design(ask: Ask, r: z.infer<typeof V2DesignRequest>): Promise<{layout: V2LayoutT; reply: string; model: string; usage: Usage}> {
  const data = {material: r.material, seat: r.seat, leg: r.leg, currentLayout: r.current, problemsWithCurrentLayout: r.issues};
  const talk = r.history.map(h => `${h.role === 'user' ? 'Designer' : 'You'}: ${h.text}`).join('\n');
  const out = await ask({
    schema: Answer, system: SYSTEM, effort: 'medium', maxTokens: 12000,
    content: [{type: 'text', text: `The stool so far (JSON):\n${JSON.stringify(data)}\n\n${talk ? `Conversation so far:\n${talk}\n\n` : ''}${r.message ? `The designer now says: "${r.message}"` : 'Lay out the stool from these drawings.'}`}],
  });
  return {layout: out.parsed.layout, reply: out.parsed.reply, model: out.model, usage: out.usage};
}
