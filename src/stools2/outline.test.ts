import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {Pt} from './engine.js';
import {editingHandles, extendDraft, insertHandle, mirroredIndices, moveHandle} from './outline.js';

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
