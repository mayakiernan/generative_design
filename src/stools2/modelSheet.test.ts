import {before, test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {initKernel} from '../flatpack/region.js';
import {modelSheets} from './modelSheet.js';

before(async () => { await initKernel(); });

test('the four load-test stools nest at 1:4 on one 24 × 12 in sheet of 5.2 mm stock, each part named by its stool', () => {
  const ex = JSON.parse(readFileSync(new URL('../studio/stools2/examples.json', import.meta.url), 'utf8'));
  const titles = ['Original', '150 lb', '240 lb', '350 lb'];
  const r = modelSheets(ex.map((d: {inputs: never; layout: never}, i: number) => ({title: titles[i], inputs: d.inputs, layout: d.layout})), {k: 0.25, tMm: 5.2, sheetIn: [24, 12]});
  assert.equal(r.sheets.length, 1, 'one sheet');
  assert.deepEqual(r.unplaced, []);
  const s = r.sheets[0];
  assert.ok(Math.abs(s.w - 24 * 25.4) < 0.01 && Math.abs(s.h - 12 * 25.4) < 0.01, `sheet ${s.w} × ${s.h} mm`);
  // A seat and two legs per stool, every one engraved with its stool's name.
  assert.equal(s.labels.length, 12);
  for (const t of titles) assert.equal(s.labels.filter(l => l.text.startsWith(`${t} `)).length, 3, `${t}: ${s.labels.map(l => l.text).join(', ')}`);
  assert.ok(s.svg.includes('measured at 5.20 mm') && s.svg.includes('Slots are drawn 5.20 mm wide'), 'the file says the stock and slot width');
  assert.ok(s.dxf.includes('150 lb Leg A'), 'the DXF carries the new labels');
});
