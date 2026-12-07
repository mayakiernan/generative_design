import {test} from 'node:test';
import assert from 'node:assert/strict';
import {handleStools} from './api.js';
import type {Ask} from './vision.js';

const PICTURE = 'data:image/jpeg;base64,' + Buffer.from('not really a jpeg').toString('base64');
const call = (body: object, ask: Ask) => handleStools(new Request('http://localhost:4193/api/stools', {
  method: 'POST', body: JSON.stringify(body),
  headers: {'content-type': 'application/json', origin: 'http://localhost:4193', host: 'localhost:4193'},
}), {deployed: false, ask});
const answer = (a: unknown): Ask => async ({schema}) => ({parsed: schema.parse(a) as never, model: 'replay', usage: {input_tokens: 3000, output_tokens: 2000}});

const READ = {
  isStool: true,
  top: {outline: Array.from({length: 12}, (_, i) => ({x: 0.5 * Math.cos((i / 12) * 2 * Math.PI), y: 0.3 * Math.sin((i / 12) * 2 * Math.PI)})), thickness: 0.06, edge: 'rounded', note: 'oval'},
  stance: 'parallel',
  legs: [
    {kind: 'slab', x: -0.25, y: 0, angle: 85, outline: [{u: -0.15, v: 0}, {u: 0.15, v: 0}, {u: 0.15, v: 1}, {u: -0.15, v: 1}], note: 'one'},
    {kind: 'slab', x: 0.25, y: 0, angle: 95, outline: [{u: -0.15, v: 0}, {u: 0.15, v: 0}, {u: 0.15, v: 1}, {u: -0.15, v: 1}], note: 'two'},
    {kind: 'post', x: 0, y: 0, angle: 0, outline: [{u: 0, v: 0}, {u: 0.001, v: 0.2}, {u: 0, v: 0.2}], note: 'not a leg'},
  ],
  proportions: {height: 1.1, heightMm: 460, use: 'stool'},
  material: {wood: 'oak', finish: '', color: '#AA7744'},
  features: ['  a   stretcher '], summary: 'An oval stool on two slabs.',
};

test('the match op traces the picture and cleans what comes back', async () => {
  const res = await call({op: 'match', picture: PICTURE}, answer(READ)), out = await res.json();
  assert.equal(res.status, 200);
  assert.equal(out.read.legs.length, 2, 'a leg with no real shape is dropped');
  assert.equal(out.read.material.color, '#aa7744');
  assert.deepEqual(out.read.features, ['a stretcher']);
  const xs = out.read.top.outline.map((q: [number, number]) => q[0]);
  assert.ok(Math.abs(Math.max(...xs) - 0.5) < 1e-9);
  assert.ok(out.cost > 0);
});

test('the match op turns away malformed requests before asking anyone', async () => {
  let asked = 0;
  const ask: Ask = async () => { asked++; throw new Error('should not be asked'); };
  for (const bad of [{op: 'match'}, {op: 'match', picture: 'https://example.com/stool.jpg'}, {op: 'match', picture: 'data:image/gif;base64,AAAA'}]) {
    const res = await call(bad, ask);
    assert.equal(res.status, 400);
  }
  assert.equal(asked, 0);
});
