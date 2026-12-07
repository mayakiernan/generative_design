/**
 * Frozen criteria: what the critic checks a candidate's renders against. Each criterion cites where it came from,
 * either a verbatim quote from the brief or a region on the moodboard, so a criterion can never be invented out of
 * nothing. Regions marked "avoid" become negative criteria. Once a run starts its criteria are frozen: hashed, and
 * every candidate and every critic call sees the same list.
 *
 * Only the deterministic gates decide pass or fail; criteria decide what the critic looks for and how candidates
 * rank.
 */
import {z} from 'zod';
import type {Moodboard} from './moodboard.js';
import type {Motif} from './motif-schema.js';
import {familyCriteria, familyLines, familyOf, type FamilyId} from './families.js';
import {cleanRefs} from './familyRefs.js';

/** Longest criterion text kept (Claude's are clipped to it). */
export const CRITERION_MAX = 400;

export const VIEW_NAMES = ['iso', 'front', 'side', 'top', 'back-iso', 'low', 'exploded'] as const;

export const CriterionSource = z.union([
  z.object({kind: z.literal('text'), quote: z.string().min(2)}),
  z.object({kind: z.literal('region'), imageId: z.string(), regionId: z.string()}),
]);
export type CriterionSource = z.infer<typeof CriterionSource>;

export const Criterion = z.object({
  id: z.string(),
  /** Something that can be seen in renders: "the seat edge steps back in at least two tiers". */
  text: z.string().min(3).max(CRITERION_MAX),
  polarity: z.enum(['want', 'avoid']),
  weight: z.enum(['must', 'should']),
  source: CriterionSource,
  /** Views where it can be judged. */
  views: z.array(z.enum(VIEW_NAMES)).default([]),
});
export type Criterion = z.infer<typeof Criterion>;

export const FrozenCriteria = z.object({version: z.literal(1), criteria: z.array(Criterion), sha: z.string()});
export type FrozenCriteria = z.infer<typeof FrozenCriteria>;

/** What the criteria call returns: flat, no unions, so structured outputs stay simple. */
export const CriteriaProposal = z.object({
  criteria: z.array(z.object({
    text: z.string(),
    polarity: z.enum(['want', 'avoid']),
    weight: z.enum(['must', 'should']),
    sourceKind: z.enum(['text', 'region']),
    /** For a text source: the exact words from the brief. Empty for a region source. */
    quote: z.string(),
    /** For a region source: the region id. Empty for a text source. */
    regionId: z.string(),
    views: z.array(z.enum(VIEW_NAMES)),
  })),
});
export type CriteriaProposal = z.infer<typeof CriteriaProposal>;

/** The parts of a brief a criterion may quote. */
export interface BriefWords {title: string; vibe: string; load: {label: string}; family?: FamilyId | null; familyRefs?: string[] | null}

/** The brief's own words a quote may come from, with its style family's (one line each). */
export const briefText = (b: BriefWords) => {
  const f = familyOf(b.family);
  return [b.title, b.vibe, b.load.label, ...(f ? familyLines(f, cleanRefs(f.id, b.familyRefs)) : [])].filter(Boolean).join('\n');
};

/** Whitespace, quote marks and case are ignored; every other character must match. */
const canon = (s: string) => s.replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, ' ').trim().toLowerCase();
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Too short to tie a criterion to the brief: fewer than three letters or digits ("15 lb" is enough, "15" is not). */
export const quoteTooShort = (quote: string) => (canon(quote).match(/[\p{L}\p{N}]/gu) ?? []).length < 3;
/**
 * A quote is verbatim when it has at least three letters or digits and appears, whole words only, within one line of
 * the brief's words (the title, the style or the load label); a quote may not splice across them.
 */
export function isVerbatim(quote: string, text: string): boolean {
  const q = canon(quote);
  if (quoteTooShort(q)) return false;
  const re = new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRe(q)}($|[^\\p{L}\\p{N}])`, 'u');
  return text.split('\n').some(line => re.test(canon(line)));
}

export interface Rejected {text: string; reason: string}

/**
 * Check Claude's proposed criteria against the brief and moodboard, keep the ones that cite a real source, and add
 * one for every region nothing cites (likes as wants, avoids as avoids), so every region the user marked is checked.
 */
export function criteriaFromProposal(p: CriteriaProposal, brief: BriefWords, mb: Moodboard, motifs: Motif[] = []): {criteria: Criterion[]; rejected: Rejected[]; notes: string[]} {
  const text = briefText(brief), regions = new Map(mb.regions.map(r => [r.id, r]));
  const out: Criterion[] = [], rejected: Rejected[] = [], notes: string[] = [];
  for (const c of p.criteria) {
    const t = c.text.trim().slice(0, CRITERION_MAX);
    if (t.length < 3) { rejected.push({text: t, reason: 'too short to check'}); continue; }
    if (c.sourceKind === 'text') {
      if (!isVerbatim(c.quote, text)) { rejected.push({text: t, reason: quoteTooShort(c.quote) ? `the quote "${c.quote}" is too short to tie it to the brief (it needs three letters or digits)` : `the quote "${c.quote}" is not in the brief's words`}); continue; }
      out.push(Criterion.parse({id: '', text: t, polarity: c.polarity, weight: c.weight, source: {kind: 'text', quote: c.quote.trim()}, views: c.views}));
    } else {
      const r = regions.get(c.regionId.trim());
      if (!r) { rejected.push({text: t, reason: `region "${c.regionId}" is not on the moodboard`}); continue; }
      const polarity = r.polarity === 'avoid' ? 'avoid' : 'want';
      if (polarity !== c.polarity) notes.push(`"${t}" cites region ${r.id}, which is marked ${r.polarity}; it is checked as ${polarity}`);
      out.push(Criterion.parse({id: '', text: t, polarity, weight: c.weight, source: {kind: 'region', imageId: r.imageId, regionId: r.id}, views: c.views}));
    }
  }
  for (const r of mb.regions) {
    if (out.some(c => c.source.kind === 'region' && c.source.regionId === r.id)) continue;
    const m = motifs.find(x => x.regionId === r.id), what = m?.description || r.note || `the marked ${r.aspect}`;
    out.push(Criterion.parse({
      id: '', polarity: r.polarity === 'avoid' ? 'avoid' : 'want', weight: r.polarity === 'avoid' ? 'must' : 'should',
      text: r.polarity === 'avoid' ? `Does not look like: ${what}` : `Shows: ${what}`,
      source: {kind: 'region', imageId: r.imageId, regionId: r.id}, views: [],
    }));
    notes.push(`added a criterion for region ${r.id}, which no proposed criterion cited`);
  }
  out.forEach((c, i) => { c.id = `c${i + 1}`; });
  return {criteria: out, rejected, notes};
}

/** Criteria with a text-only brief and no moodboard: the vibe itself, as one criterion. */
export function vibeCriteria(brief: BriefWords): Criterion[] {
  return brief.vibe.trim() ? [Criterion.parse({id: 'c1', text: `Reads as ${brief.vibe.trim()}`, polarity: 'want', weight: 'must', source: {kind: 'text', quote: brief.vibe.trim()}, views: ['iso', 'front']})] : [];
}

/**
 * Problems with a criteria list: missing sources, unknown regions, quotes not in the brief, duplicate ids. Without a
 * moodboard, region sources cannot be checked here and are taken as frozen.
 */
export function criteriaIssues(cs: Criterion[], brief: BriefWords, mb: Moodboard | null): string[] {
  const out: string[] = [], text = briefText(brief), ids = new Set<string>(), regions = new Map((mb?.regions ?? []).map(r => [r.id, r]));
  for (const c of cs) {
    if (ids.has(c.id)) out.push(`criterion id ${c.id} appears twice`);
    ids.add(c.id);
    if (c.source.kind === 'text' && !isVerbatim(c.source.quote, text)) out.push(`${c.id}: the quote "${c.source.quote}" is not in the brief`);
    if (c.source.kind === 'region' && mb) {
      const r = regions.get(c.source.regionId);
      if (!r) out.push(`${c.id}: region ${c.source.regionId} is not on the moodboard`);
      else if (r.imageId !== c.source.imageId) out.push(`${c.id}: region ${r.id} is on picture ${r.imageId}, not ${c.source.imageId}`);
      else if ((r.polarity === 'avoid') !== (c.polarity === 'avoid')) out.push(`${c.id}: region ${r.id} is marked ${r.polarity} but the criterion is a ${c.polarity}`);
    }
  }
  return out;
}

/** sha-256 hex of a string, in the browser and in Node. */
export async function sha256(s: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
}

/** JSON with object keys sorted, so equal content always hashes the same. */
export function canonicalJSON(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJSON).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().filter(k => (v as Record<string, unknown>)[k] !== undefined).map(k => `${JSON.stringify(k)}:${canonicalJSON((v as Record<string, unknown>)[k])}`).join(',')}}`;
  return JSON.stringify(v);
}

/** Freeze a criteria list for a run. Refuses a list with problems. */
export async function freezeCriteria(cs: Criterion[], brief: BriefWords, mb: Moodboard): Promise<FrozenCriteria> {
  const issues = criteriaIssues(cs, brief, mb);
  if (issues.length) throw new Error(`criteria cannot be frozen: ${issues.join('; ')}`);
  const criteria = cs.map(c => Criterion.parse(c));
  return {version: 1, criteria, sha: await sha256(canonicalJSON(criteria))};
}

/** True when a frozen list still matches its hash (nothing edited it after the run began). */
export async function frozenIntact(f: FrozenCriteria): Promise<boolean> {
  return f.sha === (await sha256(canonicalJSON(f.criteria)));
}

/**
 * A family run's checklist: the family's own criteria (fixed, f1, f2…) first, then the theme pictures' criteria
 * (t1, t2…), each capped at "should" so a theme can rank designs but never outweigh the family. Theme criteria that
 * repeat a family line, or no longer check out against the brief and board, are left out. Null without a family.
 */
export async function familyChecklist(brief: BriefWords, mb: Moodboard, theme: Criterion[] | null): Promise<FrozenCriteria | null> {
  const f = familyOf(brief.family);
  if (!f) return null;
  const refs = cleanRefs(f.id, brief.familyRefs), lines = new Set(familyLines(f, refs).map(canon));
  const extra = (theme ?? [])
    .filter(c => !(c.source.kind === 'text' && lines.has(canon(c.source.quote))))
    .filter(c => !criteriaIssues([c], brief, mb).length)
    .map((c, i) => Criterion.parse({...c, id: `t${i + 1}`, weight: 'should'}));
  return freezeCriteria([...familyCriteria(f, refs), ...extra], brief, mb);
}
