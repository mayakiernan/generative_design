import {before, test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {GOLDEN, parseBrief} from '../../src/flatpack/brief.js';
import {Moodboard} from '../../src/flatpack/moodboard.js';
import {motifFromProposal} from '../../src/flatpack/motif.js';
import {initKernel} from '../../src/flatpack/region.js';
import type {Kit} from '../../src/flatpack/sdk.js';
import {traceOutline} from '../../src/flatpack/trace.js';
import {validate} from '../../src/flatpack/validate.js';
import {cosine, JobStatus, noVision, pollingVision, regionSimilarity, VisionUnavailable, type VisionService} from '../../src/flatpack/visionService.js';
import {handleStools} from './api.js';
import {REPO} from './record.js';

before(async () => { await initKernel(); });

const SAMPLE = JSON.parse(readFileSync(new URL('./fixtures/runpod-sample.json', import.meta.url), 'utf8'));

test('a segmented contour becomes a traced outline: y up, simplified, largest loop first, counter-clockwise', () => {
  // The fixture's ziggurat as SAM would outline it, in picture pixels (y down), with a redundant point on an edge.
  const zig = SAMPLE.segment.output.contours[0] as number[][];
  const {outline, dropped} = traceOutline([zig, [[10, 10], [12, 10], [12, 12]]]);
  assert.equal(dropped, 1, 'a speck is dropped');
  assert.equal(outline.length, 1);
  const pts = outline[0], ys = pts.map(p => p[1]), xs = pts.map(p => p[0]);
  assert.equal(Math.min(...xs), 0); assert.equal(Math.min(...ys), 0);
  assert.ok(pts.length < zig.length, 'the point on a straight edge is gone');
  const area = pts.reduce((s, p, i) => { const q = pts[(i + 1) % pts.length]; return s + p[0] * q[1] - q[0] * p[1]; }, 0) / 2;
  assert.ok(area > 0, 'counter-clockwise');
  // The widest tier is at the bottom once y points up.
  const bottom = pts.filter(p => p[1] < 5).map(p => p[0]), top = pts.filter(p => p[1] > Math.max(...ys) - 5).map(p => p[0]);
  assert.ok(Math.max(...bottom) - Math.min(...bottom) > Math.max(...top) - Math.min(...top));
});

test('a traced outline builds as a plate on a stool', () => {
  const {outline} = traceOutline(SAMPLE.segment.output.contours);
  const mb = Moodboard.parse({images: [{id: 'zig', name: 'ziggurat', w: 800, h: 600}], regions: [{id: 'r1', imageId: 'zig', shape: {kind: 'mask', contour: SAMPLE.segment.output.contours}, aspect: 'silhouette', polarity: 'like', trace: true}]});
  const {motif} = motifFromProposal({description: 'ziggurat', use: 'upright outline', geometry: 'stepped', appliesTo: 'support', helper: 'traced', params: [], stations: []}, mb.regions[0], outline);
  assert.equal(motif.helper, 'traced');
  const brief = parseBrief({...GOLDEN.artDecoLaser, motifs: [motif]});
  const r = validate((fp: Kit) => {
    // Size the box to the traced outline's own proportions, as a design would with motif.aspect.
    const m = fp.motif('m-r1'), {t} = fp, D = 300, H = Math.round(D * (m.aspect ?? 1));
    assert.ok(m.aspect && Math.abs(m.aspect - 460 / 520) < 0.02, String(m.aspect));
    const upright = m.place([-D / 2, 0, D / 2, H]);
    const a = fp.plate('upright-a', {plane: 'xz', at: 0, outline: upright, role: 'support'});
    const b = fp.plate('upright-b', {plane: 'yz', at: 0, outline: upright, role: 'support'});
    const seat = fp.plate('seat', {plane: 'xy', at: H - t / 2, outline: fp.shape.roundedBox(240, 240, 40), role: 'seat'});
    fp.crossLap(a, b);
    fp.tab(a, seat, {tabs: 2});
    fp.tab(b, seat, {tabs: 2});
  }, brief, {quick: true}).report;
  const geo = r.gates.filter(g => (g.stage === 'build' || g.stage === 'geometry') && !g.passed && g.level !== 'warn');
  assert.deepEqual(geo.map(g => g.detail), []);
});

test('jobs are polled through a cold start; failures and stalls are reported', async () => {
  const states: JobStatus[] = [{id: 'j1', status: 'IN_QUEUE'}, {id: 'j1', status: 'IN_PROGRESS'}, SAMPLE.segment];
  const slept: number[] = [];
  const svc = pollingVision({available: async () => true, submit: async () => 'j1', status: async () => states.shift()!, sleep: async ms => { slept.push(ms); }});
  const out = await svc.segment('data:image/jpeg;base64,AAAA', [0, 0, 10, 10]);
  assert.equal(out.contours.length, 1);
  assert.equal(slept.length, 2, 'waited twice before it finished');
  const failing = pollingVision({available: async () => true, submit: async () => 'j2', status: async () => ({id: 'j2', status: 'COMPLETED', output: {error: 'CUDA out of memory'}}), sleep: async () => {}});
  await assert.rejects(failing.segment('x', [0, 0, 1, 1]), /CUDA out of memory/);
  const stuck = pollingVision({available: async () => true, submit: async () => 'j3', status: async () => ({id: 'j3', status: 'IN_QUEUE'}), sleep: async () => { await new Promise(r => setTimeout(r, 5)); }});
  const {runJob, SegmentOutput} = await import('../../src/flatpack/visionService.js');
  await assert.rejects(runJob({submit: async () => 'j3', status: async () => ({id: 'j3', status: 'IN_QUEUE'}), job: {op: 'embed', images: ['x'], model: 'dinov2'}, parse: SegmentOutput, timeoutMs: 20, sleep: async () => { await new Promise(r => setTimeout(r, 8)); }}), /queued \(a cold start\?\)/);
  void stuck;
});

test('likeness to the moodboard ranks a near copy above an unrelated render', async () => {
  const vec: Record<string, number[]> = {region: [1, 0.2, 0], near: [0.95, 0.25, 0.05], far: [0, 0.1, 1]};
  const svc: VisionService = {available: async () => true, segment: async () => { throw new Error('unused'); }, embed: async images => ({vectors: images.map(i => vec[i]), model: 'dinov2', dim: 3})};
  const s = await regionSimilarity(svc, {r1: 'region'}, {a: ['far', 'near'], b: ['far']});
  assert.ok(s.a > 0.95 && s.b < 0.3 && s.a > s.b);
  assert.ok(Math.abs(cosine([1, 0], [1, 0]) - 1) < 1e-12);
  await assert.rejects(noVision.embed(['x']), VisionUnavailable);
});

const post = (body: object, runpod?: object) => handleStools(new Request('http://localhost:4191/api/stools', {method: 'POST', body: JSON.stringify(body), headers: {'content-type': 'application/json', origin: 'http://localhost:4191', host: 'localhost:4191'}}), {deployed: false, runpod: runpod as never});

test('the vision ops: unavailable without a key and endpoint; with them, jobs go to RunPod and back', async () => {
  assert.deepEqual(await (await post({op: 'vision-health'})).json(), {available: false});
  const off = await post({op: 'vision-submit', job: {op: 'embed', images: ['data:image/jpeg;base64,AAAA']}});
  assert.equal(off.status, 503);
  assert.equal(((await off.json()) as {unavailable: boolean}).unavailable, true, 'the page falls back to boxes');
  const calls: {url: string; auth: string | null; body: unknown}[] = [];
  const fakeFetch = (async (url: string, init: RequestInit) => {
    calls.push({url, auth: new Headers(init.headers).get('authorization'), body: init.body ? JSON.parse(String(init.body)) : null});
    return new Response(JSON.stringify(url.endsWith('/run') ? SAMPLE.submitted : SAMPLE.segment), {status: 200});
  }) as typeof fetch;
  const on = {apiKey: 'rp-key', endpoint: 'abc123', fetch: fakeFetch};
  assert.deepEqual(await (await post({op: 'vision-health'}, on)).json(), {available: true});
  const sub = await (await post({op: 'vision-submit', job: {op: 'segment', image: 'data:image/jpeg;base64,AAAA', box: [1, 2, 30, 40]}}, on)).json() as {id: string};
  assert.equal(sub.id, SAMPLE.submitted.id);
  assert.equal(calls[0].url, 'https://api.runpod.ai/v2/abc123/run');
  assert.equal(calls[0].auth, 'Bearer rp-key');
  assert.deepEqual((calls[0].body as {input: unknown}).input, {op: 'segment', image: 'data:image/jpeg;base64,AAAA', box: [1, 2, 30, 40]});
  const st = await (await post({op: 'vision-status', id: sub.id}, on)).json() as JobStatus;
  assert.equal(st.status, 'COMPLETED');
  assert.equal((await post({op: 'vision-status', id: '../../admin'}, on)).status, 400, 'job ids are checked');
  assert.equal((await post({op: 'vision-submit', job: {op: 'shell', cmd: 'ls'}}, on)).status, 400, 'only segment and embed jobs');
});

test('the worker handler compiles', () => {
  try { execFileSync('python3', ['-m', 'py_compile', `${REPO}/gpu/stools-vision/handler.py`], {stdio: 'pipe'}); } catch (e) {
    const msg = String((e as {stderr?: Buffer}).stderr ?? e);
    if (/ENOENT|not found/.test(msg)) return; // no python here: nothing to check
    throw e;
  }
});
