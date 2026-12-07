// The moodboard calls to Claude: read one region into a motif, sum the regions up, and write the criteria the critic
// will check. Each call is one structured-output request. Claude only describes and chooses from the motif catalog;
// the catalog code clamps every number, and criteria that do not cite a real source are dropped.
//
// Every call goes through an Ask function, so tests replay recorded answers and the page, the CLI and the server
// share one implementation.
import Anthropic from '@anthropic-ai/sdk';
import {fallbacksFor, turnCost} from '../../src/flatpack/loop.js';
import {betaZodOutputFormat} from '@anthropic-ai/sdk/helpers/beta/zod';
import type {z} from 'zod';
import {CriteriaProposal, criteriaFromProposal, freezeCriteria, type BriefWords, type FrozenCriteria, type Rejected} from '../../src/flatpack/criteria.js';
import {familyOf, familyText, THEME_NOTE} from '../../src/flatpack/families.js';
import {cleanRefs} from '../../src/flatpack/familyRefs.js';
import {ASPECT_LABEL, type Moodboard, type MoodRegion} from '../../src/flatpack/moodboard.js';
import {catalogText, motifFromProposal, MotifProposal, Synthesis, type Motif} from '../../src/flatpack/motif.js';

export const MODEL = 'claude-opus-5-5';

export interface Usage {input_tokens: number; output_tokens: number; cache_creation_input_tokens?: number | null; cache_read_input_tokens?: number | null}
/** What a call cost, at the prices of the model that answered it (a fallback may have). */
export const costOf = (u: Usage, model: string = MODEL) => turnCost(model, u);

export type Content = Anthropic.Beta.BetaContentBlockParam[];
export interface Asked<T> {parsed: T; model: string; usage: Usage}
export type Ask = <T>(o: {schema: z.ZodType<T>; system: string; content: Content; effort?: 'low' | 'medium' | 'high'; maxTokens?: number}) => Promise<Asked<T>>;

/** The real thing: one structured-output request to Claude. Refusals and unparseable answers are errors. */
/**
 * retries: the SDK's own retries. Calls made inside a design run (critic, pairwise, directions) use 0: each is
 * reserved once at its bound, so a retried (and possibly billed) attempt would not be covered.
 */
export function claudeAsk(apiKey: string, opts: {signal?: AbortSignal; timeout?: number; retries?: number; retryRefused?: number} = {}): Ask {
  const client = new Anthropic({apiKey, maxRetries: opts.retries ?? 2, timeout: opts.timeout ?? 600_000});
  return async o => {
    const message = await turnedAwayRetry(() => parseOnce(client, o, opts.signal), opts.retryRefused ?? 0, opts.signal);
    if (message.stop_reason === 'refusal') throw new Error(`Claude declined${message.stop_details?.explanation ? `: ${message.stop_details.explanation}` : '.'}`);
    if (message.stop_reason === 'max_tokens') throw new Error('Claude ran out of room before finishing.');
    if (message.parsed_output == null) throw new Error('Claude did not return a usable answer.');
    return {parsed: message.parsed_output as never, model: message.model, usage: message.usage};
  };
}

/** Statuses that mean busy or a passing server fault: the request was turned away, not run, so retrying costs nothing. */
const TURNED_AWAY = [429, 500, 502, 503, 504, 529];

/** Retry a call the API turned away, waiting as asked (or 2, 4, 8 s); never a timeout or dropped connection. */
async function turnedAwayRetry<T>(call: () => Promise<T>, retries: number, signal?: AbortSignal): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try { return await call(); } catch (e) {
      if (attempt >= retries || signal?.aborted || !(e instanceof Anthropic.APIError) || !TURNED_AWAY.includes(e.status as number)) throw e;
      const after = Number(e.headers?.get?.('retry-after'));
      await new Promise(r => setTimeout(r, Number.isFinite(after) && after > 0 ? Math.min(after * 1000, 60_000) : 2000 * 2 ** attempt));
    }
  }
}

function parseOnce(client: Anthropic, {schema, system, content, effort, maxTokens}: Parameters<Ask>[0], signal?: AbortSignal) {
    return client.beta.messages.parse({
      model: MODEL,
      max_tokens: maxTokens ?? 32000,
      // If Opus 5.5 declines, the API re-runs the request on its named fallback (priced, so costs are exact).
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: fallbacksFor(MODEL),
      thinking: {type: 'adaptive'},
      output_config: {effort: effort ?? 'high', format: betaZodOutputFormat(schema as z.ZodType)},
      system,
      messages: [{role: 'user', content}],
    }, signal ? {signal} : undefined);
}

/** True when the API turned the request away with a status (nothing was billed). */
export const turnedAway = (e: unknown) => e instanceof Anthropic.APIError && typeof e.status === 'number';

/** An error from a Claude call, in words the page can show. */
export function claudeErrorText(e: unknown): string {
  if (e instanceof Anthropic.AuthenticationError) return 'The Anthropic API key was rejected. Put a valid LOCAL_KEY or ANTHROPIC_API_KEY in .env.local (or ANTHROPIC_API_KEY in the deployment\'s settings) and restart the server.';
  if (e instanceof Anthropic.PermissionDeniedError) return 'The Anthropic API key is not allowed to use this model.';
  if (e instanceof Anthropic.RateLimitError) return 'Claude is busy (rate limited). Try again in a minute.';
  if (e instanceof Anthropic.APIError) return `Claude API error ${e.status ?? ''}: ${e.message}`.trim();
  return e instanceof Error ? e.message : String(e);
}

const MEDIA = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'] as const;

/** A data URL as an image block. */
export function imageBlock(dataUrl: string): Anthropic.Beta.BetaImageBlockParam {
  const m = /^data:(image\/[a-z+]+);base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
  if (!m || !(MEDIA as readonly string[]).includes(m[1])) throw new Error('pictures must be JPEG, PNG, WebP or GIF data URLs');
  return {type: 'image', source: {type: 'base64', media_type: m[1] as (typeof MEDIA)[number], data: m[2]}};
}

const STOOL_CONTEXT = `The pictures come from a designer's moodboard for a flat-pack stool. The stool is cut from one sheet of plywood on a laser cutter or CNC router: every part is a flat plate, standing upright or lying flat, joined by slots, tabs and wedges cut from the same sheet. A plate can have any outline, and holes cut through it. So what carries over from a picture is 2D: a silhouette (a plate's outline), cutouts and pattern (holes through a plate), and proportion and stance (how wide the base is against the seat, where it narrows). Depth, texture, colour and material do not carry over; say so when a region relies on them.`;

const MOTIF_SYSTEM = `${STOOL_CONTEXT}

The designer drew a box on one picture around the exact part that inspires them (or that they want to avoid), and may have written a note. You get the whole picture with the box drawn in magenta, then the boxed part on its own. Read what the box shows and turn it into one motif: one helper from the catalog below, with its numbers.

Every number is a share of the box the motif will be drawn into on a plate (0–1), never millimetres: the design decides the box. Read the numbers off the picture as well as you can (count rays, tiers, holes; estimate ratios). If the region shows a whole object, choose what is most characteristic about it for the region's aspect.

Catalog:
${catalogText()}

Fields:
- description: one or two plain sentences on what the boxed part shows, as a designer would put it.
- use: one sentence on how a stool design should use it: which plate (seat, upright support, base, stretcher) and how; for a region marked "avoid", what a design must stay away from.
- geometry: the kind of form (profile, stepped, radial, cutout-array, arch, proportion, other).
- appliesTo: the part of a stool it suits best.
- helper and params: the catalog helper that comes closest, and its numbers by name. Leave a number out to take its default.
- stations: only for the profile helper, [halfWidth, height] pairs bottom first; otherwise an empty list.

Follow the designer's note when there is one: it says what they see in the region.`;

export interface RegionInput {region: MoodRegion; imageName: string; full: string; crop: string}

const briefLine = (b: BriefWords) => {
  const f = familyOf(b.family);
  if (!f) return `The brief: "${b.title}"${b.vibe ? `, style "${b.vibe}"` : ''}, to hold ${b.load.label}.`;
  return `The brief: "${b.title}", to hold ${b.load.label}.\n${familyText(f, cleanRefs(f.id, b.familyRefs))}${b.vibe ? `\nTheme words: "${b.vibe}".` : ''}\n${THEME_NOTE} Read each picture for what can carry into this family; when a theme picture is not furniture, find its transferable forms (a building's setbacks become stepped tiers, its arches become cut arches, a facade's rhythm becomes a row of cut-outs). Helpers that suit the family: ${f.helpers.join(', ')}.`;
};

/** Read one region into a motif. */
export async function readRegion(ask: Ask, brief: BriefWords, r: RegionInput, tracedOutline: [number, number][][] | null = null) {
  const g = r.region;
  const content: Content = [
    {type: 'text', text: `${briefLine(brief)}\nPicture "${r.imageName}". The region is marked "${g.polarity}"${g.polarity === 'avoid' ? ' (something the designer does not want)' : ''}. Aspect: ${ASPECT_LABEL[g.aspect]}.${g.note ? ` The designer's note: "${g.note}".` : ' No note.'}${g.trace ? ' The designer asked for the outline to be traced.' : ''}\nThe whole picture, with the box in magenta:`},
    imageBlock(r.full),
    {type: 'text', text: 'The boxed part on its own:'},
    imageBlock(r.crop),
  ];
  const out = await ask({schema: MotifProposal, system: MOTIF_SYSTEM, content});
  const {motif, notes} = motifFromProposal(out.parsed, g, tracedOutline);
  return {motif, notes, model: out.model, usage: out.usage};
}

const SYNTHESIS_SYSTEM = `${STOOL_CONTEXT}

You get the brief, and the motifs already read from each boxed region (likes and avoids). Say what style they add up to for this stool, the traits several regions share, and any regions that pull in different directions (two likes that cannot both lead, or a like close to an avoid). Cite regions by their ids exactly as given. Plain, short sentences.`;

/** Sum up the moodboard: shared traits and conflicts. Unknown region ids in conflicts are dropped. */
export async function synthesize(ask: Ask, brief: BriefWords, mb: Moodboard, motifs: Motif[]) {
  const ids = new Set(mb.regions.map(r => r.id));
  const lines = motifs.map(m => `- region ${m.regionId} (${m.polarity}, ${m.geometry}, ${m.helper}): ${m.description} Use: ${m.use}`);
  const out = await ask({schema: Synthesis, system: SYNTHESIS_SYSTEM, content: [{type: 'text', text: `${briefLine(brief)}\nMotifs:\n${lines.join('\n')}`}]});
  const s = out.parsed;
  const synthesis: Synthesis = {summary: s.summary.trim(), shared: s.shared.map(x => x.trim()).filter(Boolean), conflicts: s.conflicts.map(c => ({regionIds: c.regionIds.filter(i => ids.has(i)), text: c.text.trim()})).filter(c => c.regionIds.length && c.text)};
  return {synthesis, model: out.model, usage: out.usage};
}

const CRITERIA_SYSTEM = `${STOOL_CONTEXT}

Write the checklist a critic will use to judge renders of candidate stools against this brief and moodboard. Renders are clay and plywood views from the front, side, top, three-quarter, low and exploded angles; the critic sees nothing else (no code, no numbers).

Each criterion is one thing that can be seen in a render and judged met or not met: "the uprights narrow to a waist about halfway up", "rays fan out from the base of each upright", "no plain rectangular legs". Avoid vague words like "elegant" unless you say what makes it so in the render.

Every criterion must cite where it comes from:
- sourceKind "text": quote the brief's own words exactly, character for character, in quote (for example a word from the style). regionId empty.
- sourceKind "region": the id of a boxed region, exactly as given, in regionId. quote empty.
Criteria from regions marked "avoid" have polarity "avoid" (the design must not show this); all others "want".
weight "must" for what defines the brief, "should" for what would make it better. views: the render views where it can be judged.
Write 4 to 10 criteria and cover every region at least once.

When the brief names a style family, the family's own criteria are already written and fixed: do not repeat them. Write criteria only for the regions (the theme pictures) and the brief's other words, weight "should", each saying how the theme shows inside the family.`;

/** Write and freeze the critic's criteria. Criteria citing no real source are dropped and listed. */
export async function writeCriteria(ask: Ask, brief: BriefWords, mb: Moodboard, motifs: Motif[], thumbs: Record<string, string>): Promise<{frozen: FrozenCriteria; rejected: Rejected[]; notes: string[]; model: string; usage: Usage}> {
  const content: Content = [{type: 'text', text: `${briefLine(brief)}\nThe brief's words you may quote: ${JSON.stringify([brief.title, brief.vibe, brief.load.label].filter(Boolean))}`}];
  for (const r of mb.regions) {
    const m = motifs.find(x => x.regionId === r.id);
    content.push({type: 'text', text: `Region ${r.id} (${r.polarity}, ${ASPECT_LABEL[r.aspect]})${r.note ? `, note "${r.note}"` : ''}${m ? `: ${m.description}` : ''}`});
    if (thumbs[r.id]) content.push(imageBlock(thumbs[r.id]));
  }
  const out = await ask({schema: CriteriaProposal, system: CRITERIA_SYSTEM, content});
  const {criteria, rejected, notes} = criteriaFromProposal(out.parsed, brief, mb, motifs);
  return {frozen: await freezeCriteria(criteria, brief, mb), rejected, notes, model: out.model, usage: out.usage};
}
