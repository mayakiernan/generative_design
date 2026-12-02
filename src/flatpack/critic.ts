/**
 * The critic and the ranking. The critic sees a finished candidate only as renders (and, for criteria that cite a
 * moodboard region, that region's crop), never its code or numbers, and gives one verdict per frozen criterion with
 * the views it saw it in. It may ask for one more round of views. Pairwise comparison ranks finished candidates:
 * every pair in both orders, so a judge that only prefers whichever comes first gives a tie. The gates decide
 * whether a stool passes; the critic and the ranking only order the ones that do. The person picks.
 */
import {z} from 'zod';
import type {Criterion} from './criteria.js';

/** Views the critic is shown first, and the ones it may ask for. */
export const FIRST_VIEWS = ['iso-clay', 'iso-plywood', 'front', 'side', 'top', 'exploded', 'normals'] as const;
export const MORE_VIEWS = ['back-iso', 'low', 'front-plywood', 'side-plywood'] as const;
export const CRITIC_VIEWS = [...FIRST_VIEWS, ...MORE_VIEWS] as const;
export type CriticView = (typeof CRITIC_VIEWS)[number];

/** How each critic view is drawn: a render view name, a shade and an explode distance. */
export const VIEW_RECIPE: Record<CriticView, {view: 'iso' | 'front' | 'side' | 'top' | 'back-iso' | 'low'; shade: 'clay' | 'plywood' | 'normals'; explode?: number}> = {
  'iso-clay': {view: 'iso', shade: 'clay'}, 'iso-plywood': {view: 'iso', shade: 'plywood'}, front: {view: 'front', shade: 'clay'}, side: {view: 'side', shade: 'clay'},
  top: {view: 'top', shade: 'clay'}, exploded: {view: 'iso', shade: 'plywood', explode: 80}, normals: {view: 'iso', shade: 'normals'},
  'back-iso': {view: 'back-iso', shade: 'clay'}, low: {view: 'low', shade: 'clay'}, 'front-plywood': {view: 'front', shade: 'plywood'}, 'side-plywood': {view: 'side', shade: 'plywood'},
};

/** What the critic call returns. Flat, no unions. */
export const CriticAnswer = z.object({
  verdicts: z.array(z.object({
    criterion: z.string(),
    verdict: z.enum(['met', 'violated', 'unobservable']),
    evidence: z.array(z.object({view: z.string(), note: z.string()})),
    /** One more view that would settle an unobservable verdict, or empty. */
    evidenceRequest: z.string(),
    /** For a violated criterion: the change that would meet it, in design terms. Empty otherwise. */
    repair: z.string(),
  })),
  overall: z.string(),
});
export type CriticAnswer = z.infer<typeof CriticAnswer>;

export interface Verdict {criterion: string; verdict: 'met' | 'violated' | 'unobservable'; evidence: {view: CriticView; note: string}[]; evidenceRequest: CriticView | null; repair: string | null}
export interface CriticReport {verdicts: Verdict[]; overall: string; rounds: number; notes: string[]}

const isView = (v: string): v is CriticView => (CRITIC_VIEWS as readonly string[]).includes(v);

/**
 * Hold the critic to the criteria: one verdict per criterion (a missing one counts unobservable, unknown ids and
 * repeats are dropped), evidence only from views it was shown, a "met" or "violated" with no evidence turned to
 * unobservable, and requests only for views it has not seen.
 */
export function normalizeVerdicts(a: CriticAnswer, criteria: Criterion[], shown: CriticView[]): {verdicts: Verdict[]; notes: string[]} {
  const notes: string[] = [], seen = new Set<string>(), byId = new Map<string, Verdict>();
  for (const v of a.verdicts) {
    const id = v.criterion.trim();
    if (!criteria.some(c => c.id === id)) { notes.push(`dropped a verdict for unknown criterion "${id}"`); continue; }
    if (seen.has(id)) { notes.push(`dropped a second verdict for ${id}`); continue; }
    seen.add(id);
    const evidence = v.evidence.filter(e => isView(e.view) && shown.includes(e.view)).slice(0, 3).map(e => ({view: e.view as CriticView, note: e.note.trim().slice(0, 300)}));
    if (evidence.length < v.evidence.length) notes.push(`${id}: dropped evidence from views the critic was not shown`);
    let verdict = v.verdict;
    if (verdict !== 'unobservable' && !evidence.length) { notes.push(`${id}: "${verdict}" cited no view it was shown; counted as unobservable`); verdict = 'unobservable'; }
    const req = v.evidenceRequest.trim();
    byId.set(id, {criterion: id, verdict, evidence, evidenceRequest: isView(req) && !shown.includes(req) ? req : null, repair: verdict === 'violated' && v.repair.trim() ? v.repair.trim().slice(0, 400) : null});
  }
  const verdicts = criteria.map(c => byId.get(c.id) ?? (notes.push(`${c.id}: no verdict; counted as unobservable`), {criterion: c.id, verdict: 'unobservable' as const, evidence: [], evidenceRequest: null, repair: null}));
  return {verdicts, notes};
}

/** The views a second round should add: what the critic asked for, at most three, none it has seen. */
export const requestedViews = (vs: Verdict[], shown: CriticView[]): CriticView[] =>
  [...new Set(vs.map(v => v.evidenceRequest).filter((x): x is CriticView => !!x && !shown.includes(x)))].slice(0, 3);

/** A number for how well a candidate meets its criteria: musts count double, an avoid that shows counts against. */
export function criticScore(vs: Verdict[], criteria: Criterion[]): number {
  let s = 0, max = 0;
  for (const c of criteria) {
    const w = c.weight === 'must' ? 2 : 1, v = vs.find(x => x.criterion === c.id)?.verdict ?? 'unobservable';
    max += w;
    if (v === 'met') s += w; else if (v === 'violated') s -= w;
  }
  return max ? s / max : 0;
}

/** Feedback for the designer from a critic report, or null when every must is met. */
export function feedbackText(r: CriticReport, criteria: Criterion[]): string | null {
  const bad = r.verdicts.filter(v => v.verdict === 'violated' && criteria.find(c => c.id === v.criterion)?.weight === 'must');
  if (!bad.length) return null;
  const lines = bad.map(v => {
    const c = criteria.find(x => x.id === v.criterion)!;
    return `- ${c.polarity === 'avoid' ? 'Must not: ' : ''}${c.text}: not met${v.evidence[0] ? ` (${v.evidence[0].view}: ${v.evidence[0].note})` : ''}${v.repair ? `. Try: ${v.repair}` : ''}`;
  });
  return `A critic looked at your renders (no code) and found these not met:\n${lines.join('\n')}\nChange the design to meet them without breaking the checks, validate, look again, and finalize. If one cannot be met, say why in finalize's relaxed list.`;
}

/* ---------- Directions ---------- */

export const DirectionsAnswer = z.object({
  directions: z.array(z.object({concept: z.string(), motifIds: z.array(z.string()), why: z.string()})),
});
export type DirectionsAnswer = z.infer<typeof DirectionsAnswer>;

/** Keep directions that cite only real "like" motifs; at most n. */
export function normalizeDirections(a: DirectionsAnswer, likeIds: string[], n: number): {directions: {concept: string; motifIds: string[]; why: string}[]; notes: string[]} {
  const notes: string[] = [], out: {concept: string; motifIds: string[]; why: string}[] = [];
  for (const d of a.directions) {
    const ids = d.motifIds.filter(id => likeIds.includes(id));
    if (ids.length < d.motifIds.length) notes.push(`"${d.concept.slice(0, 40)}" cited motifs that are not likes on the board; dropped them`);
    if (!d.concept.trim()) continue;
    out.push({concept: d.concept.trim(), motifIds: ids, why: d.why.trim()});
  }
  if (out.length > n) notes.push(`kept ${n} of ${out.length} directions`);
  return {directions: out.slice(0, n), notes};
}

/* ---------- Pairwise ranking ---------- */

export const PairwiseAnswer = z.object({winner: z.enum(['A', 'B', 'tie']), reasons: z.array(z.string())});
export type PairwiseAnswer = z.infer<typeof PairwiseAnswer>;
export type Judge = (a: string, b: string) => Promise<PairwiseAnswer['winner']>;

/** One comparison, asked in both orders; a judge that changes its mind with the order gives a tie. */
export async function comparePair(a: string, b: string, judge: Judge): Promise<'a' | 'b' | 'tie'> {
  const [first, second] = [await judge(a, b), await judge(b, a)];
  const w1 = first === 'A' ? 'a' : first === 'B' ? 'b' : 'tie', w2 = second === 'A' ? 'b' : second === 'B' ? 'a' : 'tie';
  return w1 === w2 ? w1 : 'tie';
}

export interface Ranking {order: string[]; scores: Record<string, number>; method: 'round-robin' | 'elo' | 'critic score'; comparisons: number; ties: number; note?: string; /** Comparisons that failed and were counted as ties. */ failed?: number}

/** Thrown by a judge when the budget cannot cover another comparison: the ranking falls back to critic scores. */
export class BudgetStop extends Error {}

/**
 * Rank finished candidates. Up to six: every pair (both orders), each judged `ensemble` times, majority wins; scored
 * by wins minus losses, critic score breaking ties. More than six: Elo from sampled pairs, about 3n of them, so the
 * cost grows roughly linearly.
 */
export async function rank(ids: string[], judge: Judge, o: {ensemble?: number; tiebreak?: Record<string, number>; seed?: number} = {}): Promise<Ranking> {
  const ensemble = o.ensemble ?? 3, tb = o.tiebreak ?? {};
  let comparisons = 0, ties = 0;
  const vote = async (a: string, b: string) => {
    let wa = 0, wb = 0;
    for (let k = 0; k < ensemble; k++) { const w = await comparePair(a, b, judge); comparisons += 2; if (w === 'a') wa++; else if (w === 'b') wb++; }
    const w = wa > wb ? 'a' : wb > wa ? 'b' : 'tie';
    if (w === 'tie') ties++;
    return w;
  };
  const order = (scores: Record<string, number>) => [...ids].sort((x, y) => scores[y] - scores[x] || (tb[y] ?? 0) - (tb[x] ?? 0) || x.localeCompare(y));
  try { return await pairs(); } catch (e) {
    if (!(e instanceof BudgetStop)) throw e;
    const zero = Object.fromEntries(ids.map(id => [id, 0]));
    return {order: order(zero), scores: zero, method: 'critic score', comparisons, ties, note: 'the budget could not cover the pairwise comparisons, so the critic scores order them'};
  }
  async function pairs(): Promise<Ranking> {
  if (ids.length <= 6) {
    const scores = Object.fromEntries(ids.map(id => [id, 0]));
    for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
      const w = await vote(ids[i], ids[j]);
      if (w === 'a') { scores[ids[i]]++; scores[ids[j]]--; } else if (w === 'b') { scores[ids[j]]++; scores[ids[i]]--; }
    }
    return {order: order(scores), scores, method: 'round-robin', comparisons, ties};
  }
  let s = o.seed ?? 1;
  const rnd = () => { s = (s * 1103515245 + 12345) >>> 0; return s / 2 ** 32; };
  const elo = Object.fromEntries(ids.map(id => [id, 1000])), K = 32;
  for (let k = 0; k < 3 * ids.length; k++) {
    const i = Math.floor(rnd() * ids.length); let j = Math.floor(rnd() * (ids.length - 1)); if (j >= i) j++;
    const a = ids[i], b = ids[j], w = await vote(a, b), ea = 1 / (1 + 10 ** ((elo[b] - elo[a]) / 400)), sa = w === 'a' ? 1 : w === 'b' ? 0 : 0.5;
    elo[a] += K * (sa - ea); elo[b] -= K * (sa - ea);
  }
  return {order: order(elo), scores: elo, method: 'elo', comparisons, ties};
  }
}

/* ---------- Guards ---------- */

export interface DesignStats {parts: number; ornamentArea: number}

/** A candidate that has dropped more than 40% of its parts or ornament from its richest version. */
export function collapse(history: DesignStats[]): string | null {
  if (history.length < 2) return null;
  const last = history[history.length - 1], peakParts = Math.max(...history.map(h => h.parts)), peakOrn = Math.max(...history.map(h => h.ornamentArea));
  const out: string[] = [];
  if (peakParts > 0 && last.parts < 0.6 * peakParts) out.push(`parts fell from ${peakParts} to ${last.parts}`);
  if (peakOrn > 1000 && last.ornamentArea < 0.6 * peakOrn) out.push(`cut ornament fell from ${Math.round(peakOrn / 100)} to ${Math.round(last.ornamentArea / 100)} cm²`);
  return out.length ? `The design has been stripped back: ${out.join(', ')} since its richest version. Do not remove requested features to pass checks; bring the style back and fix the failing check another way.` : null;
}

/** Pairs of finished candidates whose silhouettes are near copies (IoU 0.85 or more). */
export function duplicates(sigs: Record<string, string>, iou: (a: string, b: string) => number): [string, string, number][] {
  const ids = Object.keys(sigs), out: [string, string, number][] = [];
  for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) { const s = iou(sigs[ids[i]], sigs[ids[j]]); if (s >= 0.85) out.push([ids[i], ids[j], s]); }
  return out;
}
