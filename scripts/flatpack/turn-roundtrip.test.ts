// A legitimate multi-turn run through the real turn endpoint: the server signs each turn, the page's loop sends the
// history back (tool results, notes, critic feedback), and nothing legitimate is refused. Anthropic is stubbed: each
// request gets a scripted streamed reply, so nothing leaves this process.
import {after, before, test} from 'node:test';
import assert from 'node:assert/strict';
import {GOLDEN, parseBrief} from '../../src/flatpack/brief.js';
import {TransportError, type Transport, type TurnResult} from '../../src/flatpack/loop.js';
import {makeManifest} from '../../src/flatpack/run.js';
import {Scheduler} from '../../src/flatpack/scheduler.js';
import type {StoolHost} from '../../src/flatpack/tools.js';
import {handleStools} from './api.js';

const realFetch = globalThis.fetch;
let calls = 0;
const ev = (t: string, d: object) => `event: ${t}\ndata: ${JSON.stringify({type: t, ...d})}\n\n`;
/** Write, validate, finalize; again after feedback. Each turn: a thinking block (with signature), text, one tool call. */
function reply(turn: number): string {
  const tool = [['write_build', {content: `export function build(fp) {}\n// v${turn} é ✓ 段\n`}], ['validate', {}], ['finalize', {summary: 'done', relaxed: []}]][turn % 3];
  const msg = {id: `msg_${turn}`, type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [], stop_reason: null, stop_sequence: null, usage: {input_tokens: 1000, output_tokens: 1}};
  return ev('message_start', {message: msg})
    + ev('content_block_start', {index: 0, content_block: {type: 'thinking', thinking: '', signature: ''}}) + ev('content_block_delta', {index: 0, delta: {type: 'signature_delta', signature: `sig-${turn}+/=`}}) + ev('content_block_stop', {index: 0})
    + ev('content_block_start', {index: 1, content_block: {type: 'text', text: ''}}) + ev('content_block_delta', {index: 1, delta: {type: 'text_delta', text: `Turn ${turn}: “working” — ok.`}}) + ev('content_block_stop', {index: 1})
    + ev('content_block_start', {index: 2, content_block: {type: 'tool_use', id: `toolu_${turn}`, name: tool[0], input: {}}}) + ev('content_block_delta', {index: 2, delta: {type: 'input_json_delta', partial_json: JSON.stringify(tool[1])}}) + ev('content_block_stop', {index: 2})
    + ev('message_delta', {delta: {stop_reason: 'tool_use', stop_sequence: null}, usage: {output_tokens: 200}}) + ev('message_stop', {});
}
before(() => {
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    if (!String(url).includes('anthropic.com')) return realFetch(url, init);
    const body = JSON.parse(String(init?.body));
    calls++;
    return new Response(reply((body.messages.length - 1) / 2), {status: 200, headers: {'content-type': 'text/event-stream', 'request-id': `req_${calls}`}});
  }) as typeof fetch;
});
after(() => { globalThis.fetch = realFetch; });

/** The page's transport, but calling the handler in process. */
function endpointTransport(brief: object): Transport {
  return {
    async turn({config, messages}): Promise<TurnResult> {
      const res = await handleStools(new Request('http://localhost:4191/api/stools', {method: 'POST', body: JSON.stringify({op: 'turn', brief, criteria: null, direction: config.direction, model: config.model, effort: config.effort, messages}), headers: {'content-type': 'application/json', origin: 'http://localhost:4191', host: 'localhost:4191'}}), {deployed: false, apiKey: 'sk-ant-test-secret'});
      const text = await res.text();
      if (!res.ok) throw new TransportError(text, res.status);
      const events = text.trim().split('\n').map(l => JSON.parse(l)), m = events.find(e => e.type === 'message'), err = events.find(e => e.type === 'error');
      if (err) throw new TransportError(err.message, err.status ?? 0);
      return m;
    },
  };
}

function host(): StoolHost {
  let src = '', checked = '';
  return {
    read: () => src, write: s => { src = s; }, validate: async () => { checked = src; return {ok: true, text: 'VALID', sha: src, score: 1}; },
    render: async () => ({ok: true, image: 'AAAA', mediaType: 'image/jpeg', text: ''}), size: async () => ({text: ''}), suggest: async () => ({text: ''}),
    finalize: async () => (checked === src && src ? {ok: true, text: 'written'} : {ok: false, error: 'validate first'}),
  };
}

test('a run with long critic feedback goes through the signed endpoint turn after turn', async () => {
  const brief = parseBrief(GOLDEN.artDecoLaser);
  // Feedback far over the note limit (30 violated musts with long repairs): the loop must shorten it, not get refused.
  const longFeedback = Array.from({length: 30}, (_, i) => `- criterion ${i}: not met (front: ${'detail '.repeat(80)})`).join('\n');
  let rounds = 0;
  const s = new Scheduler({
    manifest: await makeManifest({id: 'r', brief, candidates: 1, budget: {runUsd: 20}}), transport: endpointTransport(brief), makeHost: () => ({host: host()}),
    reviewBound: 0.5, review: async () => (rounds++ === 0 ? {report: {verdicts: [], overall: '', rounds: 1, notes: []}, feedback: longFeedback, cost: 0.1} : null),
  });
  const [st] = await s.run();
  assert.equal(st.status, 'finalized', st.reason ?? '');
  assert.equal(st.turn, 6, 'three turns, feedback, three more');
  assert.equal(calls >= 6, true);
});

test('a signed turn cannot be moved into a conversation with another brief', async () => {
  const brief = parseBrief(GOLDEN.artDecoLaser), other = parseBrief({...GOLDEN.artDecoLaser, vibe: 'bauhaus'});
  const t = endpointTransport(brief), first = await t.turn({config: {id: 'c', direction: null, model: 'claude-opus-5-5', effort: 'medium'}, messages: [], signal: new AbortController().signal});
  const history = [{role: 'assistant' as const, content: first.content, sig: first.sig}, {role: 'user' as const, content: [{type: 'tool_result', tool_use_id: 'toolu_0', content: 'ok'}]}];
  await assert.doesNotReject(t.turn({config: {id: 'c', direction: null, model: 'claude-opus-5-5', effort: 'medium'}, messages: history, signal: new AbortController().signal}));
  await assert.rejects(endpointTransport(other).turn({config: {id: 'c', direction: null, model: 'claude-opus-5-5', effort: 'medium'}, messages: history, signal: new AbortController().signal}), /not written by this server/);
  await assert.rejects(t.turn({config: {id: 'c', direction: null, model: 'claude-sonnet-5-5', effort: 'medium'}, messages: history, signal: new AbortController().signal}), /not written by this server/, 'nor into another model');
});
