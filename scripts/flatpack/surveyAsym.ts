/**
 * The Stools Survey's agents for asymmetrical stools (Stools v2 has none; its v2design and v2fortify ops stay as they
 * are). An asymmetrical stool stands on 2 to 4 leg panels; each stands under the seat along a placement line the
 * designer drew on the seat seen from above. Both ops answer with numbers only, and the page rebuilds and checks every
 * answer, so nothing here decides geometry.
 *
 *   asymDesign   (Assemble)  move or turn legs, tabs per leg, seat scale, around drawings it may not change.
 *   asymFortify  (Strength)  where the strength check found it weak: add wood to the seat or a leg drawing, or move
 *                            or turn legs.
 *
 * And one for crossed and parallel stools:
 *
 *   surveyFortify (Strength) v2fortify's measured menu and plan, read the same way, for a check of sitting still only
 *                            and a reply in plain words.
 */
import {z} from 'zod';
import type {Ask, Usage} from './vision.js';
import {V2_FORTIFY_SYSTEM, V2FortifyAnswer, V2FortifyRequest} from './v2fortify.js';

const Num = z.number().finite();
const Pt = z.tuple([Num, Num]);
const Pts = z.array(Pt).max(300);
const Line = z.tuple([Pt, Pt]);
const History = z.array(z.object({role: z.enum(['user', 'agent']), text: z.string().max(2000)})).max(12);

const Material = z.object({
  material: z.enum(['plywood', 'hardwood']).optional(), species: z.string().max(30).optional(), method: z.enum(['laser', 'cnc']).optional(),
  bitMm: Num.optional(), tMm: Num, heightIn: Num, fullSize: z.boolean().optional(),
  sheetW: Num, sheetH: Num, sheets: z.array(z.object({w: Num, h: Num})).max(10).optional(),
});
const Seat = z.object({outline: Pts, width: Num, depth: Num, centre: Pt});
const Leg = z.object({
  name: z.string().max(20), outline: Pts, width: Num, height: Num,
  feet: z.array(Pt).max(12), topContacts: z.array(Pt).max(12),
  /** Legs drawn from one shared drawing: an addition to one is an addition to all of them. */
  sharedDrawing: z.boolean(),
});
const Current = z.object({lines: z.array(Line).min(2).max(4), tabs: z.union([z.literal(1), z.literal(2), z.literal(3)]), seatScale: Num});

const LineOut = z.object({from: z.object({x: Num, y: Num}), to: z.object({x: Num, y: Num})});

const FRAME = `An asymmetrical flat-pack stool: a seat (cut from sheet stock, seen from above) on 2 to 4 upright leg panels, each cut from its own drawing (legs marked sharedDrawing all come from one drawing). The material object gives the material, its thickness in mm, and whether it is cut on a laser or a CNC router.

Coordinates are inches. The seat's frame: x right, y up (away from the viewer) seen from above; its centre and size are given. A leg drawing's frame: u across the panel (0 is the drawing's centre line), z up from the floor; its feet and topContacts are the [from, to] spans along u where it meets the floor and the seat's underside.

Each leg stands on the seat along its placement line, [[x1, y1], [x2, y2]] in the seat's frame: the leg's centre line (u = 0) stands at the line's midpoint, and the leg's face runs along the line, u increasing from the first point toward the second (swapping the two points turns the leg around). The line's length does not matter, only its midpoint and direction (keep it about 2 in long). Two legs whose faces cross get interlocking slots where they cross; two parallel legs must not overlap. Each leg's top edge pushes tabs up through slots in the seat.

Make it stand: the feet should spread around the seat's middle, every leg's top must be under the seat with at least 3/8 in of seat beyond each slot, and the seat should not reach more than about 4 in past the feet. When material.fullSize is true, each leg needs about 3 in of flat floor contact and 3 in of contact with the seat along its top.`;

const VOICE = `The person you are talking to is taking part in a survey and has no woodworking or engineering background. Write every reply in two or three short, plain sentences: no jargon, no field names, no coordinates, no percentages.`;

const CORE = `CORE PRINCIPLE: always act in the way that changes the designer's design as little as possible. Prefer no change to a small change, a small change to a large one, and a change to where a leg stands over a change to a drawing. Never redraw, restyle or "improve" what the designer drew; change only what a rule or the designer's request requires, and say exactly what you changed and why.

${VOICE}`;

// ---------------------------------------------------------------- asymDesign (Assemble)

export const AsymDesignRequest = z.object({
  op: z.literal('asymDesign'),
  material: Material, seat: Seat, legs: z.array(Leg).min(2).max(4), current: Current,
  issues: z.array(z.string().max(400)).max(20), history: History, message: z.string().max(2000),
});

const DesignAnswer = z.object({
  lines: z.array(LineOut).min(2).max(4).describe('One placement line per leg, in the order given. Repeat a line unchanged to leave that leg where it is.'),
  tabs: z.union([z.literal(1), z.literal(2), z.literal(3)]).describe('The most tabs per leg into the seat.'),
  seatScale: Num.describe('Even scale of the seat drawing; 1 unless the designer asks or the stool cannot fit otherwise.'),
  reply: z.string().describe('Two or three plain sentences: what you changed and why, and anything you could not do.'),
});

const DESIGN_SYSTEM = `${CORE}

${FRAME}

You lay out the stool: you may move or turn any leg (its placement line), set the tabs per leg (1 to 3), and scale the seat evenly (only when the designer asks or it cannot fit otherwise). The drawings are fixed. When the designer asks for something, do it as closely as the rules allow and say what you changed. When the engine reports problems with the current layout, fix them first, moving the legs as little as you can; if only the drawings can fix a problem, say which and how, in plain words.`;

export async function askAsymDesign(ask: Ask, r: z.infer<typeof AsymDesignRequest>): Promise<{answer: z.infer<typeof DesignAnswer>; model: string; usage: Usage}> {
  const data = {material: r.material, seat: r.seat, legs: r.legs, current: r.current, problemsWithCurrentLayout: r.issues};
  const talk = r.history.map(h => `${h.role === 'user' ? 'Designer' : 'You'}: ${h.text}`).join('\n');
  const out = await ask({
    schema: DesignAnswer, system: DESIGN_SYSTEM, effort: 'medium', maxTokens: 12000,
    content: [{type: 'text', text: `The stool so far (JSON):\n${JSON.stringify(data)}\n\n${talk ? `Conversation so far:\n${talk}\n\n` : ''}${r.message ? `The designer now says: "${r.message}"` : 'Check the layout and fix any problems.'}`}],
  });
  return {answer: out.parsed, model: out.model, usage: out.usage};
}

// ---------------------------------------------------------------- asymFortify (Strength)

const LOCKS = ['spacing', 'seatSize', 'seatShape', 'legShape'] as const;
const Hot = z.object({part: z.string().max(40), where: Pt, frame: z.string().max(60), util: Num, mode: z.string().max(40), text: z.string().max(300)});

export const AsymFortifyRequest = z.object({
  op: z.literal('asymFortify'),
  material: Material.extend({stock: z.string().max(120).optional()}),
  weightLb: Num, seat: Seat, legs: z.array(Leg).min(2).max(4), current: Current,
  locks: z.array(z.enum(LOCKS)).max(4),
  adds: z.array(z.object({target: z.string().max(20), kind: z.enum(['thicken', 'fill']), at: Pt, r: Num, amount: Num})).max(30),
  check: z.object({worst: Num, tips: z.boolean(), hotspots: z.array(Hot).max(12)}),
  feedback: z.array(z.string().max(600)).max(12), history: History, message: z.string().max(2000),
});

const FortifyAdd = z.object({
  target: z.string().describe('"seat", or the name of a leg ("Leg 1", "Leg 2", ...).'),
  kind: z.enum(['thicken', 'fill']),
  at: z.object({x: Num, y: Num}).describe("Centre, inches in that drawing's own frame (the hotspot's where, when its frame is that drawing)."),
  r: Num.describe('Radius it may reach, inches (0.5 to 4).'),
  amount: Num.describe('thicken: how far to grow the edge; fill: half the widest notch to fill. Inches (0.1 to 1.5).'),
});
const FortifyAnswer = z.object({
  adds: z.array(FortifyAdd).max(6),
  lines: z.array(LineOut).min(2).max(4).nullable().describe('New placement lines, one per leg in order, only when moving or turning legs; otherwise null.'),
  tabs: z.union([z.literal(1), z.literal(2), z.literal(3)]).nullable(),
  reply: z.string().describe('Two or three plain sentences: what you changed and which weak spot each change is for. The page re-checks it and shows the result, so give no numbers.'),
});

const FORTIFY_SYSTEM = `${CORE}

${FRAME}

You strengthen the stool where a strength check found it weak, for a person of weightLb sitting still at the middle of the seat. The check reports a level per weak spot ("util"): 1 means the material is at its design strength, above 1 is over. Each hotspot says which part, where (in the frame named: the seat's frame, a leg's drawing frame, or the part's own), and how it fails. "tips" means the sitter's weight falls outside the feet.

What you may do (never what "locks" keeps: spacing keeps every leg where it is, seatShape and legShape keep those drawings without additions, seatSize keeps the seat's size):
- Add wood to a drawing near a weak spot: "thicken" grows the outline outward by amount within r of at (a wider neck, a fuller edge); "fill" fills notches and sharp inside corners narrower than twice amount within r of at. Wood is only ever added, never removed; additions stay below the seat line on legs and never change how many feet a leg has. An addition to a leg marked sharedDrawing goes on every leg cut from that drawing; say so.
- Move or turn legs (new placement lines) when the stool tips or the seat bends between legs that are too far apart.
- Set the tabs per leg into the seat (1 to 3) when the joints are weak.
Keep additions small and at the hotspots; fix the worst spot first. If nothing allowed can fix it, say so plainly and suggest thicker material. The "adds" already on the drawings are listed; do not repeat them. If feedback lists problems with your last answer, fix them.`;

export async function askAsymFortify(ask: Ask, r: z.infer<typeof AsymFortifyRequest>): Promise<{answer: z.infer<typeof FortifyAnswer>; model: string; usage: Usage}> {
  const {op: _op, history, message, ...data} = r;
  const talk = history.map(h => `${h.role === 'user' ? 'Designer' : 'You'}: ${h.text}`).join('\n');
  const out = await ask({
    schema: FortifyAnswer, system: FORTIFY_SYSTEM, effort: 'medium', maxTokens: 12000,
    content: [{type: 'text', text: `The stool and its strength check (JSON):\n${JSON.stringify(data)}\n\n${talk ? `Conversation so far:\n${talk}\n\n` : ''}${message ? `The designer says: "${message}"` : 'Strengthen the weakest spots, keeping everything locked.'}`}],
  });
  return {answer: out.parsed, model: out.model, usage: out.usage};
}

// ---------------------------------------------------------------- surveyFortify (Strength, crossed and parallel)

export const SurveyFortifyRequest = V2FortifyRequest.extend({op: z.literal('surveyFortify')});

const SurveyFortifyAnswer = V2FortifyAnswer.extend({
  reply: z.string().describe('Two or three short plain sentences: what you changed, in everyday words, and which weak spot each change is for; and, if the stool is still too weak, that thicker wood would fix it. No menu ids, no numbers: the page shows the re-checked result itself.'),
});

const SURVEY_FORTIFY_SYSTEM = `${V2_FORTIFY_SYSTEM.replace('It checks a person sitting at the middle of the seat, and the same person pushed sideways at seat height.', 'It checks a person sitting still at the middle of the seat (nothing else).')}

On this page: ${VOICE} Say what changed the way a person would see it (legs closer together, a crossbar between the legs, more tabs, wider legs where they were weak); never quote menu ids, levels or other numbers.`;

export async function askSurveyFortify(ask: Ask, r: z.infer<typeof SurveyFortifyRequest>): Promise<{answer: z.infer<typeof SurveyFortifyAnswer>; model: string; usage: Usage}> {
  const {op: _op, history, message, ...data} = r;
  const talk = history.map(h => `${h.role === 'user' ? 'Designer' : 'You'}: ${h.text}`).join('\n');
  const out = await ask({
    schema: SurveyFortifyAnswer, system: SURVEY_FORTIFY_SYSTEM, effort: 'medium', maxTokens: 12000,
    content: [{type: 'text', text: `The stool, its strength check and the measured options (JSON):\n${JSON.stringify(data)}\n\n${talk ? `Conversation so far:\n${talk}\n\n` : ''}${message ? `The designer says: "${message}"` : 'Strengthen the weakest spots, keeping everything protected and locked.'}`}],
  });
  return {answer: out.parsed, model: out.model, usage: out.usage};
}
