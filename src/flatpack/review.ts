/**
 * Reviewing candidates: render the critic's views from a candidate's host, run the critic (a second round only for
 * views it asked for), turn its verdicts into feedback for the designer, and rank finished candidates pairwise.
 * The calls themselves go through CriticCalls: fetches to /api/stools on the page, the SDK on the command line.
 */
import {criticScore, feedbackText, FIRST_VIEWS, rank, requestedViews, VIEW_RECIPE, type CriticReport, type CriticView, type Ranking, type Verdict} from './critic.js';
import type {Criterion} from './criteria.js';
import type {CandidateConfig} from './run.js';
import type {StoolHost} from './tools.js';

export interface ViewImage {name: CriticView; image: string}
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

const cropsFor = (criteria: Criterion[], crops: Record<string, string>): CropImage[] =>
  criteria.flatMap(c => (c.source.kind === 'region' && crops[c.source.regionId] ? [{criterion: c.id, image: crops[c.source.regionId]}] : []));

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
  const r2 = await calls.critic(criteria, views, cl, r1.verdicts);
  cost += r2.cost;
  return {report: {verdicts: r2.verdicts, overall: r2.overall, rounds: 2, notes: [...r1.notes, ...r2.notes]}, views, cost};
}

export interface Reviewed {report: CriticReport; views: ViewImage[]; score: number}

/** The scheduler's review hook: critique after each finalize, keep the latest review, send back feedback. */
export function makeReview(calls: CriticCalls, criteria: Criterion[], crops: Record<string, string>, keep: (candidateId: string, r: Reviewed) => void) {
  return async (config: CandidateConfig, host: StoolHost, _round: number) => {
    const {report, views, cost} = await critique(calls, criteria, host, crops);
    keep(config.id, {report, views, score: criticScore(report.verdicts, criteria)});
    return {report, feedback: feedbackText(report, criteria), cost};
  };
}

/** The views each candidate shows in a pairwise comparison. */
export const PAIR_VIEWS: CriticView[] = ['iso-plywood', 'front', 'side'];

/**
 * Rank finished candidates pairwise. Ties are broken by critic score, then (when the vision service gave one) by how
 * close the renders are to the moodboard regions.
 */
export async function rankFinalists(calls: CriticCalls, criteria: Criterion[], finalists: Record<string, Reviewed>, o: {ensemble?: number; onCost?: (usd: number) => void; similarity?: Record<string, number>} = {}): Promise<Ranking> {
  const ids = Object.keys(finalists), pick = (id: string) => finalists[id].views.filter(v => PAIR_VIEWS.includes(v.name));
  if (ids.length < 2) return {order: ids, scores: Object.fromEntries(ids.map(i => [i, 0])), method: 'round-robin', comparisons: 0, ties: 0};
  return rank(ids, async (a, b) => {
    const r = await calls.pairwise(criteria, pick(a), pick(b));
    o.onCost?.(r.cost);
    return r.winner;
  }, {ensemble: o.ensemble ?? 3, tiebreak: Object.fromEntries(ids.map(i => [i, finalists[i].score + (o.similarity?.[i] ?? 0) * 1e-3]))});
}
