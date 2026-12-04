import {before, test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {GOLDEN, machineFor} from './brief.js';
import {failingWords, feetOf, fillTop, matchNotes, matchSource, planMatch, variantsFor, type MatchParams} from './match.js';
import {fitMatch} from './matchFit.js';
import {initKernel} from './region.js';
import {parseLog, recordBuild, replayBuild} from './replay.js';
import type {BuildFn} from './sdk.js';
import {aspectOf, cleanRead, type ReadProposal, type StoolRead} from './stoolRead.js';
import {validate} from './validate.js';

before(async () => { await initKernel(); });

/** The reference picture's trace, recorded once from the live model (scripts/flatpack/record-match.ts). */
const READ: StoolRead = JSON.parse(readFileSync(new URL('../../scripts/flatpack/fixtures/recorded-match.json', import.meta.url), 'utf8')).read;

/** A design file loaded the way a builder loads one: as a module of its own, from its text. */
const load = async (source: string): Promise<BuildFn> => (await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`)).build;

const proposal = (o: Partial<ReadProposal> = {}): ReadProposal => ({
  isStool: true,
  top: {outline: Array.from({length: 16}, (_, i) => ({x: 0.2 + 0.6 * Math.cos((i / 16) * 2 * Math.PI), y: 0.4 * Math.sin((i / 16) * 2 * Math.PI)})), thickness: 0.06, edge: 'square', note: 'oval'},
  legs: [
    {x: -0.1, y: 0, angle: 90, outline: [{u: -0.15, v: 0}, {u: 0.15, v: 0}, {u: 0.12, v: 1}, {u: -0.12, v: 1}], note: 'left'},
    {x: 0.5, y: 0, angle: 92, outline: [{u: -0.15, v: 0}, {u: 0.15, v: 0}, {u: 0.12, v: 1}, {u: -0.12, v: 1}], note: 'right'},
  ],
  proportions: {height: 1, heightMm: 450, use: 'stool'},
  material: {wood: '', finish: '', color: 'brown'},
  features: [], summary: 'An oval stool on two slabs.',
  ...o,
});

test('a read is put in the top’s frame: the top runs x = -0.5 to 0.5, and the legs move with it', () => {
  const r = cleanRead(proposal());
  const xs = r.top.outline.map(q => q[0]);
  assert.ok(Math.abs(Math.min(...xs) + 0.5) < 1e-9 && Math.abs(Math.max(...xs) - 0.5) < 1e-9);
  // The traced top ran x = -0.4 to 0.8 (1.2 long, centred on 0.2): the legs are shifted and scaled the same way.
  assert.ok(Math.abs(r.legs[0].x - (-0.1 - 0.2) / 1.2) < 1e-6);
  assert.ok(Math.abs(r.legs[1].x - (0.5 - 0.2) / 1.2) < 1e-6);
  assert.ok(Math.abs(aspectOf(r) - 0.8 / 1.2) < 0.02);
  assert.equal(r.material.color, '', 'a colour that is not hex is dropped');
});

test('a broken read still gives something to build: a top too small becomes an ellipse, legs without a shape are dropped', () => {
  const r = cleanRead(proposal({
    top: {outline: [{x: 0, y: 0}, {x: 0.01, y: 0}, {x: 0, y: 0.01}], thickness: 9, edge: 'rounded', note: ''},
    legs: [{x: 0, y: 0, angle: 400, outline: [{u: 0, v: 0}, {u: 0.001, v: 1}, {u: 0, v: 1}], note: 'a sliver'}, ...proposal().legs],
  }));
  assert.equal(r.top.outline.length, 20);
  assert.equal(r.top.thickness, 0.25);
  assert.equal(r.legs.length, 2);
  assert.ok(r.legs.every(l => l.angle >= 0 && l.angle < 180));
});

test('the recorded picture: two slab legs square to each other, each turned to the nearest square-on direction', () => {
  const plan = planMatch(READ, GOLDEN.artDecoLaser);
  assert.equal(plan.start.layout, 'legs');
  assert.deepEqual(plan.start.legs.map(l => l.plane), ['yz', 'xz']);
  assert.deepEqual(plan.turned, [10, 5]);
  assert.equal(plan.feetWanted, 2);
  // Height from the picture's guess; the top's length from the traced proportions.
  assert.equal(plan.start.height, 500);
  assert.ok(Math.abs(plan.start.topL - 500 / READ.proportions.height) < 0.1);
  assert.ok(Math.abs(plan.start.topW / plan.start.topL - aspectOf(READ)) < 0.01);
  // As traced first; then each leg turned to run like the other, on opposite sides of the middle.
  assert.deepEqual(plan.candidates.map(c => c.label), ['the two legs as traced', 'both legs across the top, joined by a web', 'both legs along the top, joined by a web']);
  const along = plan.candidates[2].params.legs!;
  assert.ok(along.every(l => l.plane === 'xz') && Math.sign(along[0].y) !== Math.sign(along[1].y));
  // Each change to try builds on the one before it, least visible first; the top's outline comes last.
  const v = variantsFor(plan.start, plan.candidates[0]);
  assert.equal(v[0].label, 'as traced');
  assert.equal(v[0].p.out, 0);
  assert.ok(v.slice(1).every((x, i) => x.p.out >= v[i].p.out));
  assert.equal(v.at(-1)!.label, 'the top’s ends filled out');
});

test('other leg counts go to the nearest family of square-on plates (nothing assumes four legs)', () => {
  const leg = proposal().legs[0];
  const one = planMatch(cleanRead(proposal({legs: [leg]})), GOLDEN.artDecoLaser);
  assert.equal(one.candidates[0].params.layout, 'pedestal');
  assert.equal(feetOf({...one.start, ...one.candidates[0].params} as MatchParams), 1);
  for (const n of [3, 5]) {
    const many = planMatch(cleanRead(proposal({legs: Array.from({length: n}, (_, i) => ({...leg, x: -0.3 + i * 0.15}))})), GOLDEN.artDecoLaser);
    assert.equal(many.feetWanted, n);
    assert.equal(many.candidates[0].params.layout, 'cross');
  }
});

test('filling out the top keeps its length and width and only ever moves points outward', () => {
  const top = planMatch(READ, GOLDEN.artDecoLaser).start.top, full = fillTop(top, 0.6);
  for (let i = 0; i < top.length; i++) assert.ok(Math.hypot(...full[i]) >= Math.hypot(...top[i]) - 1e-3 || Math.hypot(...top[i]) > 0.5);
  const span = (l: [number, number][], k: 0 | 1) => Math.max(...l.map(q => q[k])) - Math.min(...l.map(q => q[k]));
  assert.ok(Math.abs(span(full, 0) - span(top, 0)) < 0.06 && Math.abs(span(full, 1) - span(top, 1)) < 0.06);
});

test('the design file runs as a module of its own, with the numbers written in, and never says the word the loader refuses', async () => {
  const plan = planMatch(READ, GOLDEN.artDecoLaser), p = variantsFor(plan.start, plan.candidates[1])[0].p;
  const src = matchSource(p, 'An import stool');
  assert.doesNotMatch(src, /\bimport\b/);
  assert.equal(src, matchSource(p, 'An import stool'), 'the same numbers write the same file');
  const v = validate(await load(src), GOLDEN.artDecoLaser, {quick: true});
  assert.equal(v.report.buildError, undefined);
  const names = v.design!.parts.map(x => x.name);
  assert.ok(['top', 'leg-1', 'leg-2', 'web'].every(n => names.includes(n)), names.join(', '));
  assert.deepEqual(v.report.params.map(x => x.name), ['height', 'top-length', 'top-width']);
});

test('the reference picture fits the default sheet (24 × 24 in, 1/4 in laser, 15 lb): it passes, and the judge passes it again from its log', async () => {
  const brief = GOLDEN.artDecoLaser, plan = planMatch(READ, brief);
  const fit = await fitMatch(plan, brief, load);
  assert.ok(fit.ok, fit.log.join('\n'));
  assert.ok(fit.report.ok);
  // As traced it tips (an L of two legs under an overhanging top); the closest that passes turns one leg.
  assert.equal(fit.first?.candidate.label, 'the two legs as traced');
  assert.ok(fit.first!.failing.some(f => /tips/.test(f)), fit.first!.failing.join('; '));
  assert.ok(fit.size!.h >= 300, `a real height, not ${fit.size!.h}`);
  // The page's path: a builder records the winner's calls, and the judge replays them (it never runs the file).
  const log = recordBuild(await load(fit.source), machineFor(brief));
  assert.equal(log.error, null);
  assert.ok(validate(replayBuild(parseLog(log)), brief).report.ok);

  const notes = matchNotes(READ, plan, fit, brief);
  const has = (list: string[], re: RegExp) => assert.ok(list.some(x => re.test(x)), `${re} not in:\n${list.join('\n')}`);
  has(notes.matched, /Top outline as traced/);
  assert.ok(!notes.matched.some(x => /silhouette as traced/.test(x)), 'the legs were flared, so their silhouettes are not as traced');
  has(notes.changed, /turned 10° to run square across the top: plates are cut square-on/);
  has(notes.changed, /Leg 2 runs across the top like the other, not along it\. Square to each other as traced, it tipped/);
  has(notes.changed, /web .* deep joins the legs/);
  has(notes.changed, /Smaller: \d+ mm tall, not about 500 mm .*24 in × 24 in sheet/);
  has(notes.changed, /flared toward the floor/);
  has(notes.sheet, /Square 1\/4 in edge, not rounded/);
  has(notes.sheet, /Walnut, oiled satin → plywood/);
  has(notes.sheet, /Tabs from the legs show through the top/);
});

test('a second live read of the same picture (both legs traced running along the top) also passes, and says both legs turned', async () => {
  const read: StoolRead = JSON.parse(readFileSync(new URL('../../scripts/flatpack/fixtures/recorded-match-2.json', import.meta.url), 'utf8')).read;
  const brief = GOLDEN.artDecoLaser, plan = planMatch(read, brief);
  assert.deepEqual(plan.start.legs.map(l => l.plane), ['xz', 'xz']);
  assert.deepEqual(plan.candidates.map(c => c.label), ['the two legs as traced', 'both legs across the top, joined by a web']);
  const fit = await fitMatch(plan, brief, load);
  assert.ok(fit.ok, fit.log.join('\n'));
  const notes = matchNotes(read, plan, fit, brief);
  assert.ok(notes.changed.some(x => /^Both legs run across the top, not along it\. As traced, it tipped/.test(x)), notes.changed.join('\n'));
  assert.ok(!notes.matched.some(x => /parallel, as in the picture/.test(x)), 'the legs are 40° apart in the picture');
  assert.ok(notes.sheet.some(x => /^Walnut, oiled satin → plywood: use walnut-faced plywood/.test(x)), 'the wood is named without its aside');
});

test('on the CNC router (1/2 in) the same picture also passes', async () => {
  const brief = GOLDEN.artDecoCnc, fit = await fitMatch(planMatch(READ, brief), brief, load);
  assert.ok(fit.ok, fit.log.join('\n'));
});

test('failure words name the cause a person can act on', () => {
  assert.equal(failingWords(['seat-edge: tips']), 'it tipped under a load near the edge of the top');
  assert.match(failingWords(['seat-edge: tips', 'unstable']), /levered off a leg/);
  assert.equal(failingWords(['plate web: stress', 'fits the sheet']), 'a joint or plate was overloaded, and the parts did not fit the sheet');
  assert.equal(failingWords([]), '');
});
