import {before, test} from 'node:test';
import assert from 'node:assert/strict';
import {ARCHETYPES} from './archetypes.js';
import {MACHINES} from './machine.js';
import {material} from './part.js';
import {area, convexPieces, initKernel, rectRegion, union, type Region} from './region.js';
import {buildDesign, type Kit} from './sdk.js';
import * as shape from './ornament.js';
import type {V2} from '../slots/math.js';

before(async () => { await initKernel(); });

const signed = (p: V2[]) => p.reduce((s, a, i) => { const b = p[(i + 1) % p.length]; return s + a[0] * b[1] - b[0] * a[1]; }, 0) / 2;
const isConvex = (p: V2[]) => p.every((b, i) => {
  const a = p[(i + p.length - 1) % p.length], c = p[(i + 1) % p.length];
  return (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]) >= -1e-7;
});

function checkPieces(r: Region) {
  const pieces = convexPieces(r);
  const total = pieces.reduce((s, q) => s + signed(q), 0);
  assert.ok(Math.abs(total - area(r)) < 1e-6 * Math.max(1, area(r)), `pieces keep the area (${total} vs ${area(r)})`);
  for (const q of pieces) { assert.ok(signed(q) > 0, 'pieces wind counter-clockwise'); assert.ok(isConvex(q), 'every piece is convex'); }
  return pieces;
}

test('convex pieces: a square with a hole', () => {
  const r: Region = [[[0, 0], [100, 0], [100, 100], [0, 100]], [[30, 30], [30, 70], [70, 70], [70, 30]]];
  const pieces = checkPieces(r);
  assert.equal(area(r), 8400);
  assert.ok(pieces.length >= 4 && pieces.length <= 8, `${pieces.length} pieces`);
});

test('convex pieces: concave outlines and ornament', () => {
  checkPieces([[[0, 0], [100, 0], [100, 30], [30, 30], [30, 100], [0, 100]]]);
  checkPieces(shape.difference(shape.roundedBox(300, 300, 50), shape.sunburst({r0: 30, r1: 120, rays: 16})));
  checkPieces(shape.stepped([[150, 100], [120, 80], [80, 60]]));
  checkPieces(shape.difference(rectRegion(-150, 0, 150, 300), shape.arch(0, 100, 80), shape.chevrons({cy: 180, w: 120, h: 60, count: 3, bar: 8})));
});

for (const [name, {build}] of Object.entries(ARCHETYPES)) for (const machine of Object.values(MACHINES)) {
  test(`${name} builds on ${machine.id} with no unresolved overlaps`, () => {
    const d = buildDesign(build, machine);
    const errors = d.issues.filter(i => i.level === 'error');
    assert.deepEqual(errors.map(e => e.text), [], 'no errors');
    assert.ok(d.joints.length >= 2, 'joined');
    for (const p of d.parts) assert.ok(area(material(p)) > 0, `${p.name} has material`);
    const lowest = d.issues.find(i => i.code === 'floor');
    assert.equal(lowest, undefined, 'stands on z = 0');
  });
}

test('trestle wedges drop in from above (gravity-locked)', () => {
  const d = buildDesign(ARCHETYPES.trestleTusk.build, MACHINES['laser-6.35']);
  const tusks = d.joints.filter(j => j.type === 'tusk-tenon');
  assert.equal(tusks.length, 2);
  for (const j of tusks) { assert.equal(j.gravityLocked, true); assert.deepEqual(j.wedgeInsertion, [0, 0, -1]); assert.ok(j.wedge !== undefined); }
  assert.equal(d.parts.filter(p => p.role === 'wedge').length, 2);
});

test('an upright tenon gets a sideways, friction-only wedge', () => {
  const d = buildDesign((fp: Kit) => {
    const post = fp.plate('post', {plane: 'yz', at: 0, outline: shape.rect(-60, 0, 60, 200), role: 'support'});
    const rail = fp.plate('rail', {plane: 'xz', at: 0, outline: shape.rect(-200, 60, fp.t / 2, 140), role: 'stretcher'});
    fp.tusk(rail, post);
  }, MACHINES['laser-6.35']);
  const j = d.joints.find(x => x.type === 'tusk-tenon')!;
  assert.equal(j.gravityLocked, false);
  assert.ok(d.issues.some(i => i.code === 'wedge-friction-only'));
});

test('arched feet: the cross-lap slits stop at the crossing, not the floor', () => {
  const d = buildDesign(ARCHETYPES.eggCrateStool.build, MACHINES['laser-6.35']);
  assert.ok(!d.issues.some(i => i.code === 'long-slit'), 'no long slit');
  const j = d.joints.find(x => x.type === 'cross-lap')!;
  assert.ok(j.span[0] > 50, `crossing starts above the arch (${j.span[0].toFixed(1)})`);
});

test('an overlap with no joint is a collision', () => {
  const d = buildDesign((fp: Kit) => {
    fp.plate('a', {plane: 'xz', at: 0, outline: shape.rect(-100, 0, 100, 200)});
    fp.plate('b', {plane: 'yz', at: 0, outline: shape.rect(-100, 0, 100, 200)});
  }, MACHINES['laser-6.35']);
  assert.ok(d.issues.some(i => i.code === 'overlap'));
});

test('params: overrides are clamped to the range, defaults outside it are refused', () => {
  const seen: number[] = [];
  buildDesign((fp: Kit) => { seen.push(fp.param('h', 300, {min: 200, max: 400})); }, MACHINES['laser-6.35'], {h: 900});
  assert.deepEqual(seen, [400]);
  assert.throws(() => buildDesign((fp: Kit) => { fp.param('h', 100, {min: 200, max: 400}); }, MACHINES['laser-6.35']));
});

test('copies: a quarter turn moves an xz plate into the yz plane', () => {
  const d = buildDesign((fp: Kit) => {
    const a = fp.plate('a', {plane: 'xz', at: 50, outline: shape.rect(10, 0, 110, 200), role: 'support', grain: 1});
    fp.copy(a, {turn: 90});
    fp.copy(a, {mirror: 'y'});
  }, MACHINES['laser-6.35']);
  const [, turned, mirrored] = d.parts;
  assert.equal(turned.normal, 'x'); assert.equal(turned.offset, -50); assert.equal(turned.grain, 1);
  assert.equal(mirrored.normal, 'y'); assert.equal(mirrored.offset, -50);
  assert.ok(Math.abs(area(material(turned)) - 100 * 200) < 1e-6);
});

test('union keeps separate pieces', () => {
  assert.equal(area(union(rectRegion(0, 0, 10, 10), rectRegion(20, 0, 30, 10))), 200);
});
