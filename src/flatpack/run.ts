/**
 * A design run: one brief, its frozen inputs (motifs, criteria) and several candidates, each one agent with its own
 * workspace, budget and direction. The manifest is written once when the run starts and never edited; candidate
 * states move through queued → running → finalized | failed | stopped | over-budget and nowhere else.
 */
import {z} from 'zod';
import {Brief} from './brief.js';
import {FrozenCriteria, canonicalJSON, sha256} from './criteria.js';

export const MODEL_IDS = ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-fable-5-2'] as const;

export const Budget = z.object({
  /** The whole run, all candidates. */
  runUsd: z.number().positive().default(40),
  candidateUsd: z.number().positive().default(8),
  candidateTurns: z.number().int().positive().default(60),
  candidateMinutes: z.number().positive().default(45),
});
export type Budget = z.infer<typeof Budget>;

export const CandidateConfig = z.object({
  id: z.string(),
  direction: z.object({concept: z.string(), motifIds: z.array(z.string())}).nullable().default(null),
  model: z.enum(MODEL_IDS).default('claude-opus-5-5'),
  effort: z.enum(['low', 'medium', 'high']).default('medium'),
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
  candidates: z.array(CandidateConfig).min(1),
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

/** The hash a run's inputs are frozen under. */
export const inputsSha = async (brief: Brief, criteria: FrozenCriteria | null) => sha256(canonicalJSON({brief, criteria: criteria?.sha ?? null}));

export async function makeManifest(o: {id: string; brief: Brief; criteria?: FrozenCriteria | null; candidates: number | CandidateConfig[]; concurrency?: number; budget?: Partial<Budget>; directions?: {concept: string; motifIds: string[]}[]; now?: string}): Promise<RunManifest> {
  const n = typeof o.candidates === 'number' ? o.candidates : o.candidates.length;
  const candidates = typeof o.candidates === 'number'
    ? Array.from({length: n}, (_, i) => CandidateConfig.parse({id: `cand-${i + 1}`, direction: o.directions?.[i] ?? null, seed: i + 1}))
    : o.candidates.map(c => CandidateConfig.parse(c));
  return RunManifest.parse({
    version: 1, id: o.id, created: o.now ?? new Date().toISOString(), brief: o.brief, criteria: o.criteria ?? null,
    inputsSha: await inputsSha(o.brief, o.criteria ?? null), concurrency: o.concurrency ?? 1, budget: Budget.parse(o.budget ?? {}), candidates,
  });
}

/** A manifest still matches the inputs it was frozen with. */
export async function manifestIntact(m: RunManifest): Promise<boolean> {
  return m.inputsSha === (await inputsSha(m.brief, m.criteria));
}

/** One candidate's config, to run it again on its own. */
export function candidateConfig(m: RunManifest, id: string): CandidateConfig {
  const c = m.candidates.find(x => x.id === id);
  if (!c) throw new Error(`run ${m.id} has no candidate ${id}`);
  return CandidateConfig.parse(JSON.parse(JSON.stringify(c)));
}
