import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DefectsProposal} from '../../src/flatpack/defects.js';
import {handleStools} from './api.js';
import type {Ask} from './vision.js';

const MAP = 'data:image/jpeg;base64,' + Buffer.from('not really a jpeg').toString('base64');
const call = (body: object, ask: Ask) => handleStools(new Request('http://localhost:4191/api/stools', {
  method: 'POST', body: JSON.stringify(body),
  headers: {'content-type': 'application/json', origin: 'http://localhost:4191', host: 'localhost:4191'},
}), {deployed: false, ask});
const answer = (a: unknown): Ask => async ({schema}) => ({parsed: schema.parse(a) as never, model: 'replay', usage: {input_tokens: 2000, output_tokens: 400}});
const request = {op: 'defects', map: MAP, sheet: {w: 24, h: 30}, candidates: [{id: 1, x: 3, y: 4, w: 0.5, h: 0.5, dark: true}, {id: 2, x: 10, y: 12, w: 4, h: 0.3, dark: false}]};

test('the defects op names the spots that were sent and clamps what it adds onto the sheet', async () => {
  const ask = answer({
    candidates: [
      {id: 1, defect: true, kind: 'hole', structural: true, note: 'drill hole, 3/8 in'},
      {id: 2, defect: false, kind: 'other', structural: false, note: 'grain'},
      {id: 7, defect: true, kind: 'crack', structural: true, note: 'not a box that was sent'},
      {id: 1, defect: true, kind: 'stain', structural: false, note: 'a second answer for #1'},
    ],
    missed: [
      {kind: 'metal', structural: true, x: 22, y: 28, w: 5, h: 5, note: 'staple near the corner, runs off the sheet'},
      {kind: 'stain', structural: false, x: 40, y: 40, w: 2, h: 2, note: 'entirely off the sheet'},
    ],
    summary: 'One drill hole and a staple.',
  });
  const res = await call(request, ask), out = await res.json();
  assert.equal(res.status, 200);
  assert.deepEqual(out.candidates.map((c: {id: number; kind: string}) => [c.id, c.kind]), [[1, 'hole'], [2, 'other']]);
  assert.equal(out.missed.length, 1);
  assert.deepEqual([out.missed[0].x, out.missed[0].y, out.missed[0].w, out.missed[0].h], [22, 28, 2, 2]);
  assert.ok(out.cost > 0);
});

test('the defects op turns away malformed requests before asking anyone', async () => {
  let asked = 0;
  const ask: Ask = async () => { asked++; throw new Error('should not be asked'); };
  for (const bad of [
    {...request, map: 'https://example.com/x.jpg'},
    {...request, sheet: {w: -1, h: 30}},
    {...request, candidates: Array.from({length: 41}, (_, k) => ({id: (k % 99) + 1, x: 0, y: 0, w: 1, h: 1, dark: false}))},
    {...request, candidates: [{id: 0, x: 0, y: 0, w: 1, h: 1, dark: false}]},
  ]) assert.equal((await call(bad, ask)).status, 400);
  assert.equal(asked, 0);
});

test('the schema the model answers in accepts an empty sheet', () => {
  DefectsProposal.parse({candidates: [], missed: [], summary: 'Clean.'});
});
