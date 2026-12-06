import {before, test} from 'node:test';
import assert from 'node:assert/strict';
import {initKernel} from '../flatpack/region.js';
import {build, defaultLayout, seatShapePoints, type Inputs, type Pt} from './engine.js';
import {stockOf} from './materials.js';
import {strength, type StrengthResult} from './solver.js';
import {applyMoves, layoutMoves, legMoves, modesOf, predictModes, regressions, scoreOf, scoreOfModes, searchPlan, type Design} from './strengthen.js';
import {applyAnswer} from '../studio/stools2/fortify.js';

before(async () => { await initKernel(); });

const slab = (w: number, h: number): Pt[] => [[-w / 2, 0], [w / 2, 0], [w / 2, h], [-w / 2, h]];
const arch = (w: number, h: number, archH: number): Pt[] => {
  const pts: Pt[] = [[-w / 2, 0], [-w / 2 + 1.5, 0]];
  for (let k = 1; k < 16; k++) { const a = Math.PI - (Math.PI * k) / 16; pts.push([((w - 3) / 2) * Math.cos(a), archH * Math.sin(a)]); }
  pts.push([w / 2 - 1.5, 0], [w / 2, 0], [w / 2, h], [-w / 2, h]);
  return pts;
};
const full: Inputs = {sheetW: 48, sheetH: 96, tMm: 18, kerfMm: 0.2, fitMm: 0, heightIn: 17, fullSize: true, structure: 'parallel', material: 'plywood', seat: seatShapePoints({kind: 'circle', size: 14, radius: 0}), leg: slab(10, 16.25)};
const W = 240 * 4.44822;
const solveD = async (d: Design, coarse: boolean): Promise<StrengthResult> => {
  const b = build(d.inputs, d.layout);
  return strength(b, {weightN: W, stock: stockOf(d.inputs), ...(coarse ? {mesh: {seat: 14, plane: 9}} : {})});
};
const designOf = (inp: Inputs): Design => ({inputs: inp, layout: defaultLayout(inp)});
const fakeResult = (hotspots: {mode: string; util: number; text?: string}[]): StrengthResult => ({
  weightN: W, worst: Math.max(...hotspots.map(h => h.util)), worstCase: 'push', notes: [], ms: 0, stock: '',
  cases: [{id: 'push', label: '', heats: [], perPart: [], tips: false, notes: [], worst: 0, hotspots: hotspots.map(h => ({part: 0, at: [0, 0], util: h.util, mode: h.mode, text: h.text ?? ''}))}],
});

test('the menu offers only what this kind of stool has, and nothing the designer locked', () => {
  const par = designOf(full), ids = (ms: {id: string}[]) => ms.map(m => m.id);
  const all = ids(layoutMoves(par, []));
  for (const id of ['keys', 'crossbar-to-seat', 'spread+0.5', 'tabs3', 'seat95']) assert.ok(all.includes(id), `parallel menu has ${id}: ${all.join(', ')}`);
  const locked = ids(layoutMoves(par, ['keys', 'spacing', 'stretcher', 'seatSize']));
  assert.ok(!locked.some(id => id === 'keys' || id.startsWith('spread') || id.startsWith('crossbar') || id.startsWith('seat')), locked.join(', '));
  // A crossed stool has no crossbar, keys or spread: offering them was a silent no-op.
  const crossed = ids(layoutMoves(designOf({...full, structure: 'crossed'}), []));
  assert.ok(!crossed.some(id => id === 'keys' || id.startsWith('spread') || id.startsWith('crossbar')), crossed.join(', '));
  assert.ok(crossed.some(id => id.startsWith('cross')));
});

test('leg material goes where the check found the leg weak, unless the leg shape is locked', () => {
  const d = designOf({...full, tMm: 6}), b = build(d.inputs, d.layout), res = strength(b, {weightN: W, stock: stockOf(d.inputs)});
  const ms = legMoves(d, b, res, []);
  assert.ok(ms.some(m => m.id.startsWith('feet-')), 'tipping offers wider feet');
  assert.equal(legMoves(d, b, res, ['legShape']).length, 0);
  // An addition carries the drawing's signature, so it applies to this drawing only.
  const feet = ms.find(m => m.id.startsWith('feet-'))!.apply(d);
  assert.equal(feet.inputs.adds?.length, 2);
  assert.ok(build(feet.inputs, feet.layout).added.used === 2);
});

test('scores: tipping each way counts apart, near-limit spots count, and a coarse change scales the fine level', () => {
  const r = fakeResult([{mode: 'tipping', util: 1.01, text: 'Pushed toward the right'}, {mode: 'tipping', util: 0.95, text: 'Pushed toward the back'}]);
  assert.deepEqual(Object.keys(modesOf(r)).sort(), ['tipping front or back', 'tipping left or right']);
  // Fixing one direction is credited even though the worst is unchanged.
  assert.ok(scoreOfModes({a: 1.01, b: 0.91}) < scoreOfModes({a: 1.01, b: 0.95}));
  assert.ok(Math.abs(scoreOf(r) - scoreOfModes(modesOf(r))) < 1e-12);
  const p = predictModes({'in-plane stress': 0.98}, {'in-plane stress': 0.6}, {'in-plane stress': 0.45});
  assert.ok(Math.abs(p['in-plane stress'] - 0.735) < 1e-9);
  assert.deepEqual(regressions(fakeResult([{mode: 'seat bending', util: 0.7}]), fakeResult([{mode: 'seat bending', util: 1.1}])).map(x => x.mode), ['seat bending']);
});

test('the agent\'s answer: menu ids apply, crossed stools refuse a crossbar, locks hold', () => {
  const d = designOf(full), menu = layoutMoves(d, []);
  const a = applyAnswer({...d, locks: []}, {moves: ['keys', 'spread+1', 'nope'], adds: [], layout: {}}, menu);
  assert.equal(a.layout.tusk, true);
  assert.equal(a.layout.spread, d.layout.spread + 1);
  assert.deepEqual(a.unknown, ['nope']);
  const c = designOf({...full, structure: 'crossed'});
  const ac = applyAnswer({...c, locks: []}, {moves: [], adds: [], layout: {stretcher: {on: true, bottom: 10, top: 17, along: null}, tusk: true}}, []);
  assert.deepEqual(ac.layout, c.layout);
  assert.ok(ac.refused.some(x => x.includes('crossbar')) && ac.refused.some(x => x.includes('keys')), ac.refused.join('; '));
  const al = applyAnswer({...d, locks: ['spacing']}, {moves: [], adds: [], layout: {spread: 12}}, []);
  assert.equal(al.layout.spread, d.layout.spread);
  // Two moves from one group: the first wins.
  assert.equal(applyMoves(d, menu, ['spread+1', 'spread-1']).used.length, 1);
});

test('keyed tenons build cleanly on a leg whose arch dips under the crossbar (no sliver along the tenon)', () => {
  const inp: Inputs = {...full, tMm: 6.35, leg: arch(11, 16.5, 6)};
  const lay = {...defaultLayout(inp), tusk: true};
  const issues = build(inp, lay).issues.filter(i => i.level === 'error').map(i => i.text);
  assert.ok(!issues.some(t => t.startsWith('Crossbar narrows')), issues.join(' | '));
});

test('the search brings a flush-tenon stool within strength with the fewest changes, and keeps locks', async () => {
  const d = designOf(full), b = build(d.inputs, d.layout), res = await solveD(d, false);
  assert.ok(res.worst > 1.5, `starts over: ${res.worst.toFixed(2)}`);
  // Coarse for everything keeps this quick; the page checks its picks on the fine mesh.
  const fast = (x: Design) => solveD(x, true);
  const out = await searchPlan({d, b, res, locks: ['seatSize', 'legShape'], build: x => build(x.inputs, x.layout), solve: fast, target: 1, maxSteps: 2});
  assert.ok(out.plan.res.worst <= 1, `plan worst ${out.plan.res.worst.toFixed(2)}`);
  assert.equal(out.plan.moves[0].id, 'keys', 'keyed tenons first: the cheapest change that fixes the worst spot');
  assert.ok(out.plan.score < scoreOf(res));
  const kept = await searchPlan({d, b, res, locks: ['keys', 'seatSize', 'legShape'], build: x => build(x.inputs, x.layout), solve: fast, target: 1, maxSteps: 1});
  assert.ok(!kept.plan.moves.some(m => m.id === 'keys'));
  assert.equal(kept.plan.d.layout.tusk, d.layout.tusk);
  // Never worse than it started.
  assert.ok(kept.plan.score <= scoreOf(res));
});
