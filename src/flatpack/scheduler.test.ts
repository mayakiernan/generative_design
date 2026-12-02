import {test} from 'node:test';
import assert from 'node:assert/strict';
import {GOLDEN} from './brief.js';
import {TransportError, type Message, type Transport, type TurnResult} from './loop.js';
import {advance, candidateConfig, initialState, makeManifest, manifestIntact, RunManifest} from './run.js';
import {RateGate, Scheduler, type RunEvent} from './scheduler.js';
import type {StoolHost} from './tools.js';

const USAGE = {input_tokens: 1000, output_tokens: 500};
const PER_TURN = (1000 * 4 + 500 * 20) / 1e6;
const tick = (ms = 2) => new Promise(r => setTimeout(r, ms));

/** A host that remembers its own file; validate passes once something was written. */
function fakeHost(workspace: string) {
  let source = '// start', validated: string | null = null;
  const host: StoolHost = {
    read: () => source,
    write: s => { source = s; },
    validate: async () => { validated = source; return {ok: source !== '// start', text: source !== '// start' ? 'VALID' : 'fails', sha: source, score: 1.2}; },
    render: async () => ({ok: true, image: 'iVBOR', mediaType: 'image/png' as const, text: 'six views'}),
    size: async () => ({text: 'sized'}),
    suggest: async () => ({text: 'nothing'}),
    finalize: async () => (validated === source && source !== '// start' ? {ok: true, text: 'written'} : {ok: false, error: 'not validated'}),
  };
  return {host, workspace};
}

let ids = 0;
const use = (name: string, input: object) => ({type: 'tool_use', id: `tu${++ids}`, name, input});

/** Write, validate, finalize: one tool call per turn. */
function script(messages: Message[]): TurnResult {
  const turn = messages.filter(m => m.role === 'assistant').length;
  const content = turn === 0 ? [use('write_build', {content: 'export function build(fp) {}'})]
    : turn === 1 ? [use('validate', {})]
    : [use('finalize', {summary: 'done', relaxed: []})];
  return {content, stop_reason: 'tool_use', usage: USAGE, model: 'claude-opus-5-5'};
}

function counting(inner: (m: Message[]) => TurnResult, o: {delay?: number; fail?: (id: string, n: number) => Error | null} = {}) {
  const stats = {inFlight: 0, maxInFlight: 0, calls: 0, byCandidate: new Map<string, number>()};
  const transport: Transport = {
    async turn({config, messages}) {
      stats.calls++;
      const n = (stats.byCandidate.get(config.id) ?? 0) + 1;
      stats.byCandidate.set(config.id, n);
      const err = o.fail?.(config.id, n);
      if (err) throw err;
      stats.inFlight++; stats.maxInFlight = Math.max(stats.maxInFlight, stats.inFlight);
      await tick(o.delay ?? 5);
      stats.inFlight--;
      return inner(messages);
    },
  };
  return {transport, stats};
}

const manifest = (n: number, concurrency: number, budget = {}) => makeManifest({id: 'run-test', brief: GOLDEN.artDecoLaser, candidates: n, concurrency, budget, now: '2026-12-02T00:00:00Z'});

test('six candidates at concurrency 3 all finish; every event is tagged, in sequence', async () => {
  const {transport, stats} = counting(script);
  const events: RunEvent[] = [], hosts: string[] = [];
  const s = new Scheduler({manifest: await manifest(6, 3), transport, makeHost: c => { hosts.push(c.id); return fakeHost(c.id); }, onEvent: e => events.push(e)});
  const states = await s.run();
  assert.deepEqual(states.map(x => x.status), Array(6).fill('finalized'));
  assert.equal(stats.maxInFlight, 3);
  assert.ok(events.every(e => e.runId === 'run-test' && /^cand-\d$/.test(e.candidateId)));
  assert.deepEqual(events.map(e => e.seq), events.map((_, i) => i + 1));
  assert.ok(Math.abs(s.ledger.spent() - 6 * 3 * PER_TURN) < 1e-9, 'every turn is paid for once');
  assert.deepEqual([...new Set(hosts)].length, 6, 'each candidate gets its own host');
});

test('stopping one candidate leaves the others running', async () => {
  const {transport} = counting(script, {delay: 15});
  const s = new Scheduler({manifest: await manifest(3, 3), transport, makeHost: c => fakeHost(c.id), onEvent: e => { if (e.candidateId === 'cand-2' && e.type === 'turn') s.stop('cand-2'); }});
  const states = Object.fromEntries((await s.run()).map(x => [x.id, x.status]));
  assert.deepEqual(states, {'cand-1': 'finalized', 'cand-2': 'stopped', 'cand-3': 'finalized'});
});

test('the run budget stops new turns and new candidates before the cap is passed', async () => {
  // Turns that each cost $0.40 (100k input tokens); a turn is held at the most it could cost (about $0.9) first.
  const {transport, stats} = counting(m => ({...script(m), usage: {input_tokens: 100_000, output_tokens: 0}}));
  const cap = 2.5;
  const s = new Scheduler({manifest: await manifest(4, 1, {runUsd: cap}), transport, makeHost: c => fakeHost(c.id)});
  const states = await s.run();
  assert.ok(s.ledger.spent() <= cap + 1e-9, `spent ${s.ledger.spent()} of ${cap}`);
  assert.ok(states.some(x => x.status === 'over-budget'));
  assert.ok(states.some(x => x.status === 'finalized'));
  assert.ok(stats.calls < 12);
});

test('a candidate stops at its own budget too', async () => {
  // A transport that never finishes: validate forever.
  const {transport} = counting(() => ({content: [use('validate', {})], stop_reason: 'tool_use', usage: {input_tokens: 20000, output_tokens: 4000}, model: 'claude-opus-5-5'}));
  // A turn reserves its worst case (64k output at the fallback's price, about $1.70), so a $4 candidate spends at
  // least $2 before the next turn no longer fits.
  const s = new Scheduler({manifest: await manifest(1, 1, {candidateUsd: 4}), transport, makeHost: c => fakeHost(c.id)});
  const [st] = await s.run();
  assert.equal(st.status, 'over-budget');
  assert.ok(st.costUsd <= 4 + 1e-9 && st.costUsd > 2, String(st.costUsd));
});

test('a 429 pauses the gate and is retried with backoff', async () => {
  const slept: number[] = [];
  const gate = new RateGate({maxInFlight: 2, baseMs: 10, sleep: async ms => { slept.push(ms); await tick(1); }});
  const {transport, stats} = counting(script, {fail: (id, n) => (id === 'cand-1' && n === 2 ? new TransportError('rate limited', 429, 40) : null)});
  const s = new Scheduler({manifest: await manifest(2, 2), transport, makeHost: c => fakeHost(c.id), gate});
  const states = await s.run();
  assert.deepEqual(states.map(x => x.status), ['finalized', 'finalized']);
  assert.equal(gate.retries, 1);
  assert.ok(slept.some(ms => ms >= 39), `slept ${slept}`);
  assert.equal(stats.byCandidate.get('cand-1'), 4, 'the failed call was made again');
  const {transport: t2} = counting(script, {fail: () => new TransportError('bad request', 400)});
  const [st] = await new Scheduler({manifest: await manifest(1, 1), transport: t2, makeHost: c => fakeHost(c.id), gate}).run();
  assert.equal(st.status, 'failed', 'other errors are not retried');
});

test('a near copy of another candidate gets a note after its next tool results', async () => {
  const seen: string[] = [];
  const {transport} = counting(m => {
    const last = m[m.length - 1];
    for (const b of last?.content ?? []) if (b.type === 'text') seen.push(String(b.text));
    return script(m);
  }, {delay: 10});
  const s: Scheduler = new Scheduler({
    manifest: await makeManifest({id: 'r', brief: GOLDEN.artDecoLaser, candidates: 2, concurrency: 2, directions: [{concept: 'tall and stepped', motifIds: ['m-r1']}, {concept: 'wide fan', motifIds: ['m-r2']}]}),
    transport, makeHost: c => fakeHost(c.id), similarity: () => 0.9,
    onEvent: e => { if (e.type === 'validate') s.noteSignature(e.candidateId, 'same'); },
  });
  await s.run();
  assert.ok(seen.some(t => /very like candidate/.test(t) && /m-r/.test(t)), seen.join('\n'));
});

test('a run can be re-run one candidate at a time from its manifest, and edits to its inputs are caught', async () => {
  const m = await manifest(3, 2);
  const again = RunManifest.parse(JSON.parse(JSON.stringify(m)));
  assert.deepEqual(candidateConfig(again, 'cand-2'), m.candidates[1]);
  assert.ok(await manifestIntact(again));
  assert.ok(!(await manifestIntact({...again, brief: {...again.brief, vibe: 'bauhaus'}})));
  assert.throws(() => candidateConfig(m, 'cand-9'), /no candidate/);
});

test('candidate states only move forward', () => {
  const s = advance(initialState('c'), 'running');
  assert.ok(s.startedAt);
  const f = advance(s, 'finalized');
  assert.throws(() => advance(f, 'running'), /cannot go from finalized/);
  assert.throws(() => advance(initialState('c'), 'finalized'), /cannot go from queued/);
});
