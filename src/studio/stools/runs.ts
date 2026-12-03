/**
 * A design's run lives here, outside the page's components, so it keeps going (and keeps saving what finishes) when
 * you switch steps or go back to the home page. One controller per design: its settings, its lanes, its spend.
 * Each finished design is saved to the design the moment it finishes, so a closed tab keeps whatever was done.
 */
import {useSyncExternalStore} from 'react';
import type {Brief} from '../../flatpack/brief';
import type {FrozenCriteria} from '../../flatpack/criteria';
import type {Ranking} from '../../flatpack/critic';
import type {Motif, Synthesis} from '../../flatpack/motif-schema';
import type {Moodboard} from '../../flatpack/moodboard';
import {makeReview, rankFinalists, type Reviewed} from '../../flatpack/review';
import type {CandidateState} from '../../flatpack/run';
import type {RunEvent} from '../../flatpack/scheduler';
import type {Direction} from '../../flatpack/tools';
import {regionSimilarity} from '../../flatpack/visionService';
import {startRun, type PageRun} from './agent';
import {pageCalls, planDirections} from './critic';
import {savedResult, updateDesign} from './designs';
import {pageVision} from './gpu';
import type {BriefWords} from './vision';

export interface Lane {state: CandidateState; note: string; image: string | null; check: string | null; direction: Direction | null; critic: string | null; resultId: string | null}

export interface RunState {
  agents: number; budget: number; useCritic: boolean;
  directions: (Direction & {why?: string})[];
  lanes: Record<string, Lane>;
  ranking: Ranking | null;
  similar: Record<string, number> | null;
  /** What is happening now, or null when idle. */
  running: string | null;
  spent: number;
  error: string | null;
}

export interface StartInput {brief: Brief; words: BriefWords; criteria: FrozenCriteria | null; moodboard: Moodboard; motifs: Motif[]; synthesis: Synthesis | null; getCrops: () => Promise<Record<string, string>>}

export class RunController {
  state: RunState = {agents: 1, budget: 10, useCritic: true, directions: [], lanes: {}, ranking: null, similar: null, running: null, spent: 0, error: null};
  run: PageRun | null = null;
  private listeners = new Set<() => void>();
  /** Spent before the run starts (planning directions); the run's ledger starts from it. */
  private preSpent = 0;

  constructor(readonly designId: string) {}

  subscribe = (l: () => void) => { this.listeners.add(l); return () => { this.listeners.delete(l); }; };
  set(patch: Partial<RunState> | ((s: RunState) => Partial<RunState>)) {
    this.state = {...this.state, ...(typeof patch === 'function' ? patch(this.state) : patch)};
    for (const l of this.listeners) l();
    for (const l of all) l();
  }
  get busy() { return this.state.running !== null; }
  critic(criteria: FrozenCriteria | null) { return this.state.useCritic && !!criteria?.criteria.length; }

  async plan(words: BriefWords, motifs: Motif[], synthesis: Synthesis | null, criteria: FrozenCriteria | null) {
    this.set({error: null, running: 'Planning directions…'});
    try {
      const d = await planDirections(words, motifs, synthesis, criteria?.criteria ?? null, this.state.agents);
      this.preSpent += d.cost;
      this.set(s => ({directions: d.directions, spent: s.spent + d.cost}));
    } catch (e) { this.set({error: e instanceof Error ? e.message : String(e)}); } finally { this.set({running: null}); }
  }

  private onEvent = (e: RunEvent) => {
    this.set(s => {
      const l = s.lanes[e.candidateId];
      if (!l) return {};
      const next: Lane = {...l, state: this.run?.scheduler.states.get(e.candidateId) ?? l.state};
      if (e.type === 'note') next.note = e.text.split('\n')[0].slice(0, 200);
      if (e.type === 'tool') next.note = `Running ${e.name.replace('_', ' ')}…`;
      if (e.type === 'render') next.image = `data:${e.mediaType};base64,${e.image}`;
      if (e.type === 'validate') next.check = e.text.split('\n')[0];
      if (e.type === 'review') {
        const met = e.report.verdicts.filter(v => v.verdict === 'met').length;
        next.critic = `Critic, round ${e.round}: ${met} of ${e.report.verdicts.length} met${e.feedback ? '; sent back with feedback' : ''}. ${e.report.overall}`;
      }
      if (e.type === 'review-failed') next.critic = `Critic, round ${e.round}: could not review (${e.error}).`;
      if (e.type === 'status' && e.reason && e.status !== 'running') next.note = e.reason;
      const spent = e.type === 'turn' || e.type === 'status' || e.type === 'review' || e.type === 'review-failed' ? this.run?.scheduler.ledger.spent() ?? s.spent : s.spent;
      return {lanes: {...s.lanes, [e.candidateId]: next}, spent};
    });
  };

  async start(o: StartInput) {
    const critic = this.critic(o.criteria), {agents, budget, directions} = this.state;
    this.set({error: null, ranking: null, similar: null, lanes: {}});
    const preSpentUsd = this.preSpent;
    this.preSpent = 0;
    const reviewed: Record<string, Reviewed> = {};
    try {
      const crops = critic ? await o.getCrops() : {};
      const rv = critic ? makeReview(pageCalls, o.criteria!.criteria, crops, (id, x) => { reviewed[id] = x; }, id => reviewed[id]) : null;
      let runId = '';
      const directionOf = (id: string) => this.state.lanes[id]?.direction?.concept ?? null;
      const r = await startRun({
        preSpentUsd, review: rv?.review, reviewBound: rv?.bound, onFinalized: rv?.refresh,
        brief: o.brief, criteria: o.criteria, moodboard: o.moodboard, candidates: agents, concurrency: Math.min(agents, 2), budget: {runUsd: budget, candidateUsd: budget},
        directions: directions.length ? directions.map(d => ({concept: d.concept, motifIds: d.motifIds})) : undefined, onEvent: this.onEvent,
        onFinished: f => {
          const saved = savedResult(f, runId, o.brief, directionOf(f.candidateId));
          updateDesign(this.designId, d => ({...d, results: [...d.results.filter(x => x.id !== saved.id), saved]}));
          this.set(s => (s.lanes[f.candidateId] ? {lanes: {...s.lanes, [f.candidateId]: {...s.lanes[f.candidateId], resultId: saved.id}}} : {}));
        },
      });
      runId = r.manifest.id;
      this.run = r;
      this.set({running: 'Designing…', lanes: Object.fromEntries(r.manifest.candidates.map(c => [c.id, {state: r.scheduler.states.get(c.id)!, note: 'Waiting to start', image: null, check: null, direction: c.direction, critic: null, resultId: null}]))});
      await r.done;
      const done = Object.fromEntries(Object.entries(reviewed).filter(([id]) => r.scheduler.states.get(id)?.status === 'finalized'));
      if (critic && Object.keys(done).length >= 2) {
        this.set({running: 'Ranking the finished designs…'});
        // With the vision service, how close each design's renders are to the moodboard breaks ties (never a gate).
        let similarity: Record<string, number> | undefined;
        if (Object.keys(crops).length && await pageVision.available()) {
          try {
            similarity = await regionSimilarity(pageVision, crops, Object.fromEntries(Object.entries(done).map(([id, x]) => [id, x.views.map(v => v.image)])));
            this.set({similar: similarity});
          } catch { /* a diagnostic: the ranking goes on without it */ }
        }
        const ranking = await rankFinalists(pageCalls, o.criteria!.criteria, done, {similarity, onCost: () => this.set({spent: r.scheduler.ledger.spent()}), spend: {reserve: usd => r.scheduler.ledger.reserve('ranking', usd), settle: (a, b) => r.scheduler.ledger.settle('ranking', a, b)}});
        this.set({ranking});
        updateDesign(this.designId, d => ({...d, results: d.results.map(x => (x.runId === runId ? {...x, rank: ranking.order.includes(x.candidateId) ? ranking.order.indexOf(x.candidateId) + 1 : null} : x))}));
      }
    } catch (e) { this.set({error: e instanceof Error ? e.message : String(e)}); } finally {
      this.set({running: null, ...(this.run ? {spent: this.run.scheduler.ledger.spent()} : {})});
    }
  }

  stop(id: string) { this.run?.scheduler.stop(id); }
  stopAll() { this.run?.scheduler.stopAll(); }
}

const controllers = new Map<string, RunController>();
const all = new Set<() => void>();
export function runFor(designId: string): RunController {
  let c = controllers.get(designId);
  if (!c) { c = new RunController(designId); controllers.set(designId, c); }
  return c;
}
/** True while any design's run is going (the page warns before it is closed). */
export const anyRunning = () => [...controllers.values()].some(c => c.busy);
export function useRun(designId: string): [RunState, RunController] {
  const c = runFor(designId);
  return [useSyncExternalStore(c.subscribe, () => c.state), c];
}
/** Which designs are running right now, for the home page. */
export function useRunning(): Set<string> {
  const key = useSyncExternalStore(l => { all.add(l); return () => { all.delete(l); }; }, () => [...controllers.values()].filter(c => c.busy).map(c => c.designId).join(','));
  return new Set(key ? key.split(',') : []);
}
export function dropRun(designId: string) { controllers.get(designId)?.stopAll(); controllers.delete(designId); }
