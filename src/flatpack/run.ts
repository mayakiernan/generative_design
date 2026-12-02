/**
 * A design run: one brief, its frozen inputs (motifs, criteria) and several candidates, each one agent with its own
 * workspace, budget and direction. The manifest is written once when the run starts and never edited; candidate
 * states move through queued → running → finalized | failed | stopped | over-budget and nowhere else.
 */
import {z} from 'zod';
import {Brief} from './brief.js';
import {FrozenCriteria, canonicalJSON, criteriaIssues, frozenIntact, sha256} from './criteria.js';
import type {Moodboard} from './moodboard.js';

export const MODEL_IDS = ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-fable-5-2'] as const;

export const Budget = z.object({
  /** The whole run, all candidates. */
  runUsd: z.number().positive().default(10),
  /** With one candidate it may use the whole run budget. */
  candidateUsd: z.number().positive().default(10),
  candidateTurns: z.number().int().positive().default(60),
  candidateMinutes: z.number().positive().default(120),
});
export type Budget = z.infer<typeof Budget>;

export const CandidateConfig = z.object({
  /** Also the candidate's folder name on the command line, so kept to safe characters. */
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,31}$/, 'candidate ids are 1–32 lowercase letters, digits and dashes'),
  direction: z.object({concept: z.string(), motifIds: z.array(z.string())}).nullable().default(null),
  model: z.enum(MODEL_IDS).default('claude-opus-5-5'),
  effort: z.enum(['low', 'medium', 'high']).default('high'),
  seed: z.number().int().optional(),
});
export type CandidateConfig = z.infer<typeof CandidateConfig>;

export const RunManifest = z.object({
  version: z.literal(1),
  id: z.string(),
  created: z.string(),
  brief: Brief,
  /** Hash of the brief (with its motifs) and criteria: what every candidate was given. */
  inputsSha: z.string(),
  criteria: FrozenCriteria.nullable().default(null),
  concurrency: z.number().int().min(1).max(8).default(1),
  budget: Budget,
  candidates: z.array(CandidateConfig).min(1).max(16).refine(cs => new Set(cs.map(c => c.id)).size === cs.length, 'candidate ids must be unique'),
});
export type RunManifest = z.infer<typeof RunManifest>;

export const STATUSES = ['queued', 'running', 'finalized', 'failed', 'stopped', 'over-budget'] as const;
export type Status = (typeof STATUSES)[number];
const NEXT: Record<Status, Status[]> = {
  queued: ['running', 'stopped', 'over-budget'],
  running: ['finalized', 'failed', 'stopped', 'over-budget'],
  finalized: [], failed: [], stopped: [], 'over-budget': [],
};
export const isDone = (s: Status) => NEXT[s].length === 0;

export interface CandidateState {
  id: string; status: Status; turn: number; costUsd: number;
  startedAt: string | null; endedAt: string | null; reason: string | null;
  /** The last validation's score (worst margin), and whether it passed. */
  score: number | null; valid: boolean;
  summary: string | null; relaxed: string[];
}

export const initialState = (id: string): CandidateState => ({id, status: 'queued', turn: 0, costUsd: 0, startedAt: null, endedAt: null, reason: null, score: null, valid: false, summary: null, relaxed: []});

/** Move a candidate to a new status; refuses moves the status machine does not allow. */
export function advance(s: CandidateState, to: Status, patch: Partial<CandidateState> = {}, now = () => new Date().toISOString()): CandidateState {
  if (!NEXT[s.status].includes(to)) throw new Error(`candidate ${s.id}: cannot go from ${s.status} to ${to}`);
  return {...s, ...patch, status: to, ...(to === 'running' ? {startedAt: now()} : isDone(to) ? {endedAt: now()} : {})};
}

/** The hash a run is frozen under: everything in the manifest except the hash itself (criteria in full). */
export const manifestSha = async (m: Omit<RunManifest, 'inputsSha'> & {inputsSha?: string}) => {
  const {inputsSha: _, ...rest} = m;
  return sha256(canonicalJSON(rest));
};

/**
 * Make a run's manifest. Criteria must still match their own hash and cite the brief's words (and, given the
 * moodboard, regions that are on it with the right polarity); a stale checklist is refused rather than run.
 */
export async function makeManifest(o: {id: string; brief: Brief; criteria?: FrozenCriteria | null; moodboard?: Moodboard | null; candidates: number | CandidateConfig[]; concurrency?: number; budget?: Partial<Budget>; directions?: {concept: string; motifIds: string[]}[]; now?: string}): Promise<RunManifest> {
  if (o.criteria) {
    if (!(await frozenIntact(o.criteria))) throw new Error('the checklist was edited after it was frozen; write it again');
    const issues = criteriaIssues(o.criteria.criteria, o.brief, o.moodboard ?? null);
    if (issues.length) throw new Error(`the checklist no longer matches the brief and moodboard (${issues.join('; ')}); write it again`);
  }
  const n = typeof o.candidates === 'number' ? o.candidates : o.candidates.length;
  const candidates = typeof o.candidates === 'number'
    ? Array.from({length: n}, (_, i) => CandidateConfig.parse({id: `cand-${i + 1}`, direction: o.directions?.[i] ?? null, seed: i + 1}))
    : o.candidates.map(c => CandidateConfig.parse(c));
  const body = RunManifest.parse({
    version: 1, id: o.id, created: o.now ?? new Date().toISOString(), brief: o.brief, criteria: o.criteria ?? null,
    inputsSha: 'pending', concurrency: o.concurrency ?? 1, budget: Budget.parse(o.budget ?? {}), candidates,
  });
  return {...body, inputsSha: await manifestSha(body)};
}

/**
 * A manifest read back from disk still matches its hash and its criteria still match theirs. The hash catches edits,
 * not forgery (anyone can recompute it); a running process keeps its own copy and never re-reads the file.
 */
export async function manifestIntact(m: RunManifest): Promise<boolean> {
  return m.inputsSha === (await manifestSha(m)) && (!m.criteria || (await frozenIntact(m.criteria)));
}

/** One candidate's config, to run it again on its own. */
export function candidateConfig(m: RunManifest, id: string): CandidateConfig {
  const c = m.candidates.find(x => x.id === id);
  if (!c) throw new Error(`run ${m.id} has no candidate ${id}`);
  return CandidateConfig.parse(JSON.parse(JSON.stringify(c)));
}
