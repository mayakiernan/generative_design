import {before, test} from 'node:test';
import assert from 'node:assert/strict';
import {ARCHETYPES} from './archetypes.js';
import {GOLDEN, machineFor, parseBrief} from './brief.js';
import {Calibration, loadCalibration} from './calibration.js';
import {calibrationTemplate, COMB_STEPS, couponFiles, coupons, couponSheet} from './coupon.js';
import {fabRegion} from './export.js';
import {nestDesign} from './feasibility.js';
import {MACHINES} from './machine.js';
import {area, bounds, difference, initKernel} from './region.js';
import {buildDesign} from './sdk.js';
import {strength} from './strength.js';
import {loadCases} from './loads.js';

before(async () => { await initKernel(); });

for (const id of ['laser-6.35', 'cnc-12.7'] as const) {
  test(`the ${id} test cuts build, nest on their sheet and hold every specimen`, () => {
    const m = MACHINES[id], set = coupons(m), d = set.design, t = m.tNominal;
    assert.deepEqual(d.issues.filter(i => i.level === 'error').map(i => i.text), []);
    assert.ok(nestDesign(d, {...couponSheet(m), grain: 'x'}).fits);
    const kinds = set.specimens.map(s => s.kind);
    assert.equal(kinds.filter(k => k === 'comb').length, 1);
    assert.equal(kinds.filter(k => k === 'fit').length, 6, 'cross-lap and tab, three fits each');
    assert.equal(kinds.filter(k => k === 'relief').length, id === 'cnc-12.7' ? 2 : 0);
    // The comb's notches are the nominal thickness ± 0.3 mm in 0.05 mm steps.
    const comb = d.parts.find(p => p.name === 'comb')!;
    const widths = comb.ornament.map(o => { const b = bounds(o); return Math.round((b.hi[0] - b.lo[0]) * 100) / 100; }).sort((a, b) => a - b);
    assert.deepEqual(widths, COMB_STEPS.map(s => Math.round((t + s) * 100) / 100));
    // Tusks at 1t, 1.5t and 2t past the leg, each predicting more strength than the shorter one.
    const tusks = set.specimens.filter(s => s.kind === 'tusk').map(s => s.predicted!);
    assert.equal(tusks.length, 3);
    assert.ok(tusks[0] < tusks[1] && tusks[1] < tusks[2]);
    const racks = set.specimens.filter(s => s.kind === 'racking');
    assert.deepEqual(racks.map(r => r.mechanism).sort(), ['lap hinge', 'tab hinge']);
    assert.ok(racks.every(r => r.mode === 'hinge moment' && r.predicted! > 0));
    const files = couponFiles(m);
    assert.ok(files.svg.includes('<svg') && files.dxf.includes('ENTITIES') && files.fits);
    assert.equal(files.template.tests.length, 6, 'two racking tests, three tusks, seat capture');
    assert.deepEqual([...new Set(files.template.tests.map(t => t.mechanism))].sort(), ['bearing', 'lap hinge', 'shear', 'tab hinge'], 'every mechanism has a test');
  });
}

test('fit steps change the cut: a looser pair has more taken out', () => {
  const m = MACHINES['cnc-12.7'], d = coupons(m).design;
  const lap = (tag: string) => d.parts.find(p => p.name === `lap-a ${tag}`)!;
  const tight = area(fabRegion(lap('-0.10'), d.joints, m)), loose = area(fabRegion(lap('+0.10'), d.joints, m));
  const slitDepth = 30;
  assert.ok(Math.abs((tight - loose) - 0.2 * slitDepth) < 0.25 * slitDepth * 0.2 + 1, `tight ${tight.toFixed(1)} loose ${loose.toFixed(1)}`);
});

test('a T-bone relieves the same corners as a dogbone, in a different place', () => {
  const m = MACHINES['cnc-12.7'], d = coupons(m).design;
  const host = (r: string) => d.parts.find(p => p.name === `relief-host ${r}`)!;
  const dog = fabRegion(host('dogbone'), d.joints, m), tee = fabRegion(host('tbone'), d.joints, m);
  // The two hosts sit at different x; compare them in place by shifting one onto the other.
  const dx = bounds(dog).lo[0] - bounds(tee).lo[0], dy = bounds(dog).lo[1] - bounds(tee).lo[1];
  const teeAt = tee.map(l => l.map(([x, y]) => [x + dx, y + dy] as [number, number]));
  // Without relief (no bit) the hole keeps its square corners; both reliefs take more out than that.
  const plain = area(fabRegion(host('dogbone'), d.joints, {...m, bitDiameter: undefined}));
  assert.ok(plain - area(dog) > 1 && plain - area(teeAt) > 1, `plain ${plain.toFixed(1)}, dogbone ${area(dog).toFixed(1)}, T-bone ${area(teeAt).toFixed(1)}`);
  assert.ok(area(difference(dog, teeAt)) > 1, 'in different places');
});

test('a filled calibration measures the sheet, picks fits and scales the joint strengths it tested', () => {
  const m = MACHINES['laser-6.35'], tpl = calibrationTemplate(coupons(m), m, '2026-12-02');
  const filled = Calibration.parse({
    ...tpl, tMeasured: 6.1,
    fits: {'cross-lap': tpl.fits['cross-lap'].map(f => ({...f, feel: f.fitDelta === 0 ? 'snug' : f.fitDelta < 0 ? 'tight' : 'loose'})), 'through-tab': tpl.fits['through-tab'].map(f => ({...f, feel: f.fitDelta > 0 ? 'snug' : 'tight'}))},
    tests: tpl.tests.map(t => ({...t, measured: t.id === 'tab-racking' ? (0.8 * t.predicted! * 1000) / 200 : t.mode === 'tusk shear-out' ? 1.5 * t.predicted! : null})),
  });
  const cm = loadCalibration(filled);
  assert.equal(cm.tMeasured, 6.1);
  assert.equal(cm.fit['cross-lap'], m.fit['cross-lap']);
  assert.ok(Math.abs(cm.fit['through-tab'] - (m.fit['through-tab'] + 0.05)) < 1e-9);
  assert.ok(Math.abs(cm.calibration.factors!['tab hinge']! - 0.8) < 1e-9, 'the racking load is turned into a moment on the 200 mm arm');
  assert.ok(Math.abs(cm.calibration.factors!.shear! - 1.5) < 1e-9);
  assert.equal(cm.calibration.factors!.bearing, undefined, 'not tested, not calibrated');
  // A trestle (tusk tenons) built with the calibrated machine: its tusk capacities are measured now, the rest not.
  const brief = parseBrief({...GOLDEN.artDecoLaser, calibration: filled});
  const d = buildDesign(ARCHETYPES.trestleTusk.build, machineFor(brief)), plain = buildDesign(ARCHETYPES.trestleTusk.build, {...MACHINES['laser-6.35'], tMeasured: 6.1});
  const tusk = d.joints.find(j => j.type === 'tusk-tenon')!, before = plain.joints.find(j => j.type === 'tusk-tenon')!;
  const so = tusk.capacity.find(c => c.mode === 'tusk shear-out')!, so0 = before.capacity.find(c => c.mode === 'tusk shear-out')!;
  assert.equal(so.source, 'coupon');
  assert.ok(Math.abs(so.value / so0.value - 1.5) < 1e-6);
  assert.equal(tusk.capacity.find(c => c.mode === 'wedge crush')!.source, 'UNCALIBRATED');
  assert.equal(strength(d, loadCases(brief)).estimated, true, 'still an estimate: not every capacity was tested');
  assert.throws(() => machineFor(parseBrief({...GOLDEN.artDecoCnc, calibration: filled})), /calibration is for laser-6.35/);
});

test('a design counts as calibrated only when every joint capacity it uses came from test cuts', () => {
  const m = MACHINES['laser-6.35'], d0 = buildDesign(ARCHETYPES.pedestalBase.build, m);
  const cm = {...m, tMeasured: 6.35, calibration: {file: 'calibration.json', date: '2026-12-02', factors: {bearing: 1, shear: 1, 'tab hinge': 1, 'lap hinge': 1}}};
  const d = buildDesign(ARCHETYPES.pedestalBase.build, cm);
  assert.ok(d.joints.every(j => j.capacity.every(c => c.source === 'coupon')));
  const brief = parseBrief(GOLDEN.artDecoLaser);
  assert.equal(strength(d, loadCases(brief)).estimated, false);
  assert.equal(strength(d0, loadCases(brief)).estimated, true);
});

test('the whole test sheet filled in makes every reference stool count as calibrated', () => {
  for (const id of ['laser-6.35', 'cnc-12.7'] as const) {
    const m = MACHINES[id], tpl = calibrationTemplate(coupons(m), m, '2026-12-02');
    const filled = Calibration.parse({...tpl, tMeasured: m.tNominal, tests: tpl.tests.map(t => ({...t, measured: t.id.endsWith('racking') ? (t.predicted! * 1000) / 200 : t.predicted}))});
    const brief = parseBrief({...(id === 'laser-6.35' ? GOLDEN.artDecoLaser : GOLDEN.artDecoCnc), calibration: filled});
    for (const [name, a] of Object.entries(ARCHETYPES)) {
      const d = buildDesign(a.build, machineFor(brief));
      const untested = d.joints.flatMap(j => j.capacity.filter(c => c.source !== 'coupon').map(c => `${j.type}/${c.mode}`));
      assert.deepEqual(untested, [], `${id} ${name}`);
      assert.equal(strength(d, loadCases(brief)).estimated, false, `${id} ${name}`);
    }
  }
});
