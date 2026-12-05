import {before, test} from 'node:test';
import assert from 'node:assert/strict';
import {GOLDEN, IN, LBF, machineFor, parseBrief, type Brief} from './brief.js';
import {canonicalJSON} from './criteria.js';
import {loadCases} from './loads.js';
import {initKernel} from './region.js';
import {recordBuild, replayBuild} from './replay.js';
import {MACHINES, PLY, WOODS, bearingStrength, designStrength, woodPly} from './machine.js';
import {MODELS, pedestalModel as pedestal, trestleModel as trestle} from './scale-fixtures.js';
import {fullBrief, fullMachine, fullSizeDesign, fullSizeGate, fullSizeLog, scaleLog, scaledDesign, sizeOf, testPlan} from './scale.js';
import {buildDesign, type Design, type Kit} from './sdk.js';
import {template} from './tools.js';
import {validate} from './validate.js';

before(async () => { await initKernel(); });

const load = {kind: 'object' as const, N: 200 * LBF, label: '200 lb'};
const modelBrief = (extra: Partial<Parameters<typeof parseBrief>[0]> = {}): Brief => parseBrief({title: 'Model', sheet: {w: 12 * IN, h: 24 * IN}, machine: 'laser-6.35', scale: 4, load, ...extra});

/** A 1:4 egg-crate: two crossed uprights under a seat (a 448 mm stool at full size). */
const eggCrate = (fp: Kit) => {
  const {shape: s, t} = fp;
  const H = fp.param('height', 112, {min: 60, max: 130});
  const a = fp.plate('upright-a', {plane: 'xz', at: 0, outline: s.rect(-45, 0, 45, H), role: 'support', grain: 1});
  const b = fp.plate('upright-b', {plane: 'yz', at: 0, outline: s.rect(-45, 0, 45, H), role: 'support', grain: 1});
  const seat = fp.plate('seat', {plane: 'xy', at: H - t / 2, outline: s.roundedBox(100, 100, 12), role: 'seat'});
  fp.crossLap(a, b);
  fp.tab(a, seat, {tabs: 2});
  fp.tab(b, seat, {tabs: 2});
};

function twin(build: (fp: Kit) => void, b = modelBrief()) {
  const m = machineFor(b), log = recordBuild(build, m), model = buildDesign(replayBuild(log), m);
  assert.deepEqual(model.issues.filter(i => i.level === 'error'), [], 'the model itself builds');
  return {model, full: fullSizeDesign(log, model, b)};
}
const partOf = (d: Design, name: string) => d.parts.find(p => p.name === name)!;

test('a full-size brief carries no scale: older briefs and saved results read exactly as before', () => {
  const b = parseBrief({title: 'Art deco plant stool', vibe: 'art deco', sheet: {w: 24 * IN, h: 24 * IN}, machine: 'laser-6.35', load: {kind: 'object', N: 15 * LBF, label: '15 lb'}});
  assert.equal('scale' in b, false);
  assert.equal(canonicalJSON(b), canonicalJSON(GOLDEN.artDecoLaser));
  assert.equal(fullBrief(b), b, 'a full-size brief is its own full size');
  assert.equal(template(b), template({title: b.title}), 'the full-size placeholder is unchanged');
});

test('a test model is cut on the laser only', () => {
  assert.throws(() => parseBrief({title: 'M', sheet: {w: 300, h: 600}, machine: 'cnc-12.7', scale: 4, load}), /laser/);
  assert.equal(modelBrief().scale, 4);
});

test('the full-size brief: every length ×4, 1/2 in plywood on the CNC, the same load, no laser calibration', () => {
  const b = modelBrief({sheet: {w: 300, h: 600, outline: [[0, 0], [300, 0], [300, 600], [0, 500]], inset: 5, keepOut: [{kind: 'hole', outline: [[10, 10], [20, 10], [20, 20]], clear: 3}]}, tMeasured: 5.8});
  const f = fullBrief(b);
  assert.equal(f.machine, 'cnc-12.7');
  assert.equal('scale' in f, false);
  assert.equal(f.tMeasured, null);
  assert.equal(f.calibration, null);
  assert.deepEqual([f.sheet.w, f.sheet.h, f.sheet.inset], [1200, 2400, 20]);
  assert.deepEqual(f.sheet.outline![3], [0, 2000]);
  assert.deepEqual(f.sheet.keepOut![0], {kind: 'hole', outline: [[40, 40], [80, 40], [80, 80]], clear: 12});
  assert.deepEqual(f.load, b.load);
  assert.deepEqual(loadCases(f), loadCases(parseBrief({title: 'F', sheet: {w: 1200, h: 2400}, machine: 'cnc-12.7', load})));
});

test('the full-size stool is the model ×4: its size, its joints, and tabs pinned to the model\'s ×4', () => {
  const {model, full} = twin(eggCrate);
  const d = full.design!;
  assert.deepEqual(full.problems, []);
  assert.deepEqual(full.lostTabs, []);
  const sm = sizeOf(model), sf = sizeOf(d);
  assert.ok(Math.abs(sf.w - 4 * sm.w) < 0.5 && Math.abs(sf.d - 4 * sm.d) < 0.5, `plan ×4: ${sm.w} → ${sf.w}`);
  assert.ok(Math.abs(sf.h - 4 * sm.h) < 0.5, 'the seat top is exactly ×4');
  assert.equal(d.t, 12.7);
  assert.deepEqual(d.joints.map(j => j.type), model.joints.map(j => j.type));
  for (const [i, j] of model.joints.entries()) {
    if (j.type === 'cross-lap') continue;
    assert.deepEqual(d.joints[i].tabs.map(tb => [tb.c, tb.w].map(x => Math.round(x * 100) / 100)), j.tabs.map(tb => [tb.c * 4, tb.w * 4].map(x => Math.round(x * 100) / 100)));
  }
  // A fresh full-size build would size its tabs from 12.7 mm (50.8 mm wide); the pinned ones are the model's ×4.
  assert.ok(Math.abs(d.joints[1].tabs[0].w - 4 * 25.4) < 1e-6);
  assert.ok(fullSizeGate(full, modelBrief()).passed);
});

test('a plate on the floor stays on it, and the seat keeps its top face', () => {
  const {full} = twin(pedestal);
  const d = full.design!, base = partOf(d, 'base'), seat = partOf(d, 'seat');
  assert.deepEqual(full.problems, []);
  assert.ok(Math.abs(base.offset - base.t / 2) < 1e-9, 'base bottom on the floor');
  assert.ok(Math.abs(seat.offset + seat.t / 2 - 4 * 112) < 1e-9, 'seat top at 448 mm');
});

test('tusk tenons and their wedges carry over', () => {
  const {model, full} = twin(trestle);
  const d = full.design!;
  assert.deepEqual(full.problems, []);
  assert.equal(d.joints.filter(j => j.type === 'tusk-tenon').length, 2);
  assert.equal(d.parts.filter(p => p.role === 'wedge').length, model.parts.filter(p => p.role === 'wedge').length);
  const tm = model.joints.find(j => j.type === 'tusk-tenon')!, tf = d.joints.find(j => j.type === 'tusk-tenon')!;
  assert.ok(Math.abs(tf.tabs[0].w - 4 * tm.tabs[0].w) < 1e-6);
});

test('the log transform scales cut-outs, copies and mirrors, and leaves params alone', () => {
  const build = (fp: Kit) => {
    const {shape: s} = fp;
    fp.param('height', 100, {min: 50, max: 120});
    const a = fp.plate('a', {plane: 'xz', at: 10, outline: s.rect(-20, 0, 20, 100)});
    fp.cutOut(a, s.rect(-5, 10, 5, 20));
    fp.copy(a, {move: [0, 30, 5], name: 'a2'});
    fp.mirror([a], 'y', 2);
  };
  const m = machineFor(modelBrief()), log = recordBuild(build, m), model = buildDesign(replayBuild(log), m);
  const out = fullSizeLog(log, model).entries;
  assert.deepEqual(out[0], log.entries[0], 'params untouched');
  assert.equal((out[1] as {spec: {at: number}}).spec.at, 40);
  assert.deepEqual((out[2] as {region: number[][][]}).region[0][0], [-20, 40]);
  assert.deepEqual((out[3] as {opts: {move: number[]}}).opts.move, [0, 120, 20]);
  assert.equal((out[4] as {at: number}).at, 8);
});

test('validate judges a test model\'s strength on the full-size stool and its sheet on the model', () => {
  const v = validate(eggCrate, modelBrief());
  const r = v.report;
  assert.equal(v.design!.t, 6.35, 'the model is what gets cut');
  assert.ok(r.nest?.fits, 'nested on the model\'s 12 × 24 in sheet');
  assert.ok(r.gates.some(g => g.name === 'full-size stool builds' && g.passed));
  assert.ok(r.fullSize, 'the report carries the full-size stool');
  assert.ok(Math.abs(r.fullSize!.size.h - 448) < 0.5);
  assert.match(r.loads, /^Full size/);
  assert.match(r.loads, /2669 N/, '200 lb × 3 at full size, not scaled down');
  assert.match(r.gates.find(g => g.name === 'full-size stool builds')!.detail!, /white oak/);
  assert.ok(r.joints.length === 3 && r.gates.some(g => g.stage === 'strength' && g.name.startsWith('joint')));
  const t = r.fullSize!.test!;
  assert.equal(t.wood, 'white oak');
  assert.equal(t.padMm, 25);
  assert.ok(t.governs && t.testLb !== null && t.checks.length > 3);
  // The same design judged at its own size, as a full-size laser stool, gets very different loads.
  const own = validate(eggCrate, parseBrief({title: 'Own', sheet: {w: 12 * IN, h: 24 * IN}, machine: 'laser-6.35', load}));
  assert.equal(own.report.fullSize, undefined);
});

test('the agent is told it draws a 1:4 model, and starts from a model-sized placeholder that builds', () => {
  const b = modelBrief();
  const src = template(b);
  assert.match(src, /at 1:4/);
  const v = validate(replayBuild(recordBuild(new Function('fp', `${src.replace('export function build(fp) {', '').replace(/}\s*$/, '')}`) as (fp: Kit) => void, machineFor(b))), b);
  assert.notEqual(v.report.firstFailing, 'build');
  assert.notEqual(v.report.firstFailing, 'geometry');
  assert.ok(Math.abs(v.report.summary.seatHeight! - 75) < 1e-9);
});

test('the full-size brief of a measured, defective sheet parses again (for the page\'s reference stools)', () => {
  const b = modelBrief({sheet: {w: 300, h: 600, outline: [[0, 0], [300, 0], [300, 600], [0, 600]], inset: 60, keepOut: [{kind: 'crack', outline: [[10, 10], [20, 10], [20, 20]], clear: 40}]}});
  const f = parseBrief(fullBrief(b));
  assert.equal(f.sheet.inset, 200);
  assert.equal(f.sheet.keepOut![0].clear, 100);
});


test('hardwood from the Wood Handbook: characteristic values are 5th percentiles of its means, and it splits across the grain', () => {
  const w = WOODS['white-oak'], c = woodPly('white-oak'), m = woodPly('white-oak', 'mean');
  assert.equal(m.fm[0], w.mor);
  assert.ok(Math.abs(c.fm[0] - w.mor * (1 - 1.645 * 0.16)) < 1e-9);
  assert.ok(Math.abs(c.fm[1] - w.tPerp * (1 - 1.645 * 0.25)) < 1e-9, 'bent flat across the grain it splits at tension across');
  assert.ok(c.fm[0] / c.fm[1] > 20, 'along the grain is over 20× stronger in bending than across');
  assert.equal(c.fcFace, w.cPerp * (1 - 1.645 * 0.28));
  assert.equal(fullMachine({fullWood: 'black-cherry'}).material!.label, 'solid black cherry 12.7 mm');
});

test('plywood joints bear exactly as before (the gates\' verdicts do not move)', () => {
  for (const p of [PLY['6.5'], PLY['12']]) for (const s of ['face', 'edge-along', 'edge-across'] as const) assert.equal(bearingStrength(p, s), designStrength(p, 'fc', 1));
  const d = buildDesign(eggCrate, MACHINES['laser-6.35']), fcd = designStrength(PLY['6.5'], 'fc', 1);
  const lap = d.joints.find(j => j.type === 'cross-lap')!;
  assert.ok(Math.abs(lap.capacity.find(c => c.mode === 'slit-bottom bearing')!.value - fcd * 6.35 * 6.35) < 1e-9);
});

test('full size → model → full size comes back to the same stool', () => {
  const full = MACHINES['cnc-12.7'], laser = MACHINES['laser-6.35'];
  const log = recordBuild(pedestal, laser), model = buildDesign(replayBuild(log), laser);
  const up = scaledDesign(log, model, 4, full), upLog = scaleLog(log, model, 4, 12.7);
  const down = scaledDesign(upLog, up.design!, 1 / 4, laser);
  assert.deepEqual(down.problems, []);
  const a = sizeOf(model), b = sizeOf(down.design!);
  assert.ok(Math.abs(a.w - b.w) < 1e-6 && Math.abs(a.d - b.d) < 1e-6 && Math.abs(a.h - b.h) < 1e-6);
  assert.deepEqual(down.design!.joints.map(j => j.tabs.map(tb => Math.round(tb.w * 1000))), model.joints.map(j => j.tabs.map(tb => Math.round(tb.w * 1000))));
});

test('every model fixture builds, and its full-size hardwood stool builds from it', () => {
  for (const [name, build] of Object.entries(MODELS)) {
    const {full} = twin(build);
    assert.deepEqual(full.problems, [], name);
  }
});

test('the test plan: checks matched by way of failing, near-linear in load, and the oak seat out of a plywood model\'s reach', () => {
  const b = modelBrief(), m = machineFor(b), log = recordBuild(MODELS.eggCrate, m), model = buildDesign(replayBuild(log), m);
  const t = testPlan(log, model, b);
  assert.ok(t.nonlinearity < 0.05, `the response is within 5% of straight proportion (${t.nonlinearity})`);
  // Solid oak bent flat across its grain is the full-size weak point; plywood is far stronger that way, so the model
  // would need more than the full load: not a scale test.
  assert.match(t.weakest!.label, /^seat: bending flat$/);
  assert.equal(t.weakest!.testable, false);
  assert.ok(t.weakest!.modelLb! > t.fullLb, `${t.weakest!.modelLb} lb`);
  assert.ok(t.untestable.some(c => c.key === t.weakest!.key));
  // What it can test gets a weight under half the full load.
  assert.ok(t.governs && t.governs.testable && t.testLb! <= t.fullLb / 2);
  // Every plate check compares one way of failing with the same way.
  for (const c of t.checks) if (c.key.startsWith('plate|')) assert.ok(c.label.endsWith(c.key.split('|')[2] === 'in-plane' ? 'stress in its own plane' : c.key.split('|')[2]), c.key);
  // Bearing at the tab shoulders crushes a face in both materials, so it stays near the textbook t × length share.
  const sh = t.checks.filter(c => /shoulder bearing/.test(c.label) && c.share !== null);
  assert.ok(sh.length && sh.every(c => c.share! > 1 / 16 && c.share! < 1 / 4), sh.map(c => c.share).join(', '));
});
