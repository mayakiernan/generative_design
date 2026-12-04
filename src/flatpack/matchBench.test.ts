import {before, test} from 'node:test';
import assert from 'node:assert/strict';
import {feetOf, matchNotes, planMatch} from './match.js';
import {fitMatch} from './matchFit.js';
import {BENCH} from './matchBench.js';
import {initKernel} from './region.js';
import type {BuildFn} from './sdk.js';

before(async () => { await initKernel(); });
const load = async (source: string): Promise<BuildFn> => (await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`)).build;

/**
 * The bench: one hand-written trace per kind of stool. These pass now, and must keep passing as traced (the legs from
 * the trace, not a stock family). The rest (a T, a tripod and a pedestal under round tops) still end on their closest
 * miss: a top held at three points or one levers off its tabs under a load near its edge, since slots hold nothing
 * against lifting. They must still come back with a design and plain notes.
 */
const AS_TRACED = ['trestle', 'four-post', 'bench'];
const PASSES = [...AS_TRACED, 'five-leg'];

for (const c of BENCH) {
  test(`bench: ${c.name} (${c.note})`, async () => {
    const plan = planMatch(c.read, c.brief), fit = await fitMatch(plan, c.brief, load);
    const notes = matchNotes(c.read, plan, fit, c.brief);
    assert.ok(notes.matched.length + notes.changed.length > 0);
    assert.ok(fit.tried <= 90);
    if (PASSES.includes(c.name)) assert.ok(fit.ok, fit.log.join('\n'));
    if (AS_TRACED.includes(c.name)) {
      assert.equal(fit.params.layout, 'legs');
      assert.ok(fit.params.legs.every(l => l.from.length > 0), 'built from the traced legs');
      assert.equal(fit.feet ?? feetOf(fit.params), c.read.legs.length, 'one foot per traced leg');
    }
  });
}
