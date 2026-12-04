/**
 * Reviewing candidates: render the critic's views from a candidate's host, run the critic (a second round only for
 * views it asked for), turn its verdicts into feedback for the designer, and rank finished candidates pairwise.
 * The calls themselves go through CriticCalls: fetches to /api/stools on the page, the SDK on the command line.
 */
import {BudgetStop, CRITIC_VIEWS, criticScore, feedbackText, FIRST_VIEWS, rank, requestedViews, VIEW_RECIPE, type CriticReport, type CriticView, type Ranking, type Verdict} from './critic.js';
import {callBound, refusedError} from './loop.js';
import type {Criterion} from './criteria.js';
import type {CandidateConfig} from './run.js';
import type {StoolHost} from './tools.js';

export interface ViewImage {name: CriticView; image: string}

/** Output caps of the critic's calls, and the most each can cost (every view and region picture at full size). */
export const CRITIC_MAX_TOKENS = 32_000, PAIRWISE_MAX_TOKENS = 16_000;
export const criticRoundBound = (crops: number) => callBound('claude-opus-5-5', CRITIC_MAX_TOKENS, 6_000 + (CRITIC_VIEWS.length + crops) * 1600);
export const pairwiseBound = () => callBound('claude-opus-5-5', PAIRWISE_MAX_TOKENS, 3_000 + 6 * 1600);
export interface CropImage {criterion: string; image: string}

export interface CriticCalls {
  critic(criteria: Criterion[], views: ViewImage[], crops: CropImage[], previous: Verdict[] | null): Promise<{verdicts: Verdict[]; overall: string; notes: string[]; cost: number}>;
  pairwise(criteria: Criterion[], a: ViewImage[], b: ViewImage[]): Promise<{winner: 'A' | 'B' | 'tie'; reasons: string[]; cost: number}>;
}

/** The critic's views of a candidate, as data URLs. Views that fail to render are left out. */
export async function renderViews(host: StoolHost, views: readonly CriticView[]): Promise<ViewImage[]> {
  const out: ViewImage[] = [];
  for (const name of views) {
    const r = VIEW_RECIPE[name], img = await host.render({view: r.view, shade: r.shade, explode: r.explode});
    if (img.ok && img.image) out.push({name, image: `data:${img.mediaType ?? 'image/png'};base64,${img.image}`});
  }
  return out;
}

/** A criterion's picture: its region's crop, or one given under the criterion's own id (a family's priority reference). */
const cropKey = (c: Criterion) => (c.source.kind === 'region' ? c.source.regionId : c.id);
const cropsFor = (criteria: Criterion[], crops: Record<string, string>): CropImage[] =>
  criteria.flatMap(c => (crops[cropKey(c)] ? [{criterion: c.id, image: crops[cropKey(c)]}] : []));

/** Judge one candidate: the first views, then (once) the views the critic asked for. */
export async function critique(calls: CriticCalls, criteria: Criterion[], host: StoolHost, crops: Record<string, string>): Promise<{report: CriticReport; views: ViewImage[]; cost: number}> {
  let views = await renderViews(host, FIRST_VIEWS);
  if (!views.length) throw new Error('no view of the candidate could be rendered');
  const cl = cropsFor(criteria, crops);
  const r1 = await calls.critic(criteria, views, cl, null);
  let cost = r1.cost;
  const more = requestedViews(r1.verdicts, views.map(v => v.name));
  if (!more.length) return {report: {verdicts: r1.verdicts, overall: r1.overall, rounds: 1, notes: r1.notes}, views, cost};
  views = [...views, ...(await renderViews(host, more))];
  let r2;
  try { r2 = await calls.critic(criteria, views, cl, r1.verdicts); } catch (e) {
    // Keep the first look; the failed call counts at its most unless the API turned it away.
    const note = `A second look failed (${e instanceof Error ? e.message : String(e)}); these are the first look's verdicts.`;
    return {report: {verdicts: r1.verdicts, overall: r1.overall, rounds: 1, notes: [...r1.notes, note]}, views, cost: cost + (refusedError(e) ? 0 : criticRoundBound(cl.length))};
  }
  cost += r2.cost;
  return {report: {verdicts: r2.verdicts, overall: r2.overall, rounds: 2, notes: [...r1.notes, ...r2.notes]}, views, cost};
}

/** A candidate's latest review; stale when its design changed after the critic last looked (its views are redrawn). */
export interface Reviewed {report: CriticReport; views: ViewImage[]; score: number; source: string; stale: boolean}

/**
 * The scheduler's review hooks: critique after each finalize and send back feedback; after the last finalize, redraw
 * the views the ranking compares if the design changed since the critic last looked. bound: the most two critic
 * rounds can cost, held against the budget before a review starts.
 */
export function makeReview(calls: CriticCalls, criteria: Criterion[], crops: Record<string, string>, keep: (candidateId: string, r: Reviewed) => void, kept: (candidateId: string) => Reviewed | undefined) {
  const n = criteria.filter(c => !!crops[cropKey(c)]).length;
  return {
    bound: 2 * criticRoundBound(n),
    review: async (config: CandidateConfig, host: StoolHost, _round: number) => {
      const {report, views, cost} = await critique(calls, criteria, host, crops);
      keep(config.id, {report, views, score: criticScore(report.verdicts, criteria), source: host.read(), stale: false});
      return {report, feedback: feedbackText(report, criteria), cost};
    },
    refresh: async (config: CandidateConfig, host: StoolHost) => {
      const r = kept(config.id);
      if (!r || r.source === host.read()) return;
      const fresh = await renderViews(host, PAIR_VIEWS);
      keep(config.id, {...r, views: [...r.views.filter(v => !PAIR_VIEWS.includes(v.name)), ...fresh], source: host.read(), stale: true});
    },
  };
}

/** The views each candidate shows in a pairwise comparison. */
export const PAIR_VIEWS: CriticView[] = ['iso-plywood', 'front', 'side'];

/**
 * Rank finished candidates pairwise. Ties are broken by critic score, then (when the vision service gave one) by how
 * close the renders are to the moodboard regions.
 */
export async function rankFinalists(calls: CriticCalls, criteria: Criterion[], finalists: Record<string, Reviewed>, o: {ensemble?: number; onCost?: (usd: number) => void; similarity?: Record<string, number>; spend?: {reserve(usd: number): boolean; settle(reserved: number, actual: number): void}} = {}): Promise<Ranking> {
  const ids = Object.keys(finalists), pick = (id: string) => finalists[id].views.filter(v => PAIR_VIEWS.includes(v.name));
  if (ids.length < 2) return {order: ids, scores: Object.fromEntries(ids.map(i => [i, 0])), method: 'round-robin', comparisons: 0, ties: 0};
  let failed = 0;
  const ranking = await rank(ids, async (a, b) => {
    // Each comparison is held against the budget first; when it cannot be, the ranking falls back to critic scores.
    const bound = pairwiseBound();
    if (o.spend && !o.spend.reserve(bound)) throw new BudgetStop('budget');
    let cost = bound;
    try { const r = await calls.pairwise(criteria, pick(a), pick(b)); cost = r.cost; o.onCost?.(r.cost); return r.winner; } catch (e) {
      // One failed comparison counts as a tie rather than losing the whole ranking (charged unless turned away).
      if (refusedError(e)) cost = 0;
      failed++;
      return 'tie';
    } finally { o.spend?.settle(bound, cost); }
  }, {ensemble: o.ensemble ?? 3, tiebreak: Object.fromEntries(ids.map(i => [i, finalists[i].score + (o.similarity?.[i] ?? 0) * 1e-3]))});
  return failed ? {...ranking, failed} : ranking;
}
