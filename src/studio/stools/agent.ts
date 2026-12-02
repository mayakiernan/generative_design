/**
 * The Stools page's design run: the scheduler, with each turn posted to /api/stools (which adds the system prompt,
 * tools and first message and streams one assistant turn back) and each candidate's tools run in its own Web
 * Worker. The API key never reaches the page; the design files never reach the server except as conversation.
 */
import type {Brief} from '../../flatpack/brief';
import type {Moodboard} from '../../flatpack/moodboard';
import {canonicalJSON, sha256, type FrozenCriteria} from '../../flatpack/criteria';
import {TransportError, type Transport, type TurnResult} from '../../flatpack/loop';
import {makeManifest, type Budget, type CandidateConfig, type RunManifest} from '../../flatpack/run';
import {Scheduler, type RunEvent, type SchedulerOpts} from '../../flatpack/scheduler';
import {template, type Direction, type StoolHost} from '../../flatpack/tools';
import {StoolsClient} from './client';
import type {AgentOpResult} from './agentOps';

/** A build that runs longer than this is stopped (an endless loop, most likely). */
const OP_TIMEOUT_MS = 120_000;
/** Browsers hold one geometry kernel per worker; more than this many at once is too much memory. */
export const MAX_BROWSER_CONCURRENCY = 4;

export function browserTransport(brief: Brief, criteria: FrozenCriteria | null): Transport {
  return {
    async turn({config, messages, signal, onNote}): Promise<TurnResult> {
      const body = {op: 'turn', brief, criteria: criteria?.criteria ?? null, direction: config.direction, model: config.model, effort: config.effort, messages};
      const res = await fetch('/api/stools', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body), signal});
      if (!res.ok || !res.body) {
        const text = await res.text().catch(() => '');
        let msg = text;
        try { msg = JSON.parse(text).error ?? text; } catch { /* not JSON */ }
        throw new TransportError(msg || `the server answered ${res.status}`, res.status);
      }
      const reader = res.body.getReader(), decoder = new TextDecoder();
      let buf = '', message: TurnResult | null = null;
      for (let r = await reader.read(); !r.done; r = await reader.read()) {
        buf += decoder.decode(r.value, {stream: true});
        for (let nl = buf.indexOf('\n'); nl >= 0; nl = buf.indexOf('\n')) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line) continue;
          const ev = JSON.parse(line);
          if (ev.type === 'note') onNote?.(ev.text);
          if (ev.type === 'message') message = ev;
          // Status 0 (unknown) is not retried: a turn that ran past the server's time limit should not run again.
          if (ev.type === 'error') throw new TransportError(ev.message, typeof ev.status === 'number' ? ev.status : 0, ev.retryAfterMs);
        }
      }
      if (!message) throw new TransportError('the turn ended without a reply', 500);
      return message;
    },
  };
}

export interface Finished {candidateId: string; summary: string; relaxed: string[]; source: string; overrides: Record<string, number>; result: Extract<AgentOpResult, {op: 'finish'}>}

/**
 * One candidate's workspace: its own file, its own numbers and two workers of its own. The builder runs the design
 * file (to record its calls, or to propose sizes); the judge never sees design code and decides everything that
 * counts (validate, the renders, finish) by replaying the builder's log.
 */
export function browserHost(brief: Brief, candidateId: string, onFinished: (f: Finished) => void): {host: StoolHost; dispose: () => void; state: () => {source: string; overrides: Record<string, number>}} {
  // The judge lives as long as the candidate (it never runs design code). Each builder job gets a fresh worker that
  // is stopped afterwards, so nothing one design file leaves behind can answer for a later one.
  const judge = new StoolsClient();
  const builderJob = async <T,>(work: (b: StoolsClient) => Promise<T>): Promise<T> => {
    const b = new StoolsClient();
    try { return await timed(b, work(b)); } finally { b.terminate(); }
  };
  let source = template(brief), overrides: Record<string, number> = {}, validated: {sha: string; ok: boolean} | null = null;
  const shaNow = () => sha256(canonicalJSON({source, overrides}));
  const timed = async <T,>(client: StoolsClient, work: Promise<T>): Promise<T> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => { client.terminate(); reject(new Error(`build.mjs ran for more than ${OP_TIMEOUT_MS / 1000} s and was stopped (an endless loop?)`)); }, OP_TIMEOUT_MS); });
    try { return await Promise.race([work, timeout]); } finally { clearTimeout(timer); }
  };
  const record = () => builderJob(b => b.record(brief, source, overrides));
  const judged = async <T extends 'validate' | 'render' | 'finish'>(req: {op: T} & Record<string, unknown>): Promise<Extract<AgentOpResult, {op: T}>> =>
    timed(judge, judge.agent(brief, overrides, {...req, log: await record()} as never)) as Promise<Extract<AgentOpResult, {op: T}>>;
  const host: StoolHost = {
    read: () => source,
    write: s => { source = s; },
    async validate() {
      const sha = await shaNow();
      try {
        const r = await judged({op: 'validate'});
        validated = {sha, ok: r.ok};
        return {ok: r.ok, text: r.text, sha, score: r.score, signature: r.signature ?? undefined, stats: r.stats ?? undefined};
      } catch (e) { validated = {sha, ok: false}; return {ok: false, text: e instanceof Error ? e.message : String(e), sha, score: 0}; }
    },
    async render(o) {
      try { const r = await judged({op: 'render', opts: o}); return r.ok ? {ok: true, image: r.image, mediaType: 'image/jpeg' as const, text: r.text} : {ok: false, error: r.error}; } catch (e) { return {ok: false, error: e instanceof Error ? e.message : String(e)}; }
    },
    async size() {
      try {
        // The builder proposes numbers; the judge validates them before they count.
        const r = await builderJob(b => b.agent(brief, overrides, {op: 'size', source})) as Extract<AgentOpResult, {op: 'size'}>;
        overrides = Object.fromEntries(Object.entries(r.overrides).filter(([, v]) => Number.isFinite(v)));
        const v = await host.validate();
        return {text: `${r.text.split('\n\n')[0]}\n\n${v.text}`};
      } catch (e) { return {text: `size could not run: ${e instanceof Error ? e.message : String(e)}`}; }
    },
    async suggest() {
      try { return {text: ((await builderJob(b => b.agent(brief, overrides, {op: 'suggest', source}))) as Extract<AgentOpResult, {op: 'suggest'}>).text}; } catch (e) { return {text: `suggest could not run: ${e instanceof Error ? e.message : String(e)}`}; }
    },
    async finalize(summary, relaxed) {
      if (!validated || validated.sha !== (await shaNow())) return {ok: false, error: 'build.mjs or its numbers changed since they last validated; validate again (and get VALID) before finalizing'};
      if (!validated.ok) return {ok: false, error: 'the current design did not pass validation; fix it and validate until VALID before finalizing'};
      const r = await judged({op: 'finish', summary, relaxed}).catch(e => ({op: 'finish' as const, ok: false, error: e instanceof Error ? e.message : String(e)}));
      if (!r.ok) return {ok: false, error: r.error ?? 'could not finish'};
      onFinished({candidateId, summary, relaxed, source, overrides, result: r});
      return {ok: true, text: 'The design is shown to the user with its cut sheet, assembly guide and report.'};
    },
  };
  return {host, dispose: () => judge.terminate(), state: () => ({source, overrides})};
}

export interface PageRun {manifest: RunManifest; scheduler: Scheduler; done: Promise<void>}

/** Start a run on the page. */
export async function startRun(o: {brief: Brief; criteria: FrozenCriteria | null; moodboard?: Moodboard | null; candidates: number; concurrency: number; budget: Partial<Budget>; directions?: Direction[]; model?: CandidateConfig['model']; onEvent: (e: RunEvent) => void; onFinished: (f: Finished) => void; review?: SchedulerOpts['review']; reviewBound?: number; onFinalized?: SchedulerOpts['onFinalized']; preSpentUsd?: number}): Promise<PageRun> {
  const manifest = await makeManifest({
    id: `run-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}`, brief: o.brief, criteria: o.criteria, moodboard: o.moodboard ?? null,
    candidates: Array.from({length: o.candidates}, (_, i) => ({id: `cand-${i + 1}`, direction: o.directions?.[i] ?? null, model: o.model ?? 'claude-opus-5-5', effort: 'medium', seed: i + 1})),
    concurrency: Math.min(MAX_BROWSER_CONCURRENCY, o.concurrency), budget: o.budget,
  });
  const scheduler = new Scheduler({
    manifest, transport: browserTransport(o.brief, o.criteria), onEvent: o.onEvent, review: o.review, reviewBound: o.reviewBound, onFinalized: o.onFinalized, preSpentUsd: o.preSpentUsd,
    makeHost: c => { const h = browserHost(o.brief, c.id, o.onFinished); return {host: h.host, dispose: h.dispose}; },
  });
  return {manifest, scheduler, done: scheduler.run().then(() => undefined)};
}
