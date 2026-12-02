import {before, test} from 'node:test';
import assert from 'node:assert/strict';
import {ARCHETYPES} from './archetypes.js';
import {GOLDEN, machineFor} from './brief.js';
import {Criterion} from './criteria.js';
import {collapse, comparePair, criticScore, duplicates, feedbackText, normalizeDirections, normalizeVerdicts, rank, requestedViews, type CriticView, type Verdict} from './critic.js';
import type {TurnResult} from './loop.js';
import {initKernel} from './region.js';
import {critique, type CriticCalls} from './review.js';
import {makeManifest} from './run.js';
import {Scheduler} from './scheduler.js';
import {buildDesign} from './sdk.js';
import {designStats, signature, silhouetteIoU} from './signature.js';
import type {StoolHost} from './tools.js';
import {designView} from './view.js';

before(async () => { await initKernel(); });

const C = (id: string, weight: 'must' | 'should', polarity: 'want' | 'avoid' = 'want', region?: string) => Criterion.parse({id, text: `criterion ${id}`, polarity, weight, source: region ? {kind: 'region', imageId: 'img', regionId: region} : {kind: 'text', quote: 'art deco'}, views: []});
const CRIT = [C('c1', 'must'), C('c2', 'must', 'want', 'r1'), C('c3', 'should'), C('c4', 'must', 'avoid', 'r3')];
const SHOWN: CriticView[] = ['iso-clay', 'front', 'side'];
const v = (criterion: string, verdict: Verdict['verdict'], view = 'front', req = '', repair = '') => ({criterion, verdict, evidence: verdict === 'unobservable' ? [] : [{view, note: 'seen'}], evidenceRequest: req, repair});

test('the critic is held to the list: one verdict each, evidence only from views it saw', () => {
  const {verdicts, notes} = normalizeVerdicts({verdicts: [
    v('c1', 'met'), v('c1', 'violated'), v('c9', 'met'),
    v('c2', 'violated', 'front', '', 'step the uprights in'),
    v('c3', 'met', 'low'),
    v('c4', 'unobservable', 'front', 'low'),
  ], overall: 'ok'}, CRIT, SHOWN);
  assert.deepEqual(verdicts.map(x => [x.criterion, x.verdict]), [['c1', 'met'], ['c2', 'violated'], ['c3', 'unobservable'], ['c4', 'unobservable']]);
  assert.equal(verdicts[1].repair, 'step the uprights in');
  assert.equal(verdicts[3].evidenceRequest, 'low');
  assert.ok(notes.some(n => n.includes('c9')) && notes.some(n => n.includes('second verdict')) && notes.some(n => n.includes('c3')));
  assert.deepEqual(requestedViews(verdicts, SHOWN), ['low']);
  const none = normalizeVerdicts({verdicts: [], overall: ''}, CRIT, SHOWN).verdicts;
  assert.ok(none.every(x => x.verdict === 'unobservable'), 'a missing verdict is unobservable, never met');
});

test('scores and feedback: musts count double; only violated musts send the designer back', () => {
  const vs = normalizeVerdicts({verdicts: [v('c1', 'met'), v('c2', 'violated', 'front', '', 'add rays'), v('c3', 'violated'), v('c4', 'met')], overall: ''}, CRIT, SHOWN).verdicts;
  assert.equal(criticScore(vs, CRIT), (2 - 2 - 1 + 2) / 7);
  const fb = feedbackText({verdicts: vs, overall: '', rounds: 1, notes: []}, CRIT)!;
  assert.match(fb, /criterion c2/);
  assert.match(fb, /add rays/);
  assert.ok(!fb.includes('criterion c3'), 'a violated should is not sent back');
  assert.equal(feedbackText({verdicts: vs.map(x => ({...x, verdict: 'met' as const})), overall: '', rounds: 1, notes: []}, CRIT), null);
});

function viewHost(): StoolHost & {rendered: string[]} {
  const rendered: string[] = [];
  return {
    rendered, read: () => '', write: () => {}, validate: async () => ({ok: true, text: 'VALID', sha: '', score: 1}),
    render: async o => { rendered.push(`${o.view}/${o.shade}${o.explode ? '/x' : ''}`); return {ok: true, image: 'AAAA', mediaType: 'image/jpeg', text: ''}; },
    size: async () => ({text: ''}), suggest: async () => ({text: ''}), finalize: async () => ({ok: true}),
  };
}

test('the critic gets one more round only for the views it asked for, and its region pictures', async () => {
  const calls: {views: string[]; crops: string[]; previous: boolean}[] = [];
  const fake: CriticCalls = {
    critic: async (criteria, views, crops, previous) => {
      calls.push({views: views.map(x => x.name), crops: crops.map(c => c.criterion), previous: !!previous});
      const shown = views.map(x => x.name);
      return {...normalizeVerdicts({verdicts: criteria.map(c => (shown.includes('low') ? v(c.id, 'met', 'low') : v(c.id, 'unobservable', 'front', 'low'))), overall: 'x'}, criteria, shown), overall: 'x', cost: 0.1};
    },
    pairwise: async () => ({winner: 'tie', reasons: [], cost: 0}),
  };
  const host = viewHost();
  const r = await critique(fake, CRIT, host, {r1: 'data:image/jpeg;base64,AAAA'});
  assert.equal(calls.length, 2);
  assert.equal(r.report.rounds, 2);
  assert.ok(calls[1].views.includes('low') && !calls[0].views.includes('low'));
  assert.deepEqual(calls[0].crops, ['c2'], 'only criteria citing a region with a picture get one');
  assert.ok(calls[1].previous);
  assert.ok(r.report.verdicts.every(x => x.verdict === 'met'));
  assert.ok(host.rendered.includes('iso/plywood/x'), 'the exploded view');
  assert.ok(Math.abs(r.cost - 0.2) < 1e-9);
});

test('pairwise in both orders: a judge that follows the order gives a tie; the ranking survives it', async () => {
  const quality: Record<string, number> = {a: 3, b: 1, c: 2, d: 5};
  const fair = async (x: string, y: string) => (quality[x] > quality[y] ? 'A' : quality[x] < quality[y] ? 'B' : 'tie') as 'A' | 'B' | 'tie';
  const firstAlways = async () => 'A' as const;
  assert.equal(await comparePair('a', 'b', fair), 'a');
  assert.equal(await comparePair('a', 'b', firstAlways), 'tie');
  const r = await rank(['a', 'b', 'c', 'd'], fair, {ensemble: 1});
  assert.deepEqual(r.order, ['d', 'a', 'c', 'b']);
  assert.equal(r.comparisons, 12, 'six pairs, both orders');
  const biased = await rank(['a', 'b', 'c'], firstAlways, {ensemble: 3, tiebreak: {a: 0.1, b: 0.9, c: 0.5}});
  assert.deepEqual(biased.order, ['b', 'c', 'a'], 'all ties: the critic scores decide');
  assert.equal(biased.ties, 3);
});

test('more than six finalists: Elo from sampled pairs, cost about linear, best near the top', async () => {
  const ids = Array.from({length: 10}, (_, i) => `k${i}`), q = (id: string) => Number(id.slice(1));
  const judge = async (x: string, y: string) => (q(x) > q(y) ? 'A' : 'B') as 'A' | 'B';
  const r = await rank(ids, judge, {ensemble: 1, seed: 7});
  assert.equal(r.method, 'elo');
  assert.equal(r.comparisons, 3 * ids.length * 2);
  assert.ok(r.order.slice(0, 3).includes('k9'), r.order.join(' '));
  assert.ok(r.order.slice(-3).includes('k0'), r.order.join(' '));
});

test('guards: stripping a design back is flagged, near copies are found', () => {
  assert.equal(collapse([{parts: 8, ornamentArea: 40000}, {parts: 8, ornamentArea: 38000}]), null);
  assert.match(collapse([{parts: 10, ornamentArea: 40000}, {parts: 5, ornamentArea: 40000}])!, /parts fell from 10 to 5/);
  assert.match(collapse([{parts: 6, ornamentArea: 40000}, {parts: 6, ornamentArea: 9000}])!, /ornament fell/);
  const m = machineFor(GOLDEN.artDecoLaser), sig = (k: string, o = {}) => signature(designView(buildDesign(ARCHETYPES[k].build, m, o)).parts);
  const ped = sig('pedestalBase'), pedBig = sig('pedestalBase', {base: 320, seat: 310, height: 320}), egg = sig('eggCrateStool'), tri = sig('tripodT');
  assert.ok(silhouetteIoU(ped, ped) === 1);
  assert.ok(silhouetteIoU(ped, pedBig) >= 0.85, `a scaled copy: ${silhouetteIoU(ped, pedBig)}`);
  assert.ok(silhouetteIoU(ped, tri) < 0.85, `different stools: ${silhouetteIoU(ped, tri)}`);
  const d = duplicates({p: ped, q: pedBig, t: tri, e: egg}, silhouetteIoU);
  assert.ok(d.some(([a, b]) => a === 'p' && b === 'q'));
  assert.ok(!d.some(([a, b]) => [a, b].includes('t')));
  const stats = designStats(buildDesign(ARCHETYPES.pedestalBase.build, m));
  assert.equal(stats.parts, 4);
  assert.ok(stats.ornamentArea > 500 && stats.ornamentArea < 2000, `the seat sunburst counts as ornament: ${stats.ornamentArea}`);
});

test('directions cite only liked motifs', () => {
  const {directions, notes} = normalizeDirections({directions: [
    {concept: 'tall ziggurat on a cross base', motifIds: ['m-r1', 'm-r3'], why: 'height'},
    {concept: 'low fan on runners', motifIds: ['m-r2'], why: 'width'},
    {concept: '', motifIds: [], why: ''},
    {concept: 'a third', motifIds: [], why: 'x'},
  ]}, ['m-r1', 'm-r2'], 2);
  assert.deepEqual(directions.map(d => d.motifIds), [['m-r1'], ['m-r2']]);
  assert.ok(notes.length >= 2);
});

test('critic feedback sends a finished candidate back, at most twice, and is paid from its budget', async () => {
  let k = 0;
  const use = (name: string, input: object) => ({type: 'tool_use', id: `u${++k}`, name, input});
  let src = '', checked = '';
  const host: StoolHost = {...viewHost(), read: () => src, write: s => { src = s; }, validate: async () => { checked = src; return {ok: true, text: 'VALID', sha: src, score: 1}; }, finalize: async () => (checked === src && src ? {ok: true} : {ok: false, error: 'validate first'})};
  const transport = {async turn({messages}: {messages: {role: string}[]}): Promise<TurnResult> {
    const n = messages.filter(m => m.role === 'assistant').length;
    const content = n % 3 === 0 ? [use('write_build', {content: `v${n}`})] : n % 3 === 1 ? [use('validate', {})] : [use('finalize', {summary: 's', relaxed: []})];
    return {content, stop_reason: 'tool_use', usage: {input_tokens: 1000, output_tokens: 100}, model: 'claude-opus-5-5'};
  }};
  let reviews = 0;
  const s = new Scheduler({
    manifest: await makeManifest({id: 'r', brief: GOLDEN.artDecoLaser, candidates: 1, budget: {runUsd: 10}}), transport, makeHost: () => ({host}),
    review: async () => { reviews++; return {report: {verdicts: [], overall: '', rounds: 1, notes: []}, feedback: 'make it more stepped', cost: 0.25}; },
  });
  const [st] = await s.run();
  assert.equal(st.status, 'finalized');
  assert.equal(reviews, 2, 'two rounds of feedback, then it ends');
  assert.equal(st.turn, 9, 'it went back to work twice');
  assert.ok(s.ledger.spent() > 0.5, 'critic rounds are paid for');
});

test('after a last finish the critic did not see, the ranking compares the final design, not the reviewed one', async () => {
  const {makeReview, PAIR_VIEWS} = await import('./review.js');
  let src = 'v2';
  const h: StoolHost = {...viewHost(), read: () => src, render: async () => ({ok: true, image: src, mediaType: 'image/jpeg', text: ''})};
  const fake: CriticCalls = {critic: async (criteria, views) => ({...normalizeVerdicts({verdicts: criteria.map(c => v(c.id, 'met', views[0].name)), overall: 'x'}, criteria, views.map(x => x.name)), overall: 'x', cost: 0.1}), pairwise: async () => ({winner: 'tie', reasons: [], cost: 0})};
  const kept: Record<string, import('./review.js').Reviewed> = {};
  const rv = makeReview(fake, CRIT, {}, (id, r) => { kept[id] = r; }, id => kept[id]);
  const cfg = {id: 'cand-1', direction: null, model: 'claude-opus-5-5' as const, effort: 'medium' as const};
  await rv.review(cfg, h, 2);
  assert.ok(kept['cand-1'].views.every(x => x.image.endsWith('v2')));
  src = 'v3';
  await rv.refresh(cfg, h);
  const pair = kept['cand-1'].views.filter(x => PAIR_VIEWS.includes(x.name));
  assert.equal(pair.length, PAIR_VIEWS.length);
  assert.ok(pair.every(x => x.image.endsWith('v3')), 'the views the ranking compares are the final design');
  assert.equal(kept['cand-1'].stale, true, 'and its critic score is marked as from an earlier version');
  assert.ok(rv.bound > 0);
});
