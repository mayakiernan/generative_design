import assert from 'node:assert/strict';
import {before, test} from 'node:test';
import {initKernel} from '../../flatpack/region';
import {checkCnc} from '../../stools2/cnc';
import {build, DEFAULT_INPUTS, defaultLayout, drawnRegion, drawSig, IN, type Addition, type Inputs, type Pt} from '../../stools2/engine';
import {nestParts} from '../../stools2/fab';
import {strength} from '../../stools2/solver';
import {legCncFailures, legPreparationCandidates, partCncIssues} from './partPreparation';
import {activeAssemblyWidenings, assemblyRepairKey, assemblyRepairs, legWidthIssue, undoAssemblyPart, undoAssemblyRepairs, undoCrossbarRepair} from './assemblyRepairs';

import type {Design2} from './store';

before(initKernel);

const seat: Pt[] = [[-7, -7], [7, -7], [7, 7], [-7, 7]];
const leg: Pt[] = [
  [-5, 0], [5, 0], [5, 5], [0.6, 7], [0.6, 8], [5, 10], [5, 16.25],
  [-5, 16.25], [-5, 10], [-0.6, 8], [-0.6, 7], [-5, 5],
];
const inputs: Inputs = {
  ...DEFAULT_INPUTS, seat, leg, fullSize: true, structure: 'crossed', heightIn: 17,
  method: 'cnc', bitMm: 0.25 * IN, tMm: 0.75 * IN, sheetW: 24, sheetH: 48, extraSheets: [{w: 24, h: 48}],
};
const repair = (i: Inputs) => {
  const layout = defaultLayout(i);
  const before = build(i, layout);
  const unplaced = nestParts(before, i, {compact: true}).r.left.map(p => p.id);
  const patch = assemblyRepairs({inputs: i, legSymmetric: true}, layout, before, unplaced);
  return {before, patch, layout};
};

const notchedLeg: Pt[] = [[-4, 0], [4, 0], [4, 7], [2.8, 7], [2.8, 7.07], [4, 7.07], [4, 16.25], [-4, 16.25]];

test('A leg gap already closed by a local addition does not block assembly', () => {
  const i: Inputs = {...inputs, structure: 'parallel', leg: notchedLeg,
    adds: [{target: 'leg', sig: drawSig(notchedLeg), kind: 'fill', at: [3.4, 7.035], r: 1.5, amount: 0.3}]};
  assert.equal(checkCnc(drawnRegion(notchedLeg)!, i.bitMm!).ok, false);
  assert.deepEqual(legCncFailures({inputs: i}), []);
});

test('A real CNC gap is fixed on the fitted blank and stays fixed when it is rebuilt', () => {
  const i: Inputs = {...inputs, structure: 'parallel', leg: notchedLeg, legHoles: [[[-2, 5], [-1, 5], [-1, 6], [-2, 6]]]};
  const layout = defaultLayout(i), before = build(i, layout);
  assert.deepEqual(legCncFailures({inputs: i}), [0]);
  const patch = assemblyRepairs({inputs: i, legSymmetric: false}, layout, before, []);
  assert.ok(patch.inputs && patch.assemblyRepairNotes?.includes('legCnc'));
  assert.deepEqual(legCncFailures({inputs: patch.inputs}), []);
  assert.equal(patch.inputs.legHoles?.length, 1);
  const after = build(patch.inputs, patch.layout ?? layout);
  assert.equal(after.feetCount, before.feetCount);
  assert.ok(!after.issues.some(issue => issue.level === 'error'));
  assert.deepEqual(nestParts(after, patch.inputs, {compact: true}).r.left, []);
});

test('Assembly keeps trying when the first CNC fix would leave the crossed leg too thin', () => {
  const disk: Pt[] = Array.from({length: 48}, (_, i) => [6.7 * Math.cos(i * Math.PI / 24), 6.7 * Math.sin(i * Math.PI / 24)]);
  const outline: Pt[] = [[-5, 0], [0.6, 0], [0.6, 1.8], [0.8, 1.8], [0.8, 0], [5, 0], [5, 16.25], [-5, 16.25]];
  const i: Inputs = {...inputs, leg: outline, seat: disk, seatSlotClearanceIn: 0};
  const d = {inputs: i, legSymmetric: false};
  const layout = defaultLayout(i), before = build(i, layout);
  assert.deepEqual(legCncFailures(d), [0]);
  assert.ok(!before.issues.some(legWidthIssue));
  const first = legPreparationCandidates(d, 0, false).next().value;
  assert.ok(first && build(first, layout).issues.some(legWidthIssue));
  const patch = assemblyRepairs(d, layout, before, []);
  assert.ok(patch.inputs && patch.assemblyRepairNotes?.includes('legCnc'));
  assert.deepEqual(legCncFailures({inputs: patch.inputs}), []);
  const after = build(patch.inputs, patch.layout ?? layout);
  assert.ok(!after.issues.some(issue => issue.level === 'error'));
  assert.deepEqual(nestParts(after, patch.inputs, {compact: true}).r.left, []);
});

test('Assembly widens narrow legs locally and keeps their editable outlines and stock fit', () => {
  const {before, patch, layout} = repair(inputs);
  assert.equal(before.issues.filter(issue => /narrows to/.test(issue.text)).length, 2);
  assert.ok(patch.inputs);
  assert.equal(patch.inputs.leg, leg);
  assert.equal(patch.inputs.seat, seat);
  const after = build(patch.inputs, patch.layout ?? layout);
  assert.ok(activeAssemblyWidenings(patch.inputs).length);
  assert.ok(!after.issues.some(issue => /narrows to/.test(issue.text)));
  assert.equal(after.feetCount, before.feetCount);
  assert.deepEqual(nestParts(after, patch.inputs, {compact: true}).r.left, []);
});

test('Assembly leaves a protected thin area for manual editing', () => {
  const protectedInputs: Inputs = {...inputs, protect: [{target: 'leg', sig: drawSig(leg), box: [-5, 4, 5, 11]}]};
  const {patch} = repair(protectedInputs);
  assert.equal(patch.inputs, undefined);
});

test('Assembly widens short feet without moving them or changing the sketch', () => {
  const leg: Pt[] = [
    [-4.5, 0], [-3.3, 0], [-2.8, 3], [2.8, 3], [3.3, 0], [4.5, 0],
    [5, 4], [5, 16.25], [-5, 16.25], [-5, 4],
  ];
  const parallel: Inputs = {...inputs, leg, structure: 'parallel', connector: {mode: 'none'}};
  const layout = {...defaultLayout(parallel), spread: 5};
  const model = build(parallel, layout);
  assert.ok(model.issues.some(issue => issue.text.includes('floor contact')));
  const fixed = assemblyRepairs({inputs: parallel, legSymmetric: true}, layout, model, []);
  assert.equal(fixed.inputs?.leg, leg);
  const after = build(fixed.inputs!, fixed.layout ?? layout);
  assert.ok(!after.issues.some(issue => issue.text.includes('floor contact') || issue.text.includes('contact at the floor')));
  assert.equal(after.feetCount, model.feetCount);
});

test('Assembly can resize a seat slightly to fit the contest stock', () => {
  const rectangularLeg: Pt[] = [[-5, 0], [5, 0], [5, 16.25], [-5, 16.25]];
  const largeSeat: Pt[] = [[-12.1, -12.1], [12.1, -12.1], [12.1, 12.1], [-12.1, 12.1]];
  const parallel: Inputs = {...inputs, seat: largeSeat, leg: rectangularLeg, structure: 'parallel', connector: {mode: 'none'}};
  const layout = {...defaultLayout(parallel), spread: 18};
  const model = build(parallel, layout);
  const left = nestParts(model, parallel, {compact: true}).r.left.map(p => p.id);
  assert.deepEqual(left, [0]);
  const fixed = assemblyRepairs({inputs: parallel, legSymmetric: true}, layout, model, left);
  assert.ok(fixed.layout && fixed.layout.seatScale < 1 && fixed.layout.seatScale >= 0.9);
  assert.deepEqual(fixed.assemblyRepairNotes, ['seatSize']);
  assert.deepEqual(nestParts(build(parallel, fixed.layout), parallel, {compact: true}).r.left, []);
});

test('Assembly extends rounded crossbar ends for two keys and keeps the cutout and placement', () => {
  const circle = (r: number): Pt[] => Array.from({length: 48}, (_, k) =>
    [r * Math.cos(k * Math.PI / 24), r * Math.sin(k * Math.PI / 24)]);
  const line: [Pt, Pt] = [[-1, 7], [1, 7]];
  const leg: Pt[] = [[-6, 0], [6, 0], [6, 16.25], [-6, 16.25]];
  const parallel: Inputs = {
    ...inputs, leg, structure: 'parallel', fitMm: 0.13,
    connector: {mode: 'custom', line, outline: circle(3), holes: [circle(0.75)]},
  };
  const layout = {...defaultLayout(parallel), spread: 8, tusk: true};
  const model = build(parallel, layout);
  assert.equal(model.issues.filter(i => i.text.includes('too narrow for a key')).length, 2);
  const left = nestParts(model, parallel, {compact: true}).r.left.map(p => p.id);
  const fixed = assemblyRepairs({inputs: parallel, legSymmetric: true}, layout, model, left);
  assert.deepEqual(fixed.assemblyRepairNotes, ['crossbarKeys']);
  assert.ok(fixed.inputs);
  assert.equal(fixed.inputs.connector?.line, line);
  assert.equal(fixed.inputs.connector?.holes?.length, 1);
  const after = build(fixed.inputs, fixed.layout ?? layout);
  assert.equal(after.joints.filter(j => j.kind === 'tusk').length, 2);
  assert.ok(!after.issues.some(i => i.level === 'error'));
  assert.deepEqual(nestParts(after, fixed.inputs, {compact: true}).r.left, []);
});

test('Assembly widens two equal narrow necks, fixes 2.91-inch feet and centers the actual stance', () => {
  const asymmetricLeg: Pt[] = [
    [1, 0], [3.91, 0], [3.3, 1], [2.2, 2.1], [1.6, 2.8], [1.6, 3.6],
    [2.4, 4.5], [3.1, 5.5], [3.5, 7], [2.6, 8.7], [1.7, 9.4], [1.7, 10.05],
    [3.9, 11], [4.8, 12.5], [4.6, 14.5], [3, 16.25], [-2, 16.25], [-4.5, 14.4],
    [-4, 12], [-2, 10.8], [0.7, 10], [0.7, 9.4], [-0.6, 8.3], [-1.6, 6],
    [-2, 4.5], [-0.1, 3.9], [0.6, 3.6], [0.6, 2.8], [0.15, 2], [1.1, 1],
  ];
  const circle = (radius: number): Pt[] => Array.from({length: 48}, (_, i) =>
    [radius * Math.sin(i * Math.PI / 24), radius * Math.cos(i * Math.PI / 24)]);
  const parallel: Inputs = {
    ...inputs, structure: 'parallel', leg: asymmetricLeg, seat: circle(8),
    fitMm: 0.1, seatSlotClearanceIn: 0,
    connector: {mode: 'custom', outline: circle(3), line: [[-1, 13], [1, 13]]},
  };
  const layout = {...defaultLayout(parallel), spread: 8, turn: false};
  const before = build(parallel, layout);
  assert.equal(before.issues.filter(i => i.text.includes('narrows to')).length, 2);
  assert.equal(before.issues.filter(i => i.text.includes('2.91 in of floor contact')).length, 2);
  assert.ok(before.issues.some(i => i.text.includes('outside the feet')));
  const patch = assemblyRepairs({inputs: parallel, legSymmetric: false}, layout, before, []);
  assert.ok(patch.inputs);
  assert.equal(patch.inputs.leg, asymmetricLeg);
  const after = build(patch.inputs, patch.layout ?? layout);
  assert.ok(!after.issues.some(i => i.level === 'error' || i.text.includes('tips easily')), JSON.stringify(after.issues));
  assert.equal(after.feetCount, before.feetCount);
  assert.deepEqual(nestParts(after, patch.inputs, {compact: true}).r.left, []);
});

test('Assembly thickens a narrow flush crossbar in cut dimensions and can undo just that edit', () => {
  const outline: Pt[] = [
    [-7, -2], [-3, -2], [-1, -0.6], [1, -0.6], [3, -2], [7, -2],
    [7, 2], [3, 2], [1, 0.6], [-1, 0.6], [-3, 2], [-7, 2],
  ];
  const hole: Pt[] = [[-5.5, -0.4], [-4.5, -0.4], [-4.5, 0.4], [-5.5, 0.4]];
  const line: [Pt, Pt] = [[-1, 7], [1, 7]];
  const rectangularLeg: Pt[] = [[-6, 0], [6, 0], [6, 16.25], [-6, 16.25]];
  const parallel: Inputs = {
    ...inputs, structure: 'parallel', leg: rectangularLeg, seat: [[-9, -9], [9, -9], [9, 9], [-9, 9]],
    connector: {mode: 'custom', outline, holes: [hole], line},
  };
  const layout = {...defaultLayout(parallel), spread: 11.25, tusk: false};
  const design: Design2 = {
    id: 'thinbar', name: '', created: 0, updated: 0, step: 'design', inputs: parallel, layout,
    seatSymmetric: true, legSymmetric: true, agentLayout: null, chat: [], cost: 0,
  };
  const before = build(parallel, layout);
  assert.ok(before.issues.some(i => i.text.startsWith('Crossbar narrows to')));
  const fixed = assemblyRepairs(design, layout, before, []);
  assert.ok(fixed.assemblyRepairNotes?.includes('crossbarThickened'));
  assert.ok(fixed.inputs);
  assert.equal(fixed.inputs.connector?.line, line);
  assert.equal(fixed.inputs.connector?.holes?.length, 1);
  const ends = fixed.inputs.connector?.outline?.filter(([x]) => Math.abs(Math.abs(x) - 7) < 0.001);
  assert.equal(ends?.length, 4);
  assert.ok(ends.every(([, y]) => Math.abs(Math.abs(y) - 2) < 0.001));
  const after = build(fixed.inputs, fixed.layout ?? layout);
  assert.equal(after.joints.filter(j => j.kind === 'tenon').length, 2);
  assert.ok(!after.issues.some(i => i.level === 'error'));
  assert.deepEqual(nestParts(after, fixed.inputs, {compact: true}).r.left, []);

  const revised = {...design, ...fixed};
  const undo = undoCrossbarRepair(revised);
  assert.equal(undo.inputs?.connector, parallel.connector);
  assert.equal(undo.layout, undefined);
  assert.equal(undo.assemblyRepairKey, assemblyRepairKey({...revised, ...undo}));
  assert.ok(build(undo.inputs!, revised.layout!).issues.some(i => i.text.startsWith('Crossbar narrows to')));
  assert.deepEqual(undoCrossbarRepair({...revised, inputs: {...revised.inputs, connector: {...parallel.connector!, mode: 'none'}}}), {});
});

test('Assembly completes thin-leg repairs after an earlier widening on a wavy custom-crossbar stool', () => {
  const disk = (r: number): Pt[] => Array.from({length: 40}, (_, i) =>
    [r * Math.cos(i * Math.PI / 20), r * Math.sin(i * Math.PI / 20)]);
  for (const minimum of [0.52, 0.72]) {
    const widths = [2.2, 2.5, 2, 1.1, minimum, minimum, 1.3, 2.5, 2.45, 1.4, minimum, minimum, 1.7, 2.9, 4, 5.2, 5.4, 5.1];
    const stations = widths.map((width, i) => ({width, y: i * 16.25 / 17, center: Math.sin(i * 0.57) * 0.8}));
    const outline: Pt[] = [
      ...stations.map(({width, y, center}): Pt => [center + width / 2, y]),
      ...stations.slice().reverse().map(({width, y, center}): Pt => [center - width / 2, y]),
    ];
    const previous: Addition = {target: 'leg', kind: 'thicken', at: [0.52, 4.65], r: 1.25, amount: 0.375,
      sig: drawSig(outline), source: 'survey-assembly'};
    const parallel: Inputs = {
      ...inputs, structure: 'parallel', seat: disk(8), leg: outline, adds: [previous], seatSlotClearanceIn: 0,
      connector: {mode: 'custom', outline: disk(2.5), line: [[-1, 14.2], [1, 14.2]]},
    };
    const layout = {...defaultLayout(parallel), spread: 9, tusk: false};
    const before = build(parallel, layout);
    assert.ok(activeAssemblyWidenings(parallel).length);
    assert.equal(before.issues.filter(legWidthIssue).length, 2);
    const patch = assemblyRepairs({inputs: parallel, legSymmetric: false}, layout, before, []);
    assert.ok(patch.inputs?.adds?.some(a => a.taper));
    assert.equal(patch.inputs.leg, outline);
    const repaired = build(patch.inputs, patch.layout ?? layout);
    assert.ok(!repaired.issues.some(issue => issue.level === 'error'), JSON.stringify(repaired.issues));
    assert.deepEqual(legCncFailures({inputs: patch.inputs}), []);
    assert.equal(repaired.feetCount, before.feetCount);
    assert.deepEqual(nestParts(repaired, patch.inputs, {compact: true}).r.left, []);
  }
});

test('a crossed stool with a CNC seat gap and a narrow stance makes it to local Strength analysis', () => {
  const notchedSeat: Pt[] = [[-7, -7], [7, -7], [7, 7], [3.08, 7], [3.08, 3], [2.92, 3], [2.92, 7], [-7, 7]];
  const foot = 1.7;
  const narrowFootLeg: Pt[] = [[-foot, 0], [foot, 0], [2.8, 5], [3, 11], [4.5, 16.25], [-4.5, 16.25], [-3, 11], [-2.8, 5]];
  const original: Inputs = {...inputs, seat: notchedSeat, leg: narrowFootLeg, seatSlotClearanceIn: 0};
  const layout = defaultLayout(original);
  const before = build(original, layout);
  assert.ok(before.issues.some(i => i.text.includes('tips easily')));
  assert.ok(partCncIssues({inputs: original}).some(i => i.editStep === 'seat'));
  const repaired = assemblyRepairs({inputs: original, legSymmetric: true, seatSymmetric: false}, layout, before, []);
  assert.ok(repaired.inputs);
  assert.ok(repaired.assemblyRepairNotes?.includes('seatCnc'));
  assert.ok(repaired.assemblyRepairNotes?.includes('feet'));
  const afterLayout = repaired.layout ?? layout;
  const model = build(repaired.inputs, afterLayout);
  assert.equal(partCncIssues({inputs: repaired.inputs}).length, 0);
  assert.ok(!model.issues.some(i => i.level === 'error' || i.text.includes('tips easily')));
  const cut = nestParts(model, repaired.inputs);
  assert.deepEqual(cut.r.left, []);
  const analysis = strength(model, {weightN: 1000, across: cut.across, cases: ['sit']});
  assert.equal(analysis.blocked, undefined);
  assert.ok(analysis.cases.length);

  const design: Design2 = {
    id: 'crossed', name: '', step: 'design', created: 0, updated: 0,
    inputs: repaired.inputs, layout: afterLayout, agentLayout: null,
    seatSymmetric: false, legSymmetric: true, chat: [], cost: 0,
    assemblyUndo: {before: {inputs: original, layout}, after: {inputs: repaired.inputs, layout: afterLayout}},
  };
  const undone = undoAssemblyRepairs(design);
  assert.equal(undone.inputs, original);
  assert.equal(undone.layout, layout);
  assert.equal(undone.assemblyRepairKey, assemblyRepairKey({...design, ...undone}));
  assert.deepEqual(undoAssemblyRepairs({...design, inputs: {...design.inputs, seat: notchedSeat}}), {});
});

test('each manufacturing row undoes its own part while preserving the other edits', () => {
  const base = {...inputs, structure: 'parallel' as const, connector: {mode: 'none' as const}};
  const original = {...defaultLayout(base), spread: 8};
  const raisedSeat: Pt[] = [[-8, -8], [8, -8], [8, 8], [-8, 8]];
  const legEdit: Addition = {target: 'leg', kind: 'thicken', at: [0, 5], r: 2, amount: 0.25, sig: drawSig(leg), source: 'survey-assembly'};
  const after: Inputs = {...base, seat: raisedSeat, adds: [legEdit], connector: {mode: 'automatic'}};
  const latest = {...original, seatScale: 1.05, tabs: 1 as const, spread: 8.5, tusk: true};
  const d: Design2 = {
    id: 'parts', name: '', created: 0, updated: 0, step: 'design', inputs: after, layout: latest,
    seatSymmetric: true, legSymmetric: true, agentLayout: null, chat: [], cost: 0,
    assemblyRepairNotes: ['seatSize', 'seatCnc', 'tabs', 'stance', 'crossbar'],
    assemblyUndo: {before: {inputs: base, layout: original}, after: {inputs: after, layout: latest}},
  };

  const seatUndone = {...d, ...undoAssemblyPart(d, 'seat')};
  assert.equal(seatUndone.inputs.seat, base.seat);
  assert.equal(seatUndone.layout?.seatScale, original.seatScale);
  assert.equal(seatUndone.layout?.tabs, original.tabs);
  assert.deepEqual(seatUndone.inputs.adds, [legEdit]);
  assert.equal(seatUndone.layout?.spread, latest.spread);
  assert.equal(seatUndone.layout?.tusk, latest.tusk);
  assert.deepEqual(seatUndone.assemblyRepairNotes, ['stance', 'crossbar']);

  const legsUndone = {...seatUndone, ...undoAssemblyPart(seatUndone, 'legs')};
  assert.deepEqual(legsUndone.inputs.adds, []);
  assert.equal(legsUndone.layout?.spread, original.spread);
  assert.equal(legsUndone.inputs.seat, base.seat);
  assert.deepEqual(legsUndone.assemblyRepairNotes, ['crossbar']);

  const barUndone = {...legsUndone, ...undoAssemblyPart(legsUndone, 'crossbar')};
  assert.equal(barUndone.inputs.connector, base.connector);
  assert.equal(barUndone.layout?.tusk, original.tusk);
  assert.deepEqual(barUndone.assemblyRepairNotes, []);
});
