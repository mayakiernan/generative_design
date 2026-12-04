// The critic's Claude calls: directions before a run, a verdict per criterion on a finished candidate's renders,
// and pairwise comparisons for the ranking. Each is one structured-output request through an Ask, so the server
// (POST /api/stools) and the command line share them, and tests replay recorded answers.
import {FAMILY_IDS, familyOf, familyText, THEME_NOTE, type FamilyId} from '../../src/flatpack/families.js';
import {cleanRefs} from '../../src/flatpack/familyRefs.js';
import {z} from 'zod';
import {CRITIC_MAX_TOKENS, PAIRWISE_MAX_TOKENS} from '../../src/flatpack/review.js';
import {CRITIC_VIEWS, CriticAnswer, DirectionsAnswer, normalizeDirections, normalizeVerdicts, PairwiseAnswer, type CriticView, type Verdict} from '../../src/flatpack/critic.js';
import {Criterion} from '../../src/flatpack/criteria.js';
import {Motif, Synthesis} from '../../src/flatpack/motif-schema.js';
import {costOf, imageBlock, type Ask, type Content} from './vision.js';

const PLYWOOD = `The stool is cut from one sheet of plywood on a laser cutter or CNC router: flat plates, upright or lying flat, joined by slots, tabs and wedges from the same sheet. Style lives in plate outlines, cutouts and proportions; there is no carving, colour or texture.`;

const CRITIC_SYSTEM = `You judge renders of a candidate flat-pack stool against a fixed checklist written before any candidate existed. ${PLYWOOD}

You see only renders, each labelled with its view name: clay (form only), plywood, an exploded view and a normals view, and sometimes more. You never see the design's code or numbers. Whether it stands, carries its load or nests is checked elsewhere; judge only what the checklist asks.

For every criterion give exactly one verdict:
- met: the renders show it. evidence: the view name(s) and what you see there.
- violated: the renders show it is not so. evidence as above, and repair: one concrete change in design terms (which plate, what outline or cutout) that would meet it.
- unobservable: no view you were given settles it. evidenceRequest: the one extra view that would (from: ${CRITIC_VIEWS.join(', ')}); otherwise empty.
Criteria marked "must not" are met when the thing is absent. For a criterion that cites a moodboard region you are also shown that region's picture: judge whether the stool carries the same idea as it would come out in flat plywood, not whether it copies the photo.
Be strict on musts. Use only view names you were given in evidence. overall: two sentences on how the candidate reads against the brief.`;

export interface ViewImage {name: CriticView; image: string}
export interface CropImage {criterion: string; image: string}

/** One critic round. Earlier verdicts, if any, are given so a second round can settle what the first could not. */
export async function askCritic(ask: Ask, criteria: Criterion[], views: ViewImage[], crops: CropImage[], previous: Verdict[] | null) {
  const content: Content = [{type: 'text', text: `Checklist:\n${criteria.map(c => `- ${c.id} (${c.weight}): ${c.polarity === 'avoid' ? 'must not: ' : ''}${c.text}${c.source.kind === 'region' ? ' [cites a moodboard region; its picture follows the renders]' : ''}`).join('\n')}`}];
  for (const v of views) { content.push({type: 'text', text: `View: ${v.name}`}); content.push(imageBlock(v.image)); }
  for (const c of crops) { content.push({type: 'text', text: `Moodboard region cited by ${c.criterion}:`}); content.push(imageBlock(c.image)); }
  if (previous) content.push({type: 'text', text: `Your verdicts from the first round (the views you asked for are now included):\n${previous.map(v => `- ${v.criterion}: ${v.verdict}${v.evidence[0] ? ` (${v.evidence[0].view}: ${v.evidence[0].note})` : ''}`).join('\n')}`});
  const out = await ask({schema: CriticAnswer, system: CRITIC_SYSTEM, content, effort: 'high', maxTokens: CRITIC_MAX_TOKENS});
  const {verdicts, notes} = normalizeVerdicts(out.parsed, criteria, views.map(v => v.name));
  return {verdicts, overall: out.parsed.overall.trim(), notes, cost: costOf(out.usage, out.model)};
}

const PAIRWISE_SYSTEM = `You compare two candidate flat-pack stools, A and B, designed for the same brief. ${PLYWOOD}

You see renders of each, labelled with the candidate and view, and the checklist both were designed against. Decide which candidate better meets the checklist as a whole: musts first, then shoulds, then how clearly the style reads. Answer "tie" when neither is clearly better. The order they are shown in means nothing. reasons: two or three short sentences, each naming the candidate and what decides it.`;

export async function askPairwise(ask: Ask, criteria: Criterion[], a: ViewImage[], b: ViewImage[]) {
  const content: Content = [{type: 'text', text: `Checklist:\n${criteria.map(c => `- ${c.weight}: ${c.polarity === 'avoid' ? 'must not: ' : ''}${c.text}`).join('\n')}`}];
  for (const [label, vs] of [['A', a], ['B', b]] as const) for (const v of vs) { content.push({type: 'text', text: `Candidate ${label}, ${v.name}`}); content.push(imageBlock(v.image)); }
  const out = await ask({schema: PairwiseAnswer, system: PAIRWISE_SYSTEM, content, effort: 'high', maxTokens: PAIRWISE_MAX_TOKENS});
  return {winner: out.parsed.winner, reasons: out.parsed.reasons, cost: costOf(out.usage, out.model)};
}

const DIRECTIONS_SYSTEM = `You plan distinct directions for several designers working on the same flat-pack stool brief in parallel, each designing their own stool. ${PLYWOOD}

Give exactly the number of directions asked for. Make them differ in structure (how many feet or runners, a flat base or not, how the seat is held, where the weight goes) and in which moodboard motif leads, while each still answers the whole brief. concept: one or two sentences a designer can act on. motifIds: the "like" motifs it leads with, by id exactly as given. why: one sentence on what makes it different from the others.`;

export async function askDirections(ask: Ask, brief: {title: string; vibe: string; load: {label: string}; family?: FamilyId | null; familyRefs?: string[] | null}, motifs: Motif[], synthesis: Synthesis | null, criteria: Criterion[] | null, n: number) {
  const likes = motifs.filter(m => m.polarity === 'like'), avoids = motifs.filter(m => m.polarity === 'avoid'), family = familyOf(brief.family);
  const text = [
    family ? `Brief: ${brief.title}, to hold ${brief.load.label}.` : `Brief: ${brief.title}${brief.vibe ? `, style "${brief.vibe}"` : ''}, to hold ${brief.load.label}.`,
    family ? `${familyText(family, cleanRefs(family.id, brief.familyRefs))}${brief.vibe ? `\nTheme words: "${brief.vibe}".` : ''}\nEvery direction stays inside this family: vary the structure and which theme motif lends a detail, never the family. ${THEME_NOTE}` : '',
    likes.length ? `${family ? 'Theme motifs' : 'Motifs'} to build on:\n${likes.map(m => `- ${m.id} (${m.helper}, ${m.appliesTo}): ${m.description}`).join('\n')}` : 'No moodboard motifs.',
    avoids.length ? `To avoid:\n${avoids.map(m => `- ${m.description}`).join('\n')}` : '',
    synthesis ? `The moodboard as a whole: ${synthesis.summary}` : '',
    criteria?.length ? `The critic's checklist:\n${criteria.map(c => `- ${c.weight}: ${c.text}`).join('\n')}` : '',
    `Give ${n} directions.`,
  ].filter(Boolean).join('\n\n');
  const out = await ask({schema: DirectionsAnswer, system: DIRECTIONS_SYSTEM, content: [{type: 'text', text}], effort: 'high', maxTokens: 16000});
  const {directions, notes} = normalizeDirections(out.parsed, likes.map(m => m.id), n);
  return {directions, notes, cost: costOf(out.usage, out.model)};
}

/* Request bodies for POST /api/stools. */
const DataUrl = z.string().max(2_000_000).regex(/^data:image\/(jpeg|png|webp|gif);base64,/);
const View = z.object({name: z.enum(CRITIC_VIEWS), image: DataUrl});
const PreviousVerdict = z.object({criterion: z.string(), verdict: z.enum(['met', 'violated', 'unobservable']), evidence: z.array(z.object({view: z.enum(CRITIC_VIEWS), note: z.string()})), evidenceRequest: z.enum(CRITIC_VIEWS).nullable(), repair: z.string().nullable()});
export const CriticRequest = z.object({op: z.literal('critic'), criteria: z.array(Criterion).min(1).max(30), views: z.array(View).min(1).max(CRITIC_VIEWS.length), crops: z.array(z.object({criterion: z.string(), image: DataUrl})).max(24), previous: z.array(PreviousVerdict).nullable().default(null)});
export const PairwiseRequest = z.object({op: z.literal('pairwise'), criteria: z.array(Criterion).min(1).max(30), a: z.array(View).min(1).max(4), b: z.array(View).min(1).max(4)});
export const DirectionsRequest = z.object({op: z.literal('directions'), brief: z.object({title: z.string().max(200), vibe: z.string().max(600), load: z.object({label: z.string().max(120)}), family: z.enum(FAMILY_IDS).nullable().optional(), familyRefs: z.array(z.string().max(40)).max(3).nullable().optional()}), motifs: z.array(Motif).max(24), synthesis: Synthesis.nullable().default(null), criteria: z.array(Criterion).max(30).nullable().default(null), n: z.number().int().min(1).max(8)});

/** The critic's calls made straight through an Ask (the command line). */
export function askCalls(ask: Ask): import('../../src/flatpack/review.js').CriticCalls {
  return {
    critic: (criteria, views, crops, previous) => askCritic(ask, criteria, views, crops, previous),
    pairwise: (criteria, a, b) => askPairwise(ask, criteria, a, b),
  };
}
