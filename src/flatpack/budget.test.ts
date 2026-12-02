// Regression tests from the adversarial review: budget caps are hard. Every model call is held at the most it could
// cost before it is made (turns, critic rounds, pairwise comparisons), retries go only through the shared gate, and
// money spent before a run (directions) counts against it.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {GOLDEN} from './brief.js';
import {BudgetStop} from './critic.js';
import {inputTokensBound, priceOf, turnBound, turnCost, TURN_MAX_TOKENS, type Message, type Transport, type TurnResult} from './loop.js';
import {pairwiseBound, rankFinalists, type CriticCalls, type Reviewed} from './review.js';
import {makeManifest} from './run.js';
import {BudgetLedger, RETRY_STATUSES, Scheduler} from './scheduler.js';
import type {StoolHost} from './tools.js';

let k = 0;
const use = (name: string, input: object) => ({type: 'tool_use', id: `b${++k}`, name, input});
function host(): StoolHost {
  let src = '', checked = '';
  return {
    read: () => src, write: s => { src = s; }, validate: async () => { checked = src; return {ok: true, text: 'VALID', sha: src, score: 1}; },
    render: async () => ({ok: true, image: 'AAAA', mediaType: 'image/jpeg', text: ''}), size: async () => ({text: ''}), suggest: async () => ({text: ''}),
    finalize: async () => (checked === src && src ? {ok: true} : {ok: false, error: 'validate first'}),
  };
}

test('a turn that costs the most it could still cannot take the run past its cap', async () => {
  // Every turn uses the whole output cap and has all its input written to cache, answered by the dearest fallback.
  const transport: Transport = {async turn({messages}): Promise<TurnResult> {
    const n = messages.filter((m: Message) => m.role === 'assistant').length;
    const content = [n === 0 ? use('write_build', {content: 'x'}) : n === 1 ? use('validate', {}) : use('finalize', {summary: 's', relaxed: []})];
    return {content, stop_reason: 'tool_use', usage: {input_tokens: 0, output_tokens: TURN_MAX_TOKENS, cache_creation_input_tokens: inputTokensBound(messages)}, model: 'claude-opus-5'};
  }};
  const cap = 4;
  const s = new Scheduler({manifest: await makeManifest({id: 'r', brief: GOLDEN.artDecoLaser, candidates: 4, concurrency: 3, budget: {runUsd: cap}}), transport, makeHost: () => ({host: host()})});
  await s.run();
  assert.ok(s.ledger.spent() <= cap + 1e-9, `spent ${s.ledger.spent()} of ${cap}`);
  assert.ok(s.ledger.spent() > cap / 2, 'and it did spend');
});

test('the bound prices an unknown model as the dearest, and covers a turn answered by a fallback', () => {
  const msgs = [{role: 'assistant', content: [{type: 'text', text: 'x'.repeat(10_000)}]}];
  const used = {input_tokens: 0, output_tokens: TURN_MAX_TOKENS, cache_creation_input_tokens: inputTokensBound(msgs)};
  assert.ok(turnCost('claude-opus-5', used) <= turnBound('claude-opus-5-5', msgs) + 1e-12);
  assert.ok(priceOf('some-new-model').output >= priceOf('claude-fable-5-2').output);
});

test('a critic round that fails is charged in full, and its cost shows in the candidate\'s cost', async () => {
  const transport: Transport = {async turn({messages}): Promise<TurnResult> {
    const n = messages.filter((m: Message) => m.role === 'assistant').length;
    return {content: [n === 0 ? use('write_build', {content: 'x'}) : n === 1 ? use('validate', {}) : use('finalize', {summary: 's', relaxed: []})], stop_reason: 'tool_use', usage: {input_tokens: 1000, output_tokens: 100}, model: 'claude-opus-5-5'};
  }};
  const s = new Scheduler({
    manifest: await makeManifest({id: 'r', brief: GOLDEN.artDecoLaser, candidates: 1, budget: {runUsd: 10}}), transport, makeHost: () => ({host: host()}),
    reviewBound: 0.9, review: async () => { throw new Error('the critic call failed half way'); },
  });
  const [st] = await s.run();
  assert.equal(st.status, 'finalized');
  assert.ok(s.ledger.spent() >= 0.9, `ledger ${s.ledger.spent()}`);
  assert.ok(st.costUsd >= 0.9, `the lane shows ${st.costUsd}`);
});

test('directions paid before the run count against it', async () => {
  const transport: Transport = {async turn(): Promise<TurnResult> { throw new Error('unused'); }};
  const s = new Scheduler({manifest: await makeManifest({id: 'r', brief: GOLDEN.artDecoLaser, candidates: 1, budget: {runUsd: 1}}), transport, makeHost: () => ({host: host()}), preSpentUsd: 0.7});
  assert.equal(s.ledger.spent(), 0.7);
  const [st] = await s.run();
  assert.equal(st.status, 'over-budget', 'not enough left for a turn');
});

test('pairwise comparisons are reserved; when the budget runs out the critic scores order them', async () => {
  let calls = 0;
  // Each comparison costs the most it could, so the cap binds after two.
  const fake: CriticCalls = {critic: async () => { throw new Error('unused'); }, pairwise: async () => { calls++; return {winner: 'A', reasons: [], cost: pairwiseBound()}; }};
  const fin = (score: number): Reviewed => ({report: {verdicts: [], overall: '', rounds: 1, notes: []}, views: [], score, source: '', stale: false});
  const ledger = new BudgetLedger(pairwiseBound() * 2.5);
  const r = await rankFinalists(fake, [], {a: fin(0.1), b: fin(0.9), c: fin(0.5)}, {ensemble: 1, spend: {reserve: usd => ledger.reserve('ranking', usd), settle: (x, y) => ledger.settle('ranking', x, y)}});
  assert.equal(r.method, 'critic score');
  assert.deepEqual(r.order, ['b', 'c', 'a']);
  assert.ok(calls <= 2 && ledger.spent() <= ledger.runUsd);
  assert.ok(new BudgetStop('x') instanceof Error);
});

test('only the gate retries, and it retries server errors as well as rate limits', () => {
  for (const st of [429, 500, 502, 503, 504, 529]) assert.ok(RETRY_STATUSES.includes(st));
  for (const st of [0, 400, 401, 403, 404, 413]) assert.ok(!RETRY_STATUSES.includes(st));
});

test('prices follow the model that answered, dated ids included; every request names a priced fallback', async () => {
  const {priceOf: p, fallbacksFor, FALLBACK, PRICES} = await import('./loop.js');
  assert.deepEqual(p('claude-opus-4-8-20261101'), PRICES['claude-opus-4-8']);
  assert.deepEqual(p('claude-opus-5-1'), PRICES['claude-opus-5'], 'the longest id it starts with');
  for (const m of ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-fable-5-2']) {
    assert.ok(PRICES[FALLBACK[m]], `${m} falls back to a priced model`);
    assert.deepEqual(fallbacksFor(m), [{model: FALLBACK[m]}]);
  }
  // A whole-cap turn answered by the fallback stays inside the bound.
  const msgs = [{role: 'assistant', content: [{type: 'text', text: 'x'.repeat(5000)}]}];
  const used = {input_tokens: 0, output_tokens: TURN_MAX_TOKENS, cache_creation_input_tokens: inputTokensBound(msgs)};
  for (const m of ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-fable-5-2']) assert.ok(turnCost(FALLBACK[m], used) <= turnBound(m, msgs) + 1e-12, m);
});

test('a turn that fails part way is charged in full; one refused up front is not', async () => {
  const {TransportError: TE} = await import('./loop.js');
  for (const [err, charged] of [[new TE('dropped', 0), true], [new TE('bad request', 400), false], [new TE('overloaded, retries used up', 529), false], [new Error('stream broke'), true]] as const) {
    const transport: Transport = {async turn(): Promise<TurnResult> { throw err; }};
    const s = new Scheduler({manifest: await makeManifest({id: 'r', brief: GOLDEN.artDecoLaser, candidates: 1, budget: {runUsd: 5}}), transport, makeHost: () => ({host: host()})});
    const [st] = await s.run();
    assert.equal(st.status, 'failed');
    assert.equal(s.ledger.spent() > 0.5, charged, `${err.message}: spent ${s.ledger.spent()}`);
    assert.equal(st.costUsd > 0.5, charged, 'and the lane shows it');
  }
});

test('a critic call the API turned away costs nothing, and the failure is reported, not swallowed', async () => {
  const transport: Transport = {async turn({messages}): Promise<TurnResult> {
    const n = messages.filter((m: Message) => m.role === 'assistant').length;
    return {content: [n === 0 ? use('write_build', {content: 'x'}) : n === 1 ? use('validate', {}) : use('finalize', {summary: 's', relaxed: []})], stop_reason: 'tool_use', usage: {input_tokens: 1000, output_tokens: 100}, model: 'claude-opus-5-5'};
  }};
  const busy = Object.assign(new Error('Claude API error 529: overloaded'), {status: 529});
  const events: string[] = [];
  const s = new Scheduler({
    manifest: await makeManifest({id: 'r', brief: GOLDEN.artDecoLaser, candidates: 1, budget: {runUsd: 10}}), transport, makeHost: () => ({host: host()}),
    reviewBound: 0.9, review: async () => { throw busy; }, onEvent: e => { if (e.type === 'review-failed') events.push(e.error); },
  });
  const [st] = await s.run();
  assert.equal(st.status, 'finalized');
  assert.ok(s.ledger.spent() < 0.1, `a refused review is not charged: ${s.ledger.spent()}`);
  assert.deepEqual(events, ['Claude API error 529: overloaded']);
});

test('when the critic\'s second look fails, the first look\'s verdicts are kept', async () => {
  const {critique} = await import('./review.js');
  const criteria = [{id: 'c1', text: 'Stepped uprights', polarity: 'want', weight: 'must', source: {kind: 'text', quote: 'art deco'}, views: []}] as never;
  let n = 0;
  const calls: CriticCalls = {
    critic: async () => {
      if (n++ === 0) return {verdicts: [{criterion: 'c1', verdict: 'unobservable', evidence: [], evidenceRequest: 'low', repair: null}] as never, overall: 'first look', notes: [], cost: 0.05};
      throw Object.assign(new Error('rate limited'), {status: 429});
    },
    pairwise: async () => { throw new Error('unused'); },
  };
  const r = await critique(calls, criteria, host(), {});
  assert.equal(r.report.rounds, 1);
  assert.equal(r.report.overall, 'first look');
  assert.ok(r.report.notes.some(x => x.includes('second look failed')));
  assert.equal(r.cost, 0.05, 'the turned-away second call costs nothing');
});
