import {before, test} from 'node:test';
import assert from 'node:assert/strict';
import {initKernel, rectRegion} from '../flatpack/region.js';
import {build, defaultLayout, type Inputs, type Pt} from './engine.js';
import {planeStress, seatGrillage, strength} from './solver.js';

before(async () => { await initKernel(); });

test('seat grid: a strip resting on two lines matches beam theory, and reactions add up', () => {
  const t = 6, P = 400;
  const r = rectRegion(-150, -50, 150, 50);
  // Nodes sit at cell centres (x = ±5, ±15, … ±145); rest the strip on the columns at x = ±135.
  const sup = [{part: 1, test: ([x]: [number, number]) => Math.abs(x + 135) < 1}, {part: 2, test: ([x]: [number, number]) => Math.abs(x - 135) < 1}];
  const loads = [{at: [0, 0] as [number, number], radius: 60, N: P}];
  const s = seatGrillage(r, t, sup, loads, 10);
  assert.ok(s.ok);
  const R = s.reactions.reduce((a, x) => a + x.R, 0);
  assert.ok(Math.abs(R - P) < 1e-6 * P, `reactions ${R}`);
  // Load spread on the columns x = ±5 … between supports 270 apart: a uniform line across the width at each column.
  // Check the middle row against a beam with the same load positions, and symmetry.
  const row = s.pts.map((q, k) => ({q, s: s.sigma[k]})).filter(o => Math.abs(o.q[1] - 5) < 1);
  const left = row.find(o => Math.abs(o.q[0] + 5) < 1)!.s, right = row.find(o => Math.abs(o.q[0] - 5) < 1)!.s;
  assert.ok(Math.abs(left - right) / right < 0.02, 'symmetric');
  // Beam: loads inside r = 60 on columns −55 … 55, equal shares. Moment at x = 5 from statics.
  const xs = [-55, -45, -35, -25, -15, -5, 5, 15, 25, 35, 45, 55], each = P / xs.length, Rl = P / 2;
  const M = Rl * (5 + 135) - xs.filter(x => x < 5).reduce((a, x) => a + each * (5 - x), 0);
  const expect = (6 * M) / (100 * t * t);
  assert.ok(Math.abs(right - expect) / expect < 0.12, `σ ${right.toFixed(1)} vs ${expect.toFixed(1)}`);
});

test('triangle mesh: a cantilever matches beam theory', () => {
  const t = 6, L = 300, d = 40, F = 50;
  const s = planeStress(rectRegion(0, 0, L, d), t, ([u]) => u < 0.5, [{at: [L, d / 2], F: [0, -F]}], 4);
  assert.ok(s.ok);
  assert.ok(Math.abs(s.reactions[1] - F) < 1e-6 * F, `reaction ${s.reactions[1]}`);
  // Away from the clamp, the top fibre at x = 100 should carry 6F(L−x)/(t d²).
  const x = 100, expect = (6 * F * (L - x)) / (t * d * d);
  const got = Math.max(...s.pts.map((q, k) => (Math.abs(q[0] - x) < 2.1 && (q[1] < 0.1 || q[1] > d - 0.1) ? s.vm[k] : 0)));
  assert.ok(Math.abs(got - expect) / expect < 0.2, `σ ${got.toFixed(2)} vs ${expect.toFixed(2)}`);
});

const circle = (r: number, n = 72): Pt[] => Array.from({length: n}, (_, k) => [r * Math.cos((2 * Math.PI * k) / n), r * Math.sin((2 * Math.PI * k) / n)]);
const arch = (w: number, h: number): Pt[] => {
  const r = w / 2, pts: Pt[] = [[-r, 0], [r, 0], [r, h - r]];
  for (let k = 1; k < 24; k++) { const a = (Math.PI * k) / 24; pts.push([r * Math.cos(a), h - r + r * Math.sin(a)]); }
  pts.push([-r, h - r]);
  return pts;
};
const base: Inputs = {sheetW: 24, sheetH: 48, tMm: 6, kerfMm: 0.2, fitMm: 0, heightIn: 17, structure: 'parallel', seat: circle(7), leg: arch(9, 17)};

test('a whole stool solves in all three cases, quickly, with the seat weight reaching the legs', () => {
  const b = build(base, defaultLayout(base));
  const t0 = performance.now();
  const r = strength(b, {weightN: 1079});
  const ms = performance.now() - t0;
  assert.equal(r.cases.length, 3);
  for (const c of r.cases) { assert.ok(c.worst > 0); assert.ok(c.heats.length >= 3); }
  assert.ok(ms < 8000, `${ms.toFixed(0)} ms`);
  // A parallel stool pushed across its legs bends them sideways.
  const push = r.cases.find(c => c.id === 'push')!;
  assert.ok(push.hotspots.some(h => h.mode === 'sideways bending'));
  // Crossed: a push is in-plane for one of the two panes, so no sideways bending.
  const ci: Inputs = {...base, structure: 'crossed'};
  const rc = strength(build(ci, defaultLayout(ci)), {weightN: 1079, cases: ['push']});
  assert.ok(!rc.cases[0].hotspots.some(h => h.mode === 'sideways bending'));
});

