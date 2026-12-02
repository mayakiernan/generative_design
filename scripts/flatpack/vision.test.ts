import {before, test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {GOLDEN, parseBrief} from '../../src/flatpack/brief.js';
import {CriteriaProposal, FrozenCriteria, frozenIntact} from '../../src/flatpack/criteria.js';
import {readBundleIntoRun} from './moodboard-run.js';
import {createRecord} from './record.js';
import {MAX_EDGE, MAX_REQUEST_BYTES, Moodboard} from '../../src/flatpack/moodboard.js';
import {MotifProposal, Synthesis, type Motif} from '../../src/flatpack/motif-schema.js';
import {initKernel} from '../../src/flatpack/region.js';
import {encodePNG} from '../slotwright/png.js';
import {handleStools} from './api.js';
import {composeRegionNode, regionThumbNode} from './compose.js';
import {FIXTURE_BRIEF, fixtureMoodboard} from './moodboard-fixture.js';
import type {Ask} from './vision.js';

before(async () => { await initKernel(); });

const SAMPLE = JSON.parse(readFileSync(new URL('./fixtures/vision-sample.json', import.meta.url), 'utf8'));
const USAGE = {input_tokens: 3000, output_tokens: 900};

/** An Ask that replays the next queued answer, after checking it fits the schema the server asked for. */
function replay(queue: unknown[]): Ask {
  return async ({schema}) => {
    const next = queue.shift();
    return {parsed: schema.parse(next) as never, model: 'replay', usage: USAGE};
  };
}

const call = (body: object, ask: Ask, headers: Record<string, string> = {}) => handleStools(new Request('http://localhost:4191/api/stools', {
  method: 'POST', body: JSON.stringify(body),
  headers: {'content-type': 'application/json', origin: 'http://localhost:4191', host: 'localhost:4191', ...headers},
}), {deployed: false, ask});

test('the sample answers fit the schemas the server asks Claude for', () => {
  for (const m of Object.values(SAMPLE.motifs)) MotifProposal.parse(m);
  Synthesis.parse(SAMPLE.synthesis);
  CriteriaProposal.parse(SAMPLE.criteria);
});

test('/api/stools reads regions into motifs, sums them up and freezes criteria from replayed answers', async () => {
  const {moodboard: mb, buffers} = fixtureMoodboard();
  const motifs: Motif[] = [];
  for (const r of mb.regions) {
    const im = mb.images.find(i => i.id === r.imageId)!, pics = await composeRegionNode(buffers[r.imageId], im, r);
    const res = await call({op: 'motif', brief: FIXTURE_BRIEF, region: r, imageName: im.name, ...pics}, replay([SAMPLE.motifs[r.id]]));
    assert.equal(res.status, 200, await res.clone().text());
    const out = await res.json() as {motif: Motif; notes: string[]; cost: number};
    assert.equal(out.motif.regionId, r.id);
    assert.equal(out.motif.polarity, r.polarity);
    assert.ok(out.cost > 0);
    motifs.push(out.motif);
  }
  assert.ok(!('steepness' in motifs[0].params), 'an unknown parameter from Claude is dropped');
  const syn = await (await call({op: 'synthesis', brief: FIXTURE_BRIEF, moodboard: mb, motifs}, replay([SAMPLE.synthesis]))).json() as {synthesis: Synthesis};
  assert.equal(syn.synthesis.conflicts.length, 1, 'a conflict citing a region not on the board is dropped');
  const thumbs: Record<string, string> = {};
  for (const r of mb.regions) thumbs[r.id] = await regionThumbNode(buffers[r.imageId], mb.images.find(i => i.id === r.imageId)!, r);
  const res = await call({op: 'criteria', brief: FIXTURE_BRIEF, moodboard: mb, motifs, thumbs}, replay([SAMPLE.criteria]));
  assert.equal(res.status, 200, await res.clone().text());
  const c = await res.json() as {frozen: {version: 1; criteria: {text: string; polarity: string; source: {kind: string; regionId?: string}}[]; sha: string}; rejected: {text: string; reason: string}[]};
  assert.deepEqual(c.rejected.map(r => r.text).sort(), ['Has a Bauhaus feel', 'Looks like a sunrise'], 'a quote not in the brief and an unknown region are dropped');
  assert.equal(c.frozen.criteria.find(x => x.source.kind === 'region' && x.source.regionId === 'r3')!.polarity, 'avoid', 'the avoid region gives an avoid criterion');
  assert.ok(await frozenIntact(c.frozen as never));
});

test('/api/stools refuses what it should: other origins, unknown ops, pictures for unknown regions, oversize bodies', async () => {
  const ask = replay([]);
  assert.equal((await call({op: 'motif'}, ask, {origin: 'http://evil.example'})).status, 403);
  assert.equal((await call({op: 'system-prompt', system: 'anything'}, ask)).status, 400);
  assert.equal((await call({op: 'motif', brief: FIXTURE_BRIEF}, ask)).status, 400, 'missing fields');
  const {moodboard: mb} = fixtureMoodboard();
  const res = await call({op: 'criteria', brief: FIXTURE_BRIEF, moodboard: mb, motifs: [], thumbs: {r9: 'data:image/png;base64,AAAA'}}, ask);
  assert.equal(res.status, 400);
  assert.equal((await call({op: 'motif', pad: 'x'.repeat(MAX_REQUEST_BYTES)}, ask)).status, 413);
  const get = await handleStools(new Request('http://localhost:4191/api/stools'), {deployed: false, ask});
  assert.equal(get.status, 405);
  const post = (auth?: string) => new Request('http://localhost:4191/api/stools', {method: 'POST', body: '{"op":"motif"}', headers: {'content-type': 'application/json', origin: 'http://localhost:4191', host: 'localhost:4191', ...(auth ? {authorization: auth} : {})}});
  assert.equal((await handleStools(post(), {deployed: true})).status, 401, 'deployed with no password set: closed');
  assert.equal((await handleStools(post(), {deployed: true, password: 'pw'})).status, 401, 'deployed: the password is required');
  assert.equal((await handleStools(post(`Basic ${btoa('x:pw')}`), {deployed: true, password: 'pw'})).status, 500, 'right password, no key: says so');
});

test('requests stay under the function limit with 8 worst-case pictures (noise at the stored size)', async () => {
  const w = MAX_EDGE, h = Math.round(MAX_EDGE * 0.75), noise = () => {
    const rgb = new Uint8Array(w * h * 3);
    let s = 12345;
    for (let i = 0; i < rgb.length; i++) { s = (s * 1103515245 + 12345) >>> 0; rgb[i] = s >>> 24; }
    return encodePNG({width: w, height: h, rgb});
  };
  const buf = noise(), images = Array.from({length: 8}, (_, i) => ({id: `i${i}`, name: `noise ${i}`, w, h}));
  const regions = images.map((im, i) => ({id: `r${i}`, imageId: im.id, shape: {kind: 'rect' as const, x: 10, y: 10, w: w - 20, h: h - 20}, note: 'all of it', aspect: 'pattern' as const, polarity: 'like' as const, trace: false}));
  const mb = Moodboard.parse({images, regions});
  const pics = await composeRegionNode(buf, images[0], regions[0]);
  const motifBody = JSON.stringify({op: 'motif', brief: FIXTURE_BRIEF, region: regions[0], imageName: 'noise', ...pics, tracedOutline: null});
  assert.ok(motifBody.length < MAX_REQUEST_BYTES, `a region read is ${(motifBody.length / 1e6).toFixed(2)} MB`);
  const thumb = await regionThumbNode(buf, images[0], regions[0]), thumbs = Object.fromEntries(regions.map(r => [r.id, thumb]));
  const criteriaBody = JSON.stringify({op: 'criteria', brief: FIXTURE_BRIEF, moodboard: mb, motifs: [], thumbs});
  assert.ok(criteriaBody.length < MAX_REQUEST_BYTES, `the criteria call with 8 thumbnails is ${(criteriaBody.length / 1e6).toFixed(2)} MB`);
});

test('the CLI reads a saved bundle into a run: motifs on the brief, edited motifs kept, criteria frozen', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'stools-mb-'));
  try {
    const {moodboard: mb, buffers} = fixtureMoodboard();
    const edited: Motif = {id: 'm-r2', regionId: 'r2', imageId: 'fan', polarity: 'like', description: 'my fan', use: 'on the uprights', geometry: 'radial', appliesTo: 'support', helper: 'sunburst', params: {rays: 5}, stations: [], tracedOutline: null, userEdited: true};
    const bundle = {version: 1, moodboard: {...mb, motifs: [edited]}, images: Object.fromEntries(Object.entries(buffers).map(([k, b]) => [k, `data:image/png;base64,${b.toString('base64')}`]))};
    const rec = createRecord({brief: {...GOLDEN.artDecoLaser, title: FIXTURE_BRIEF.title, vibe: FIXTURE_BRIEF.vibe}, source: 'export function build(fp) {}\n', dir});
    const ask = replay([SAMPLE.motifs.r1, SAMPLE.motifs.r3, SAMPLE.synthesis, SAMPLE.criteria]);
    const out = await readBundleIntoRun(rec, JSON.stringify(bundle), ask);
    assert.deepEqual(out.motifs.map(m => m.regionId), ['r1', 'r2', 'r3']);
    assert.equal(out.motifs[1].description, 'my fan', 'the edited motif is kept, not re-read');
    const brief = parseBrief(JSON.parse(readFileSync(join(dir, 'brief.json'), 'utf8')));
    assert.equal(brief.motifs.length, 3);
    assert.ok(await frozenIntact(FrozenCriteria.parse(JSON.parse(readFileSync(join(dir, 'criteria.json'), 'utf8')))));
  } finally { rmSync(dir, {recursive: true, force: true}); }
});

test('Claude\'s recorded answers (record-vision.ts) parse into motifs and freeze into criteria citing every region', async () => {
  const rec = JSON.parse(readFileSync(new URL('./fixtures/recorded-vision.json', import.meta.url), 'utf8')) as {calls: {parsed: unknown}[]};
  const answers = rec.calls.map(c => c.parsed);
  const {moodboard: mb, buffers} = fixtureMoodboard();
  assert.equal(answers.length, mb.regions.length + 2, 'one answer per region, then the synthesis and the criteria');
  const motifs: Motif[] = [];
  for (const [i, r] of mb.regions.entries()) {
    const im = mb.images.find(x => x.id === r.imageId)!, pics = await composeRegionNode(buffers[r.imageId], im, r);
    const res = await call({op: 'motif', brief: FIXTURE_BRIEF, region: r, imageName: im.name, ...pics}, replay([answers[i]]));
    assert.equal(res.status, 200, await res.clone().text());
    motifs.push((await res.json() as {motif: Motif}).motif);
  }
  assert.deepEqual(motifs.map(m => m.regionId), mb.regions.map(r => r.id));
  const syn = await call({op: 'synthesis', brief: FIXTURE_BRIEF, moodboard: mb, motifs}, replay([answers[mb.regions.length]]));
  assert.equal(syn.status, 200, await syn.clone().text());
  const thumbs: Record<string, string> = {};
  for (const r of mb.regions) thumbs[r.id] = await regionThumbNode(buffers[r.imageId], mb.images.find(i => i.id === r.imageId)!, r);
  const res = await call({op: 'criteria', brief: FIXTURE_BRIEF, moodboard: mb, motifs, thumbs}, replay([answers[mb.regions.length + 1]]));
  assert.equal(res.status, 200, await res.clone().text());
  const c = await res.json() as {frozen: {criteria: {polarity: string; source: {kind: string; regionId?: string; quote?: string}}[]}; rejected: {text: string; reason: string}[]};
  assert.deepEqual(c.rejected, [], 'nothing Claude proposed was dropped (a load quote like "15 lb" counts)');
  for (const r of mb.regions) {
    const cites = c.frozen.criteria.filter(x => x.source.kind === 'region' && x.source.regionId === r.id);
    assert.ok(cites.length, `region ${r.id} is cited`);
    if (r.polarity === 'avoid') assert.ok(cites.every(x => x.polarity === 'avoid'), 'an avoid region only gives avoid criteria');
  }
  assert.ok(await frozenIntact(c.frozen as never));
});
