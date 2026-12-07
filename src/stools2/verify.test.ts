import {before, test} from 'node:test';
import assert from 'node:assert/strict';
import {area, initKernel} from '../flatpack/region.js';
import {drawnRegion, edgeLength, flatEdges, IN, MIN_CONTACT_IN, prepareDrawnPanel, type Pt} from './engine.js';
import {GROUND_ZONE_IN, TOP_LOOK_IN, verifyLeg} from './verify.js';

before(async () => { await initKernel(); });

const under = 16.25;
/** A flared skirt whose bottom is a shallow V that floats above the floor, its flat top short of the line. */
const skirt = (): Pt[] => {
  const pts: Pt[] = [[-1.8, 15.6], [1.8, 15.6], [2.4, 11.4], [4.4, 7.2], [5.2, 3.7], [5.1, 2.6]];
  for (let x = 5; x >= -5; x -= 0.5) pts.push([x, 0.65 + 0.18 * Math.abs(x)]);
  pts.push([-5.1, 2.6], [-5.2, 3.7], [-4.4, 7.2], [-2.4, 11.4]);
  return pts;
};
/** A slab with a shallow dome on top, short of the line. */
const dome = (top = 15.6): Pt[] => {
  const pts: Pt[] = [[-5, 0], [5, 0], [5, top - 1.1]];
  for (let x = 5; x >= -5; x -= 0.25) pts.push([x, top - 1.1 + 1.1 * (1 - (x / 5) ** 2)]);
  pts.push([-5, top - 1.1]);
  return pts;
};
/** Flat bearing length (inches) along height y of the drawing. */
const bear = (pts: Pt[], y: number) => edgeLength(flatEdges(drawnRegion(pts, IN)!, y * IN)) / IN;
const ys = (pts: Pt[]) => pts.map(p => p[1]);
const halfWidth = (pts: Pt[]) => Math.max(...pts.map(p => Math.abs(p[0])));

test('verify stands a floating leg on the floor, flattens its feet, and scales its height to the seat line', () => {
  const v = verifyLeg(skirt(), [], under)!;
  assert.ok(Math.abs(Math.min(...ys(v.outline))) < 0.01 && Math.abs(Math.max(...ys(v.outline)) - under) < 0.01);
  assert.ok(bear(v.outline, 0) >= MIN_CONTACT_IN - 0.02, `feet ${bear(v.outline, 0)}`);
  assert.ok(v.changes.some(c => /Cut the feet flat/.test(c)) && v.changes.some(c => /Stretched the height/.test(c)), v.changes.join(' / '));
  // Width never changes; nothing is added; the narrow flat top is left (no cut worth making) and flagged.
  assert.ok(Math.abs(halfWidth(v.outline) - halfWidth(skirt())) < 0.01);
  assert.equal(area(v.added), 0);
  assert.ok(!v.changes.some(c => /Cut the top/.test(c)));
  // Its 3.6 in flat top meets the 3 in target (seat tabs count as edge connection).
  assert.deepEqual(v.warnings, []);
});

test('verify leaves a leg that already stands and seats untouched', () => {
  const slab: Pt[] = [[-5, 0], [5, 0], [5, under], [-5, under]];
  const v = verifyLeg(slab, [], under)!;
  assert.deepEqual(v.changes, []);
  assert.equal(v.scale, 1);
  assert.ok(area(v.removed) < 1e-6);
});

test('verify cuts a rounded top flat within 1/4 in and scales the rest, keeping its look', () => {
  const v = verifyLeg(dome(), [], under)!;
  assert.ok(v.changes.some(c => /Cut the top flat 0\.[0-2]\d? in down/.test(c)), v.changes.join(' / '));
  assert.ok(bear(v.outline, under) >= MIN_CONTACT_IN - 0.02, `top ${bear(v.outline, under)}`);
  assert.ok(Math.abs(Math.max(...ys(v.outline)) - under) < 0.01 && Math.abs(Math.min(...ys(v.outline))) < 0.01);
  assert.ok(v.scale > 1 && v.scale < 1.06, `scale ${v.scale}`);
  assert.ok(Math.abs(halfWidth(v.outline) - 5) < 0.01);
  // Only the dome's cap came off: a sliver no deeper than 1/4 in.
  const removed = v.removed.flat().map(p => p[1]);
  assert.ok(removed.every(y => y >= under - 0.01 && y <= under + TOP_LOOK_IN * v.scale + 0.01));
  assert.deepEqual(v.warnings, []);
  // Too tall works the same way, shortening it.
  const tall = verifyLeg(dome(17.4), [], under)!;
  assert.ok(tall.changes.some(c => /Shortened the height/.test(c)) && Math.abs(Math.max(...ys(tall.outline)) - under) < 0.01);
});

test('verify flags a narrow top instead of widening it', () => {
  const spike: Pt[] = [[-5, 0], [5, 0], [1, under], [-1, under]];
  const v = verifyLeg(spike, [], under)!;
  assert.ok(v.warnings.some(w => /Widen the top/.test(w)));
  assert.ok(bear(v.outline, under) < 2.2);
  assert.equal(area(v.added), 0);
});

test('verifying twice changes nothing, and the engine cuts exactly the verified leg', () => {
  for (const pts of [skirt(), dome(), dome(17.4)]) {
    const v = verifyLeg(pts, [], under)!;
    const again = verifyLeg(v.outline, v.holes, under)!;
    assert.deepEqual(again.changes, [], again.changes.join(' / '));
    const p = prepareDrawnPanel(v.outline, under * IN, 1, v.holes)!;
    assert.ok(Math.abs(p.scale - 1) < 0.002 && p.cropped < 0.001, `engine scale ${p.scale}, cropped ${p.cropped}`);
  }
  assert.equal(GROUND_ZONE_IN, 1.5);
});
