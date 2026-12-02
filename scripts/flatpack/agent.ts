// The stool agent from the command line: a run folder with run.json (the frozen manifest), events.jsonl (every
// event, tagged) and one folder per candidate (its own build.mjs, params, snapshots, renders and outputs). Turns go
// straight to the SDK; tools run in child processes inside the candidate's folder.
import Anthropic from '@anthropic-ai/sdk';
import {appendFileSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import type {Brief} from '../../src/flatpack/brief.js';
import type {FrozenCriteria} from '../../src/flatpack/criteria.js';
import type {Moodboard} from '../../src/flatpack/moodboard.js';
import type {Message, Transport, TurnResult} from '../../src/flatpack/loop.js';
import {candidateConfig, makeManifest, manifestIntact, RunManifest, type Budget, type CandidateConfig, type CandidateState} from '../../src/flatpack/run.js';
import type {Ranking} from '../../src/flatpack/critic.js';
import {makeReview, rankFinalists, type CriticCalls, type Reviewed} from '../../src/flatpack/review.js';
import {regionSimilarity, type VisionService} from '../../src/flatpack/visionService.js';
import {Scheduler, type RunEvent} from '../../src/flatpack/scheduler.js';
import {template, type StoolHost} from '../../src/flatpack/tools.js';
import {createRecord, FlatRecord, RUNS_DIR} from './record.js';
import {judged} from './run.js';
import {streamStoolTurn, transportError} from './turn.js';

export function nodeTransport(apiKey: string, brief: Brief, criteria: FrozenCriteria | null): Transport {
  const client = new Anthropic({apiKey, maxRetries: 0, timeout: 600_000}); // retries go through the scheduler's gate
  return {
    async turn({config, messages, signal, onNote}): Promise<TurnResult> {
      try {
        const turn = streamStoolTurn(client, {brief, criteria: criteria?.criteria ?? null, direction: config.direction, model: config.model, effort: config.effort, messages: messages as Anthropic.Beta.BetaMessageParam[]}, signal);
        turn.on('contentBlock', b => {
          if (b.type === 'thinking' && b.thinking.trim()) onNote?.(b.thinking.trim());
          if (b.type === 'text' && b.text.trim()) onNote?.(b.text.trim());
        });
        const m = await turn.finalMessage();
        return {content: m.content as unknown as TurnResult['content'], stop_reason: m.stop_reason ?? 'end_turn', stop_details: m.stop_details ?? null, usage: m.usage, model: m.model};
      } catch (e) { throw transportError(e); }
    },
  };
}

const viewArg = (v?: string) => (v && v !== 'sheet' ? v : undefined);

/**
 * Tools on one candidate's folder. The design file runs only in the builder's sandbox; verdicts, renders and outputs
 * come from the judge replaying its log against `brief`, this process's own copy (for a run, the manifest's).
 */
export function nodeHost(rec: FlatRecord, brief: Brief): StoolHost {
  const j = judged(rec, brief);
  return {
    read: () => rec.readBuild(),
    write: s => rec.writeBuild(s),
    async validate() {
      const r = await j.validate();
      return {ok: r.ok, text: `${r.text}${r.stdout ? `\n[build.mjs output]\n${r.stdout}` : ''}`, sha: r.sha, score: r.score, signature: r.signature, stats: r.stats};
    },
    async render(o) {
      const r = await j.render({shade: o.shade ?? 'parts', view: viewArg(o.view), explode: o.explode});
      if (!r.ok || !r.path) return {ok: false, error: r.error};
      return {ok: true, image: readFileSync(r.path).toString('base64'), mediaType: 'image/png', text: `Rendered ${o.view && o.view !== 'sheet' ? `the ${o.view} view` : 'front, side, top, iso, back and low views'} (${o.shade ?? 'parts'}${o.explode ? `, exploded ${o.explode} mm` : ''}).`};
    },
    async size() { return {text: (await j.size()).text}; },
    async suggest() { return {text: (await j.suggest()).text}; },
    async finalize(summary, relaxed) {
      const r = await j.finalize(summary, relaxed);
      return r.ok ? {ok: true, text: `Wrote ${r.files?.join(', ')} to ${rec.outDir}.`} : {ok: false, error: r.error};
    },
  };
}

const stamp = () => new Date().toISOString().slice(0, 19).replace(/:/g, '-');
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 32) || 'stool';

export interface RunOpts {brief: Brief; criteria?: FrozenCriteria | null; moodboard?: Moodboard | null; candidates?: number | CandidateConfig[]; concurrency?: number; budget?: Partial<Budget>; directions?: {concept: string; motifIds: string[]}[]; dir?: string}

/** Make a run folder: run.json and one candidate folder each, every one starting from the same placeholder. */
export async function createRun(o: RunOpts): Promise<{dir: string; manifest: RunManifest}> {
  const dir = o.dir ?? join(RUNS_DIR, `${stamp()}-run-${slug(o.brief.title)}`);
  mkdirSync(dir, {recursive: true});
  const manifest = await makeManifest({id: dir.split('/').pop()!, brief: o.brief, criteria: o.criteria ?? null, moodboard: o.moodboard ?? null, candidates: o.candidates ?? 1, concurrency: o.concurrency ?? 1, budget: o.budget, directions: o.directions});
  writeFileSync(join(dir, 'run.json'), JSON.stringify(manifest, null, 2) + '\n');
  for (const c of manifest.candidates) createRecord({brief: manifest.brief, source: template(manifest.brief), title: `${manifest.brief.title} · ${c.id}`, dir: join(dir, c.id)});
  return {dir, manifest};
}

/** A new run with one candidate of an earlier run, exactly as it was configured. */
export async function rerunCandidate(runDir: string, id: string, dir?: string) {
  const m = RunManifest.parse(JSON.parse(readFileSync(join(runDir, 'run.json'), 'utf8')));
  if (!(await manifestIntact(m))) throw new Error(`${runDir}/run.json was edited after the run started`);
  return createRun({brief: m.brief, criteria: m.criteria, candidates: [candidateConfig(m, id)], budget: m.budget, dir});
}

/**
 * Run every candidate; log events to events.jsonl and states to states.json. With critic calls, each finalize is
 * reviewed (feedback sends the designer back, twice at most) and the finished candidates are ranked pairwise into
 * reviews.json and ranking.json.
 */
export async function runAgents(dir: string, transport: Transport, log: (e: RunEvent) => void = () => {}, signal?: AbortSignal, critic?: {calls: CriticCalls; crops?: Record<string, string>; vision?: VisionService}, preSpentUsd = 0): Promise<CandidateState[]> {
  const manifest = RunManifest.parse(JSON.parse(readFileSync(join(dir, 'run.json'), 'utf8')));
  if (!(await manifestIntact(manifest))) throw new Error('run.json was edited after it was made');
  const events = join(dir, 'events.jsonl');
  const reviewed: Record<string, Reviewed> = {}, criteria = manifest.criteria?.criteria ?? [];
  const rv = critic && criteria.length ? makeReview(critic.calls, criteria, critic.crops ?? {}, (id, r) => { reviewed[id] = r; }, id => reviewed[id]) : null;
  const sched = new Scheduler({
    manifest, transport, preSpentUsd,
    review: rv?.review, reviewBound: rv?.bound, onFinalized: rv?.refresh,
    // Each candidate works only in its own folder.
    makeHost: c => ({host: nodeHost(new FlatRecord(join(dir, c.id)), manifest.brief)}),
    onEvent: e => { appendFileSync(events, JSON.stringify(e.type === 'render' ? {...e, image: `[${e.image.length} base64 chars]`} : e) + '\n'); log(e); },
  });
  signal?.addEventListener('abort', () => sched.stopAll(), {once: true});
  const states = await sched.run();
  let ranking: Ranking | null = null;
  if (critic && criteria.length) {
    const finished = Object.fromEntries(Object.entries(reviewed).filter(([id]) => states.find(s => s.id === id)?.status === 'finalized'));
    writeFileSync(join(dir, 'reviews.json'), JSON.stringify(Object.fromEntries(Object.entries(reviewed).map(([id, r]) => [id, {report: r.report, score: r.score, scoredOn: r.stale ? 'an earlier version (the critic had no rounds left)' : 'the final version'}])), null, 2) + '\n');
    if (Object.keys(finished).length >= 2) {
      let similarity: Record<string, number> | undefined;
      if (critic.vision && critic.crops && Object.keys(critic.crops).length && await critic.vision.available()) {
        try { similarity = await regionSimilarity(critic.vision, critic.crops, Object.fromEntries(Object.entries(finished).map(([id, r]) => [id, r.views.map(v => v.image)]))); } catch { /* diagnostic only */ }
      }
      ranking = await rankFinalists(critic.calls, criteria, finished, {similarity, spend: {reserve: usd => sched.ledger.reserve('ranking', usd), settle: (r, a) => sched.ledger.settle('ranking', r, a)}});
      writeFileSync(join(dir, 'ranking.json'), JSON.stringify({...ranking, similarity: similarity ?? null, costUsd: sched.ledger.spent('ranking'), about: 'The critic ranks; the gates decide pass or fail; the person picks.'}, null, 2) + '\n');
    } else if (states.filter(s => s.status === 'finalized').length >= 2) {
      const why = `not ranked: ${Object.keys(finished).length} of ${states.filter(s => s.status === 'finalized').length} finished stools have a critic review, and the ranking compares reviewed ones`;
      writeFileSync(join(dir, 'ranking.json'), JSON.stringify({order: null, why}, null, 2) + '\n');
    }
  }
  writeFileSync(join(dir, 'states.json'), JSON.stringify({states: [...sched.states.values()], spentUsd: sched.ledger.spent(), retries: sched.gate.retries, ranking: ranking?.order ?? null}, null, 2) + '\n');
  return states;
}

export type {Message};
