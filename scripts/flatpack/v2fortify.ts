/**
 * The v2fortify op (Stools v2, Strength step): Claude proposes how to strengthen a stool where the solver found it
 * weak, while keeping what the designer protected. It may only answer from a fixed menu: material added around a
 * point on the seat or leg pane (thicken an edge, or fill a notch or inside corner), and changes to layout numbers
 * that are not locked. The page clips every addition out of protected areas, refuses locked changes, re-solves, and
 * shows the result, so nothing here can break a protection.
 */
import {z} from 'zod';
import type {Ask, Usage} from './vision.js';

const Num = z.number().finite();
const Pt = z.tuple([Num, Num]);
const Pts = z.array(Pt).max(300);
const Box = z.tuple([Num, Num, Num, Num]);
const LOCKS = ['spacing', 'stretcher', 'keys', 'seatSize', 'seatShape', 'legShape'] as const;

export const FortifyAdd = z.object({
  target: z.enum(['seat', 'leg']),
  kind: z.enum(['thicken', 'fill']),
  at: z.object({x: Num, y: Num}).describe('Centre, pad inches in that drawing\'s frame.'),
  r: Num.describe('Radius it may reach, inches (0.5–4).'),
  amount: Num.describe('thicken: how far to grow the edge; fill: half the widest notch to fill. Inches (0.1–1.5).'),
  why: z.string(),
});
export const FortifyLayout = z.object({
  spread: Num.nullable(), slide: Num.nullable(), turn: z.boolean().nullable(),
  stretcher: z.object({on: z.boolean(), bottom: Num, top: Num, along: Num.nullable()}).nullable(),
  tusk: z.boolean().nullable(), seatScale: Num.nullable(), tabs: z.union([z.literal(1), z.literal(2), z.literal(3)]).nullable(),
});

const Hot = z.object({part: z.string().max(40), role: z.string().max(20), where: Pt, frame: z.string().max(40), util: Num, mode: z.string().max(40), text: z.string().max(300)});
export const V2FortifyRequest = z.object({
  op: z.literal('v2fortify'),
  material: z.object({tMm: Num, heightIn: Num, structure: z.enum(['parallel', 'crossed']), material: z.enum(['plywood', 'hardwood']).optional(), species: z.string().max(30).optional(), stock: z.string().max(120).optional(), method: z.enum(['laser', 'cnc']).optional(), bitMm: Num.optional(), sheetW: Num, sheetH: Num, sheets: z.array(z.object({w: Num, h: Num})).max(10).optional()}),
  weightLb: Num,
  seat: z.object({outline: Pts, width: Num, depth: Num}),
  leg: z.object({outline: Pts, width: Num, height: Num}),
  layout: z.record(z.string(), z.unknown()),
  locks: z.array(z.enum(LOCKS)).max(6),
  protect: z.array(z.object({target: z.enum(['seat', 'leg']), box: Box})).max(30),
  adds: z.array(z.object({target: z.enum(['seat', 'leg']), kind: z.enum(['thicken', 'fill']), at: Pt, r: Num, amount: Num})).max(30),
  cases: z.array(z.object({id: z.string().max(10), label: z.string().max(60), worst: Num, tips: z.boolean().optional(), hotspots: z.array(Hot).max(12)})).max(3),
  feedback: z.array(z.string().max(400)).max(12),
  history: z.array(z.object({role: z.enum(['user', 'agent']), text: z.string().max(2000)})).max(12),
  message: z.string().max(2000),
});

const Answer = z.object({
  adds: z.array(FortifyAdd).max(6),
  layout: FortifyLayout,
  reply: z.string().describe('Two to four plain sentences: what you changed, which weak spots it should help, what you left alone because it is protected or locked, and anything that cannot be fixed this way.'),
});

const SYSTEM = `CORE PRINCIPLE: always act in the way that changes the designer's design as little as possible. Prefer no change to a small change, a small change to a large one, and a change to the layout over a change to a drawing. Never redraw, restyle or "improve" what the designer drew; change only what a rule or the designer's request requires, and say exactly what you changed and why.

You strengthen a flat-pack stool (sheet stock cut on a laser or CNC router, slots and tabs; the material object gives the material, its thickness in mm and the cutting method) where a strength check found it weak, while keeping what the designer wants kept. The check reports utilisation per weak spot: 1.0 means the material (material.stock names it) is at its design strength, above 1 is over; for tipping it is the push's overturning moment over what the sitter's weight holds it down with. It checks a person sitting at the middle of the seat, and the same person pushed sideways at seat height. Results are estimates with uncalibrated strengths.

What usually breaks a flat-pack stool, especially in thin stock, and what helps:
- Seat bending (the seat sags between the leg lines): bring the supports closer to where people sit (spread smaller so the legs sit nearer the middle, or the reverse if the seat overhangs too far), or run the stretcher up to the seat's underside (stretcher.top at or above the seat line) so it holds the seat up in the middle. Adding material to the seat outline barely helps bending.
- Sideways bending of a leg when the stool is pushed across its plane (parallel stools): a stretcher that tabs into the seat shortens the lever a lot; a taller stretcher, or thickening the leg near the floor and near the stretcher, helps. Keyed tusk tenons keep the stretcher tight. Set stretcher.along to a sideways offset in inches from the leg centre line, or null to preserve the existing offset.
- Buckling at a narrow neck, and in-plane stress at narrow necks, arches and slot ends: thicken the leg there, or fill sharp inside corners (fill with a small amount rounds them).
- Tipping when pushed sideways: the feet must reach about 0.28 × the seat height from the seat's middle in every direction. Spread the legs wider that way (spread for a parallel stool, across the legs), or widen the leg pane near the floor (thicken at the feet) for the direction along the panes. A smaller seat does not help tipping.
- Tab bending: a leg pushed across its plane carries its sideways moment into the seat through its tabs. A crossbar between the legs (stretcher on) takes most of it; more or wider tabs (tabs: 2 or 3) help too.
- Crossbar joint: the crossbar holds the legs square through its two end joints. Flush tenons hold very little moment; keyed tusk tenons (tusk true) hold far more. A crossbar that reaches the seat (stretcher.top at the seat line) removes most of the bending.
- Solid hardwood is very weak across its grain: a hardwood seat must span between the legs with its grain (the engine does that), and legs cut across the grain (the check says so) are much weaker; there is nothing to add for that, say so.

You may only answer with:
- adds: material added to the seat or the leg pane, each a circle of radius r (inches) around a point in that drawing's own frame (pad inches; the leg pane's frame has x across, 0 at its centre line, and y up from the floor; the seat's has x right and y back). "thicken" grows the outline outward by amount within the circle; "fill" fills notches and inside corners narrower than twice amount within the circle. Additions to the leg pane change both legs (they are cut from one drawing). Keep them small and local: the designer drew these shapes and wants them kept.
- layout: new values for unlocked layout numbers, null for anything you leave alone.

Rules that the page enforces anyway: no addition enters a protected box (they are cut away), nothing locked changes, a leg keeps its number of feet, and the drawings themselves are never redrawn. So never propose changing a protected area or a locked aspect; say so in the reply if the fix would need it. Prefer the fewest, smallest changes that bring the worst spots toward 1 or below, starting with the worst. If the designer asks for something, do that within these limits. If feedback lists problems with your last proposal, fix them.`;

export async function askV2Fortify(ask: Ask, r: z.infer<typeof V2FortifyRequest>): Promise<{answer: z.infer<typeof Answer>; model: string; usage: Usage}> {
  const {op: _op, history, message, ...data} = r;
  const talk = history.map(h => `${h.role === 'user' ? 'Designer' : 'You'}: ${h.text}`).join('\n');
  const out = await ask({
    schema: Answer, system: SYSTEM, effort: 'medium', maxTokens: 12000,
    content: [{type: 'text', text: `The stool and its strength check (JSON):\n${JSON.stringify(data)}\n\n${talk ? `Conversation so far:\n${talk}\n\n` : ''}${message ? `The designer says: "${message}"` : 'Strengthen the weakest spots, keeping everything protected and locked.'}`}],
  });
  return {answer: out.parsed, model: out.model, usage: out.usage};
}
