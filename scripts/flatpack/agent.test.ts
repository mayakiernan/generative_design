import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {GOLDEN} from '../../src/flatpack/brief.js';
import type {Message, Transport, TurnResult} from '../../src/flatpack/loop.js';
import {RunManifest} from '../../src/flatpack/run.js';
import {handleStools} from './api.js';
import {createRun, rerunCandidate, runAgents} from './agent.js';
import {REPO} from './record.js';

const PEDESTAL = readFileSync(join(REPO, 'scripts/flatpack/fixtures/pedestal.mjs'), 'utf8');
let n = 0;
const use = (name: string, input: object) => ({type: 'tool_use', id: `t${++n}`, name, input});

/** A scripted designer: write the pedestal, size it, validate, look, finalize. */
const scripted: Transport = {
  async turn({messages}): Promise<TurnResult> {
    const k = messages.filter((m: Message) => m.role === 'assistant').length;
    const steps = [
      [use('write_build', {content: PEDESTAL})],
      [use('size', {})],
      [use('validate', {})],
      [use('render', {view: 'iso', shade: 'clay'})],
      [use('finalize', {summary: 'A stepped pedestal on a flat base.', relaxed: ['no sunburst on the uprights']})],
    ];
    return {content: steps[Math.min(k, steps.length - 1)], stop_reason: 'tool_use', usage: {input_tokens: 2000, output_tokens: 400}, model: 'claude-opus-5-5'};
  },
};

test('a scripted run of brief (a) finalizes from the command line, in its own candidate folder', {timeout: 600_000}, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'stools-run-'));
  try {
    const {manifest} = await createRun({brief: GOLDEN.artDecoLaser, candidates: 1, budget: {runUsd: 2}, dir});
    const states = await runAgents(dir, scripted);
    assert.equal(states[0].status, 'finalized', states[0].reason ?? '');
    assert.ok(states[0].valid);
    const out = join(dir, 'cand-1', 'out');
    for (const f of ['cut-sheet.svg', 'assembly.html', 'report.md', 'render-clay.png']) assert.ok(existsSync(join(out, f)), f);
    assert.match(readFileSync(join(out, 'report.md'), 'utf8'), /no sunburst on the uprights/);
    const events = readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
    assert.ok(events.every(e => e.runId === manifest.id && e.candidateId === 'cand-1'));
    assert.ok(events.some(e => e.type === 'validate' && e.ok && typeof e.signature === 'string'));
    // Re-running the candidate from run.json reproduces its config.
    const again = await rerunCandidate(dir, 'cand-1', join(dir, 'rerun'));
    assert.deepEqual(again.manifest.candidates[0], manifest.candidates[0]);
    // Same inputs (the hash itself covers the new run's id and time too, so it differs).
    assert.deepEqual([again.manifest.brief, again.manifest.criteria, again.manifest.budget], [manifest.brief, manifest.criteria, manifest.budget]);
    RunManifest.parse(JSON.parse(readFileSync(join(dir, 'rerun', 'run.json'), 'utf8')));
  } finally { rmSync(dir, {recursive: true, force: true}); }
});

test('the turn endpoint checks the conversation before it spends anything', async () => {
  const post = (body: object) => handleStools(new Request('http://localhost:4191/api/stools', {method: 'POST', body: JSON.stringify(body), headers: {'content-type': 'application/json', origin: 'http://localhost:4191', host: 'localhost:4191'}}), {deployed: false, apiKey: 'unused'});
  const base = {op: 'turn', brief: GOLDEN.artDecoLaser};
  assert.equal((await post({...base, messages: [{role: 'user', content: [{type: 'text', text: 'hi'}]}]})).status, 400, 'must start with the assistant');
  assert.equal((await post({...base, messages: [{role: 'assistant', content: [{type: 'text', text: 'x'}]}]})).status, 400, 'odd length');
  const long = Array.from({length: 120}, (_, i) => ({role: i % 2 ? 'user' : 'assistant', content: [{type: 'text', text: 'x'}]}));
  assert.equal((await post({...base, messages: long})).status, 400, 'turn cap');
  assert.equal((await post({...base, model: 'gpt-5', messages: []})).status, 400, 'only Claude models from the list');
});
