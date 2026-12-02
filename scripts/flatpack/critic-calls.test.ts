import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {GOLDEN, parseBrief} from '../../src/flatpack/brief.js';
import {Criterion, freezeCriteria} from '../../src/flatpack/criteria.js';
import {CriticAnswer, DirectionsAnswer, PairwiseAnswer} from '../../src/flatpack/critic.js';
import type {Message, Transport, TurnResult} from '../../src/flatpack/loop.js';
import {Motif} from '../../src/flatpack/motif-schema.js';
import {handleStools} from './api.js';
import {createRun, runAgents} from './agent.js';
import {askCalls} from './critic-calls.js';
import {REPO} from './record.js';
import type {Ask} from './vision.js';

const SAMPLE = JSON.parse(readFileSync(new URL('./fixtures/critic-sample.json', import.meta.url), 'utf8'));
const IMG = 'data:image/jpeg;base64,/9j/AAAA';
const replay = (queue: unknown[]): Ask => async ({schema}) => ({parsed: schema.parse(queue.shift()) as never, model: 'replay', usage: {input_tokens: 5000, output_tokens: 800}});
const call = (body: object, ask: Ask) => handleStools(new Request('http://localhost:4191/api/stools', {method: 'POST', body: JSON.stringify(body), headers: {'content-type': 'application/json', origin: 'http://localhost:4191', host: 'localhost:4191'}}), {deployed: false, ask});

const CRIT = ['c1', 'c2', 'c3'].map((id, i) => Criterion.parse({id, text: `criterion ${id}`, polarity: 'want', weight: i < 2 ? 'must' : 'should', source: i === 1 ? {kind: 'region', imageId: 'fan', regionId: 'r2'} : {kind: 'text', quote: 'art deco'}, views: []}));
const VIEWS = ['iso-clay', 'iso-plywood', 'front', 'side'].map(name => ({name, image: IMG}));

test('the sample answers fit the critic schemas', () => {
  CriticAnswer.parse(SAMPLE.critic); PairwiseAnswer.parse(SAMPLE.pairwise); DirectionsAnswer.parse(SAMPLE.directions);
});

test('/api/stools critic: verdicts held to the list and to the views shown', async () => {
  const res = await call({op: 'critic', criteria: CRIT, views: VIEWS, crops: [{criterion: 'c2', image: IMG}]}, replay([SAMPLE.critic]));
  assert.equal(res.status, 200, await res.clone().text());
  const out = await res.json() as {verdicts: {criterion: string; verdict: string; repair: string | null}[]; notes: string[]; cost: number};
  assert.deepEqual(out.verdicts.map(v => `${v.criterion}:${v.verdict}`), ['c1:met', 'c2:violated', 'c3:unobservable']);
  assert.equal(out.verdicts[1].repair, 'cut a half fan into each upright above the base');
  assert.ok(out.notes.some(n => n.includes('c9')));
  assert.ok(out.cost > 0);
  assert.equal((await call({op: 'critic', criteria: CRIT, views: VIEWS, crops: [{criterion: 'c7', image: IMG}]}, replay([]))).status, 400, 'a picture for a criterion not on the list');
  assert.equal((await call({op: 'critic', criteria: CRIT, views: [{name: 'x-ray', image: IMG}], crops: []}, replay([]))).status, 400, 'a view not in the set');
});

test('/api/stools pairwise and directions', async () => {
  const p = await (await call({op: 'pairwise', criteria: CRIT, a: VIEWS.slice(0, 3), b: VIEWS.slice(0, 3)}, replay([SAMPLE.pairwise]))).json() as {winner: string};
  assert.equal(p.winner, 'A');
  const motifs = ['r1', 'r2', 'r3'].map((r, i) => Motif.parse({id: `m-${r}`, regionId: r, imageId: 'x', polarity: i === 2 ? 'avoid' : 'like', description: 'd', geometry: 'other', appliesTo: 'any', helper: 'stepped', params: {}}));
  const d = await (await call({op: 'directions', brief: {title: 't', vibe: 'art deco', load: {label: '15 lb'}}, motifs, n: 2}, replay([SAMPLE.directions]))).json() as {directions: {motifIds: string[]}[]; notes: string[]};
  assert.deepEqual(d.directions.map(x => x.motifIds), [['m-r1', 'm-r2'], ['m-r2']], 'an avoid motif cannot lead a direction');
});

test('a command-line run with the critic reviews each finished candidate and ranks them', {timeout: 600_000}, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'stools-critic-'));
  try {
    const pedestal = readFileSync(join(REPO, 'scripts/flatpack/fixtures/pedestal.mjs'), 'utf8');
    let n = 0;
    const scripted: Transport = {async turn({messages}): Promise<TurnResult> {
      const k = messages.filter((m: Message) => m.role === 'assistant').length;
      const steps = [{name: 'write_build', input: {content: pedestal}}, {name: 'size', input: {}}, {name: 'finalize', input: {summary: 'pedestal', relaxed: []}}];
      const s = steps[Math.min(k, 2)];
      return {content: [{type: 'tool_use', id: `t${++n}`, name: s.name, input: s.input}], stop_reason: 'tool_use', usage: {input_tokens: 1000, output_tokens: 200}, model: 'claude-opus-5-5'};
    }};
    const brief = parseBrief({...GOLDEN.artDecoLaser, vibe: 'art deco'});
    const frozen = await freezeCriteria([Criterion.parse({id: 'c1', text: 'steps in toward the seat', polarity: 'want', weight: 'must', source: {kind: 'text', quote: 'art deco'}, views: []})], brief, {images: [], regions: [], motifs: [], synthesis: null});
    await createRun({brief, criteria: frozen, candidates: 2, concurrency: 2, budget: {runUsd: 6}, dir});
    // Every critic round says c1 is met (no feedback); every comparison prefers whichever is shown first: all ties.
    const met = {verdicts: [{criterion: 'c1', verdict: 'met', evidence: [{view: 'front', note: 'two set-backs'}], evidenceRequest: '', repair: ''}], overall: 'stepped'};
    const ask: Ask = async ({schema}) => ({parsed: schema.parse((schema as unknown) === CriticAnswer ? met : SAMPLE.pairwise) as never, model: 'replay', usage: {input_tokens: 4000, output_tokens: 400}});
    const states = await runAgents(dir, scripted, () => {}, undefined, {calls: askCalls(ask)});
    assert.deepEqual(states.map(s => s.status), ['finalized', 'finalized']);
    const reviews = JSON.parse(readFileSync(join(dir, 'reviews.json'), 'utf8'));
    assert.deepEqual(Object.keys(reviews).sort(), ['cand-1', 'cand-2']);
    assert.ok(existsSync(join(dir, 'ranking.json')));
    const ranking = JSON.parse(readFileSync(join(dir, 'ranking.json'), 'utf8'));
    assert.equal(ranking.ties, 1, 'a judge that always picks the first shown gives a tie');
    assert.equal(ranking.order.length, 2);
  } finally { rmSync(dir, {recursive: true, force: true}); }
});
