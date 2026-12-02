import {before, test} from 'node:test';
import assert from 'node:assert/strict';
import {ARCHETYPES} from './archetypes.js';
import {GOLDEN} from './brief.js';
import {STAGES} from './gates.js';
import {initKernel} from './region.js';
import {render, VIEWS} from './render.js';
import type {Kit} from './sdk.js';
import {suggest} from './sensitivity.js';
import {size} from './sizing.js';
import {reportText, validate} from './validate.js';
import {designView} from './view.js';

before(async () => { await initKernel(); });

test('the report lists stages in order, the first failing one in full', () => {
  const {report} = validate(ARCHETYPES.eggCrateStool.build, GOLDEN.artDecoLaser);
  assert.equal(report.ok, false);
  assert.equal(report.firstFailing, 'stability');
  const text = reportText(report), lines = text.split('\n');
  const order = ['build:', 'geometry:', 'sheet:', 'cutting:', 'assembly:', 'stability:', 'strength:'].map(l => lines.findIndex(x => x.startsWith(l)));
  assert.ok(order.every((v, i) => v >= 0 && (i === 0 || v > order[i - 1])), text);
  assert.ok(lines.some(l => l.startsWith('  ✗ seat-edge: tips')), 'the failing stage in full');
  assert.deepEqual(STAGES.slice(0, 2), ['build', 'geometry']);
});

test('a build error names the line it came from; geometry errors stop the later stages', () => {
  const bad = validate((fp: Kit) => { (fp as unknown as {nope: () => void}).nope(); }, GOLDEN.artDecoLaser).report;
  assert.equal(bad.firstFailing, 'build');
  assert.ok(bad.buildError && bad.buildError.length > 0);
  const overlap = validate((fp: Kit) => {
    fp.plate('a', {plane: 'xz', at: 0, outline: fp.shape.rect(-100, 0, 100, 200)});
    fp.plate('b', {plane: 'yz', at: 0, outline: fp.shape.rect(-100, 0, 100, 200)});
  }, GOLDEN.artDecoLaser).report;
  assert.equal(overlap.firstFailing, 'geometry');
  assert.ok(!overlap.gates.some(g => g.stage === 'strength'), 'strength not run on overlapping plates');
});

test('the design file’s own tests add gates', () => {
  const r = validate((fp: Kit) => { ARCHETYPES.pedestalBase.build(fp); fp.test('wants more rays', false, 'only 16'); }, GOLDEN.artDecoLaser, {overrides: {base: 240}}).report;
  assert.equal(r.firstFailing, 'tests');
  assert.ok(r.gates.some(g => g.stage === 'tests' && g.name === 'wants more rays' && !g.passed));
});

test('sizing takes material out until just before something fails, and the result passes in full', () => {
  const s = size(ARCHETYPES.pedestalBase.build, GOLDEN.artDecoLaser);
  assert.equal(s.ok, true, s.log.join('; '));
  assert.ok(s.after.area < s.before.area, `${s.before.area} → ${s.after.area}`);
  assert.ok(s.overrides.base >= 220 && s.overrides.base < 300);
  assert.ok(s.after.score >= 1);
});

test('an under-designed stool gets a suggestion that verifies', () => {
  const o = {base: 220};
  const base = validate(ARCHETYPES.pedestalBase.build, GOLDEN.artDecoLaser, {overrides: o}).report;
  assert.equal(base.ok, false);
  const s = suggest(ARCHETYPES.pedestalBase.build, GOLDEN.artDecoLaser, base, o);
  const fix = s.find(x => x.passes);
  assert.ok(fix, s.map(x => x.text).join('; '));
  assert.ok(fix!.changes.some(c => c.name === 'base' && c.to > 220));
  assert.ok(fix!.verified >= 1 && fix!.verified > base.score);
  const again = validate(ARCHETYPES.pedestalBase.build, GOLDEN.artDecoLaser, {overrides: Object.fromEntries(fix!.changes.map(c => [c.name, c.to]))}).report;
  assert.equal(again.ok, true, 'the suggestion, applied, passes');
});

test('renders: every shade draws the stool, and an exploded view spreads it', () => {
  const {design} = validate(ARCHETYPES.trestleTusk.build, GOLDEN.artDecoLaser, {quick: true});
  const parts = designView(design!).parts;
  const bg = (img: ReturnType<typeof render>) => { let n = 0; for (let i = 0; i < img.rgb.length; i += 3) if (img.rgb[i] > 225 && img.rgb[i + 1] > 222) n++; return n / (img.rgb.length / 3); };
  for (const shade of ['clay', 'plywood', 'parts', 'normals'] as const) {
    const img = render(parts, VIEWS[0].camera, {size: 128, shade});
    assert.equal(img.rgb.length, 128 * 128 * 3);
    assert.ok(bg(img) < 0.95, `${shade}: something is drawn`);
  }
  const tight = render(parts, VIEWS[0].camera, {size: 128, shade: 'clay'}), wide = render(parts, VIEWS[0].camera, {size: 128, shade: 'clay', explode: 120});
  assert.notDeepEqual(tight.rgb, wide.rgb);
});
