import {before, test} from 'node:test';
import assert from 'node:assert/strict';
import {selfCrosses, type Pt} from './engine.js';
import {area, initKernel, region} from '../flatpack/region.js';
import {editableOutline, editingHandles, extendDraft, insertHandle, mirroredIndices, moveHandle} from './outline.js';

test('curved outlines show sparse paired handles and retain the detailed contour during a drag', () => {
  const outline: Pt[] = Array.from({length: 96}, (_, i) => {
    const angle = i * Math.PI * 2 / 96;
    return [8 * Math.cos(angle), 5 * Math.sin(angle)];
  });
  const pairing = mirroredIndices(outline)!;
  const handles = editingHandles(outline, pairing, new Set());
  assert.ok(handles.length <= 24 && handles.length >= 4);
  assert.ok(handles.every(i => handles.includes(pairing[i])));
  const i = handles[0];
  const [x, y] = outline[i];
  const updated = moveHandle(outline, handles, i, [x + 1, y + 1], pairing);
  assert.equal(updated.length, outline.length);
  assert.ok(mirroredIndices(updated));
  assert.deepEqual(updated[i], [x + 1, y + 1]);
  assert.ok(updated.some((p, j) => !handles.includes(j) && p !== outline[j]));
});

test('a handle on the centre line stays on the axis', () => {
  const outline: Pt[] = [[0, 0], [3, 1], [3, 4], [0, 5], [-3, 4], [-3, 1]];
  const pairing = mirroredIndices(outline)!;
  const handles = editingHandles(outline, pairing, new Set());
  const moved = moveHandle(outline, handles, 0, [1, -1], pairing);
  assert.deepEqual(moved[0], [0, -1]);
  assert.ok(mirroredIndices(moved));
});

test('insertions mirror on opposite edges and on shared horizontal edges', () => {
  const outline: Pt[] = [[-3, 0], [3, 0], [3, 5], [-3, 5]];
  const pairing = mirroredIndices(outline)!;
  for (const [edge, point, count] of [[0, [1, 0], 6], [0, [0, 0], 5], [1, [3, 2], 6]] as [number, Pt, number][]) {
    const next = insertHandle(outline, edge, point, pairing);
    assert.equal(next.outline.length, count);
    assert.ok(mirroredIndices(next.outline));
    assert.ok(next.outline.includes(next.primary));
  }
});

test('a stroke from either endpoint extends a draft in the original point order', () => {
  const draft: Pt[] = [[2, 1], [4, 3]];
  const before: Pt[] = [[2, 1], [1, 2], [0, 3]];
  const after: Pt[] = [[4, 3], [4, 5], [2, 6]];
  assert.deepEqual(extendDraft([], 'end', draft), draft);
  assert.deepEqual(extendDraft(draft, 'start', before), [[0, 3], [1, 2], [2, 1], [4, 3]]);
  assert.deepEqual(extendDraft(draft, 'end', after), [[2, 1], [4, 3], [4, 5], [2, 6]]);
  assert.deepEqual(draft, [[2, 1], [4, 3]]);
});

test('a saved outline with a short edge accepts a drag elsewhere without a false crossing', () => {
  const saved: Pt[] = [[0, 0], [0.0002, 0], [1, 0], [1, 0.00002], [0.0001, 0.00002], [-1, 0.00002], [-1, -1]];
  const handles = saved.map((_, i) => i);
  const edited = moveHandle(saved, handles, 6, [-1.2, -1], null);
  assert.deepEqual(edited[6], [-1.2, -1]);
  assert.equal(selfCrosses(edited), false);
  const crossed = moveHandle(saved, handles, 6, [0.5, 1], null);
  assert.equal(selfCrosses(crossed), true);
});

before(async () => { await initKernel(); });

test('reopening a saved leg removes a doubled-back top edge before moving a handle', () => {
  const saved: Pt[] = [[-5, 0], [-5, 16], [0, 16], [-1, 16], [5, 16], [5, 0]];
  assert.equal(selfCrosses(saved), true);
  const editable = editableOutline(saved, []);
  assert.equal(selfCrosses(editable), false);
  assert.equal(area([editable]), area(region([saved])));
  const i = editable.findIndex(([x, y]) => x === -5 && y === 16);
  assert.ok(i >= 0);
  const moved = moveHandle(editable, editable.map((_, n) => n), i, [-5, 15], null);
  assert.equal(selfCrosses(moved), false);
  assert.deepEqual(moved[i], [-5, 15]);
});

test('a clipped top with a tiny stray loop reopens as one editable leg', () => {
  const saved: Pt[] = [[-5, 0], [5, 0], [5, 16], [1, 16], [0.99, 16.02], [0.98, 16], [1, 16], [-5, 16]];
  assert.ok(selfCrosses(saved));
  const editable = editableOutline(saved, []);
  assert.notEqual(editable, saved);
  assert.ok(!selfCrosses(editable));
  assert.ok(Math.abs(area([editable]) - 160) < 0.005);
  const split: Pt[] = [[-5, 0], [5, 16], [5, 0], [-5, 16]];
  assert.equal(editableOutline(split, []), split);
});
