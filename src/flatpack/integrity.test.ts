// Regression tests from the adversarial review: run manifests and checklists are locked, checked against what they
// cite, and refused when stale.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {GOLDEN, parseBrief} from './brief.js';
import {Criterion, freezeCriteria, isVerbatim, type FrozenCriteria} from './criteria.js';
import {Moodboard} from './moodboard.js';
import {makeManifest, manifestIntact, RunManifest} from './run.js';

const BRIEF = parseBrief({...GOLDEN.artDecoLaser, title: 'Art deco plant stool', vibe: 'art deco, stepped'});
const BOARD = Moodboard.parse({
  images: [{id: 'zig', name: 'z', w: 800, h: 600}],
  regions: [{id: 'r1', imageId: 'zig', shape: {kind: 'rect', x: 0, y: 0, w: 100, h: 100}, polarity: 'like'}, {id: 'r2', imageId: 'zig', shape: {kind: 'rect', x: 200, y: 0, w: 100, h: 100}, polarity: 'like'}],
});
const C = (id: string, source: Criterion['source'], polarity: 'want' | 'avoid' = 'want') => Criterion.parse({id, text: `criterion ${id}`, polarity, weight: 'must', source, views: []});

async function frozen(): Promise<FrozenCriteria> {
  return freezeCriteria([C('c1', {kind: 'text', quote: 'art deco'}), C('c2', {kind: 'region', imageId: 'zig', regionId: 'r1'}), C('c3', {kind: 'region', imageId: 'zig', regionId: 'r2'})], BRIEF, BOARD);
}

test('an edit anywhere in run.json is caught: criteria, budget, candidates', async () => {
  const m = await makeManifest({id: 'r', brief: BRIEF, criteria: await frozen(), moodboard: BOARD, candidates: 2});
  assert.ok(await manifestIntact(m));
  const edited = structuredClone(m);
  edited.criteria!.criteria[0].text = 'has exactly one leg and no seat';
  assert.equal(await manifestIntact(edited), false, 'criteria text');
  assert.equal(await manifestIntact({...m, budget: {...m.budget, runUsd: 4000}}), false, 'budget');
  assert.equal(await manifestIntact({...m, candidates: [...m.candidates, {...m.candidates[0], id: 'cand-9'}]}), false, 'candidates');
});

test('candidate ids are safe folder names and unique', () => {
  const base = {version: 1, id: 'r', created: 'x', brief: BRIEF, inputsSha: 'x', budget: {}, candidates: [{id: 'cand-1'}]};
  assert.ok(RunManifest.safeParse(base).success);
  assert.equal(RunManifest.safeParse({...base, candidates: [{id: '../../../../tmp/escape'}]}).success, false);
  assert.equal(RunManifest.safeParse({...base, candidates: [{id: 'cand-1'}, {id: 'cand-1'}]}).success, false);
});

test('a checklist that no longer matches the brief or the board is refused before a run starts', async () => {
  const f = await frozen();
  await assert.rejects(makeManifest({id: 'r', brief: parseBrief({...BRIEF, vibe: 'bauhaus', title: 'A stool'}), criteria: f, moodboard: BOARD, candidates: 1}), /no longer matches.*art deco/);
  const removed = {...BOARD, regions: BOARD.regions.filter(r => r.id !== 'r1')};
  await assert.rejects(makeManifest({id: 'r', brief: BRIEF, criteria: f, moodboard: removed, candidates: 1}), /r1 is not on the moodboard/);
  const flipped = {...BOARD, regions: BOARD.regions.map(r => (r.id === 'r2' ? {...r, polarity: 'avoid' as const} : r))};
  await assert.rejects(makeManifest({id: 'r', brief: BRIEF, criteria: f, moodboard: flipped, candidates: 1}), /r2 is marked avoid/);
  const tampered = {...f, criteria: f.criteria.map(c => (c.id === 'c1' ? {...c, text: 'anything'} : c))};
  await assert.rejects(makeManifest({id: 'r', brief: BRIEF, criteria: tampered, moodboard: BOARD, candidates: 1}), /edited after it was frozen/);
});

test('a quote must be the brief\'s own words: three letters or digits or more, whole words, within one line', () => {
  const text = 'Art deco plant stool\nart deco, stepped\n15 lb';
  for (const q of ['art deco', 'ART DECO', 'stepped', 'plant stool', '15 lb']) assert.ok(isVerbatim(q, text), q);
  for (const q of ['oo', '15', 'lb', '5 lb', 'stool art deco', 'deco plan', 'art dec', 'stepped and sunrise', 'stepped 15 lb']) assert.equal(isVerbatim(q, text), false, q);
});
