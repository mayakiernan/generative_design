import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {initialState} from '../src/flatpack/run.js';
import {evalPlan, judgeBrief} from './flatpack-eval.js';

test('the eval plan states the most it can spend; unknown briefs are refused', () => {
  const p = evalPlan({briefs: ['a', 'b', 'c'], candidates: 2, budget: 8, critic: true});
  assert.equal(p.maxSpend, 24);
  assert.match(p.typical, /critic/);
  assert.throws(() => evalPlan({briefs: ['z'], candidates: 1, budget: 8, critic: false}), /no golden brief/);
});

test('outcomes are judged by what each brief should do', () => {
  const done = {...initialState('cand-1'), status: 'finalized' as const}, failed = {...initialState('cand-2'), status: 'over-budget' as const};
  assert.equal(judgeBrief('a', [done, failed], 5).verdict, 'as expected');
  assert.equal(judgeBrief('a', [failed], 8).verdict, 'no passing stool');
  assert.equal(judgeBrief('c', [failed], 8).verdict, 'as expected', 'a seated adult on 1/4 in should not pass');
  assert.equal(judgeBrief('c', [done], 6).verdict, 'unexpected pass: check by hand');
});

test('without --yes the eval is a dry run that calls nothing', () => {
  const out = execFileSync(process.execPath, ['--import', 'tsx', 'scripts/flatpack-eval.ts', '--briefs', 'a', '--budget', '3'], {encoding: 'utf8', env: {...process.env, ANTHROPIC_API_KEY: ''}});
  assert.match(out, /at most \$3 per brief, \$3 in all/);
  assert.match(out, /Dry run: nothing was called/);
});
