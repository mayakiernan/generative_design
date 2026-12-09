/**
 * The v2fortify op (Stools v2, Strength step): Claude chooses how to strengthen a stool where the solver found it
 * weak, while keeping what the designer protected. The page has already tried every change the designer allows on the
 * solver and measured it, and built a plan from those measurements; Claude picks from that measured menu (usually the
 * plan, or less of it), follows the designer's words, and explains. The page applies the choice, clips additions out
 * of protected areas, refuses locked changes, re-checks it, and keeps the original if it is not better.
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
const Level = z.object({mode: z.string().max(40), level: z.string().max(12)});
const Option = z.object({id: z.string().max(40), change: z.string().max(200), cost: Num, worst: z.string().max(12), effect: z.string().max(400), error: z.string().max(200).optional()});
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
  /** Measured levels of each failure mode now (the worst over both load cases). */
  now: z.array(Level).max(20).optional(),
  /** Each allowed change tried alone, with its estimated effect. */
  menu: z.array(Option).max(40).optional(),
  /** The page's plan: menu ids in order, and its measured result. */
  plan: z.object({ids: z.array(z.string().max(40)).max(8), worst: z.string().max(12), effect: z.string().max(600), worse: z.string().max(400)}).optional(),
  /** Thicker stock, measured with the plan: what the designer could choose on the Material step. */
  stock: z.array(z.object({label: z.string().max(400), worst: z.string().max(12)})).max(3).optional(),
  feedback: z.array(z.string().max(600)).max(12),
  history: z.array(z.object({role: z.enum(['user', 'agent']), text: z.string().max(2000)})).max(12),
  message: z.string().max(2000),
});

const Answer = z.object({
  moves: z.array(z.string()).max(8).describe('Ids from the menu to apply, in order. Usually the plan\'s ids, or fewer of them.'),
  adds: z.array(FortifyAdd).max(6).describe('Extra material only when the designer asks for something the menu does not cover; usually empty.'),
  layout: FortifyLayout.describe('Layout numbers only when the designer asks for something the menu does not cover; otherwise all null.'),
  reply: z.string().describe('Two or three short plain sentences for the designer: what you changed, in words, and which weak spot each change is for; what got worse, if anything; and, if the stool is still over its strength, what would fix it (the stock option with its number). The page appends the re-checked numbers itself, so do not list them.'),
});

const SYSTEM = `CORE PRINCIPLE: always act in the way that changes the designer's design as little as possible. Prefer no change to a small change, a small change to a large one, and a change to the layout over a change to a drawing. Never redraw, restyle or "improve" what the designer drew; change only what a rule or the designer's request requires, and say exactly what you changed and why.

You strengthen a flat-pack stool (sheet stock cut on a laser or CNC router, slots and tabs; the material object gives the material, its thickness in mm and the cutting method) where a strength check found it weak, while keeping what the designer wants kept. The check reports a level per weak spot: 100% means the material (material.stock names it) is at its design strength, above is over; for tipping it is the push's overturning moment over what the sitter's weight holds it down with. It checks a person sitting at the middle of the seat, and the same person pushed sideways at seat height. Results are estimates with uncalibrated strengths.

The page has already done the measuring. "now" gives the level of each failure mode today. "menu" lists every change the designer allows (locked aspects, protected areas and changes this kind of stool cannot have are already left out), each tried alone on the strength check, with its estimated effect on each mode ("effect") and the worst spot after it ("worst"); options with "error" break a rule and cannot be used. "plan" is the page's choice: menu ids applied together, cheapest first, checked on the full strength check ("effect" is measured, "worse" lists anything that got worse). "stock" says what thicker stock would give with the plan; the designer chooses stock on the Material step, so you can only suggest it.

How to choose:
- With no request from the designer, take the plan's ids as they are: the page already chose the fewest and smallest changes that bring the worst spot to 95% or below, and it measured them together. Do not add your own guesses.
- With a request, do what it asks using menu ids where they fit, and say what the menu measured for them. Use "adds" or "layout" only for what the menu cannot express, keep it small and local, and say it is not yet measured (the page will check it).
- Effects interact: a crossbar run up to the seat takes the sideways push off the tabs and joints, but its tabs cut mortises into the seat's middle, right under the sitter, and the seat can bend more. Keyed tusk tenons hold the crossbar far better than flush ones. Wider spread fights tipping but lengthens the seat's span. Trust the measured effects over these notes.
- If the plan is empty or the stool is still over 100% after it, say plainly that nothing the designer allows fixes it, name the spot that stays over, and give the stock option with its number. Do not invent changes to look busy.
- In the reply, say what changed in plain words; the page adds the re-checked numbers. If you quote a number, quote only one you were given. Never promise an effect you were not given.

Rules the page enforces anyway: nothing enters a protected box, nothing locked changes, a leg keeps its number of feet, the drawings are never redrawn, and a result that is not better than the original is not applied. If feedback lists problems with your last choice, fix them.`;

export async function askV2Fortify(ask: Ask, r: z.infer<typeof V2FortifyRequest>): Promise<{answer: z.infer<typeof Answer>; model: string; usage: Usage}> {
  const {op: _op, history, message, ...data} = r;
  const talk = history.map(h => `${h.role === 'user' ? 'Designer' : 'You'}: ${h.text}`).join('\n');
  const out = await ask({
    schema: Answer, system: SYSTEM, effort: 'medium', maxTokens: 12000,
    content: [{type: 'text', text: `The stool, its strength check and the measured options (JSON):\n${JSON.stringify(data)}\n\n${talk ? `Conversation so far:\n${talk}\n\n` : ''}${message ? `The designer says: "${message}"` : 'Strengthen the weakest spots, keeping everything protected and locked.'}`}],
  });
  return {answer: out.parsed, model: out.model, usage: out.usage};
}

/** For the Stools Survey's own op (surveyAsym.ts), which reads the same measured options in plainer words. */
export {Answer as V2FortifyAnswer, SYSTEM as V2_FORTIFY_SYSTEM};
