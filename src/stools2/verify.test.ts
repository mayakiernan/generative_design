import {before, test} from 'node:test';
import assert from 'node:assert/strict';
import {area, initKernel, intersect, rectRegion} from '../flatpack/region.js';
import {drawnRegion, edgeLength, flatEdges, IN, MIN_CONTACT_IN, MIN_WOOD_IN, type Pt} from './engine.js';
import {GROUND_ZONE_IN, SEAT_ZONE_IN, verifyLeg} from './verify.js';

before(async () => { await initKernel(); });

const under = 16.25;
/** Like the screenshot: a flared skirt whose bottom is a shallow V that floats above the floor, top short of the line. */
const skirt = (): Pt[] => {
  const pts: Pt[] = [[-1.8, 15.6], [1.8, 15.6], [2.4, 11.4], [4.4, 7.2], [5.2, 3.7], [5.1, 2.6]];
  for (let x = 5; x >= -5; x -= 0.5) pts.push([x, 0.65 + 0.18 * Math.abs(x)]);
  pts.push([-5.1, 2.6], [-5.2, 3.7], [-4.4, 7.2], [-2.4, 11.4]);
  return pts;
};
/** Flat bearing length (inches) along height y of the drawing. */
const bear = (pts: Pt[], y: number) => edgeLength(flatEdges(drawnRegion(pts, IN)!, y * IN)) / IN;

test('verify flattens the feet inside the ground zone and seats the top, leaving the middle as drawn', () => {
  const v = verifyLeg(skirt(), [], under)!;
  assert.ok(v.changes.length >= 2, v.changes.join(' / '));
  assert.ok(v.warnings.every(w => /below the top-of-legs line/.test(w)), v.warnings.join(' / '));
  assert.ok(bear(v.outline, 0) >= MIN_CONTACT_IN - 0.02, `feet ${bear(v.outline, 0)}`);
  assert.ok(bear(v.outline, under) >= MIN_CONTACT_IN + MIN_WOOD_IN - 0.02, `top ${bear(v.outline, under)}`);
  const ys = v.outline.map(p => p[1]);
  assert.ok(Math.abs(Math.min(...ys)) < 0.01 && Math.abs(Math.max(...ys) - under) < 0.01);
  // Everything removed is inside the ground zone (after moving the leg down) or the seat zone.
  const removed = v.removed.flat().map(p => p[1]);
  assert.ok(removed.every(y => y <= 0.01 || y >= under - SEAT_ZONE_IN - 0.01), 'only the cut feet (now below the floor) and the seat zone changed');
  assert.ok(v.added.flat().every(p => p[1] >= under - SEAT_ZONE_IN - 2), 'nothing added below the seat zone but the top extension');
  // The flare in the middle keeps its shape (only moved down): its width at mid height is unchanged.
  const mid = (pts: Pt[], y: number) => { const r = drawnRegion(pts, IN)!; const s = intersect(r, rectRegion(-1e4, y * IN - 0.5, 1e4, y * IN + 0.5)); return area(s); };
  const drop = 0.65 + 0.0; // the lowest point of the drawing
  assert.ok(Math.abs(mid(v.outline, 7.2 - drop - (v.changes.some(c => /Cut the feet/.test(c)) ? Number(/Cut the feet flat ([\d.]+)/.exec(v.changes.join(' '))?.[1] ?? 0) : 0)) - mid(skirt(), 7.2)) / mid(skirt(), 7.2) < 0.02);
});

test('verify leaves a leg that already stands and seats untouched', () => {
  const slab: Pt[] = [[-5, 0], [5, 0], [5, under], [-5, under]];
  const v = verifyLeg(slab, [], under)!;
  assert.deepEqual(v.changes, []);
  assert.ok(area(v.added) + area(v.removed) < 1e-6);
});

test('verify widens a narrow top only inside the seat zone', () => {
  const spike: Pt[] = [[-5, 0], [5, 0], [1, under], [-1, under]];
  const v = verifyLeg(spike, [], under)!;
  assert.ok(bear(v.outline, under) >= MIN_CONTACT_IN + MIN_WOOD_IN - 0.02);
  assert.ok(v.added.flat().every(p => p[1] >= under - SEAT_ZONE_IN - 0.6), 'additions stay in the seat zone');
});
