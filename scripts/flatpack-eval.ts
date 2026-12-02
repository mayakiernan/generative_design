// Live eval of the stool designer on the golden briefs, with costs:
//   npm run flatpack:eval                          dry run: the plan and the most it could spend; calls nothing
//   npm run flatpack:eval -- --yes [--briefs a,b,c] [--candidates 2] [--budget 10] [--critic]
// Each brief is one run (createRun / runAgents, as `npm run flatpack -- agent`), capped at --budget dollars. What a
// good outcome is depends on the brief: (a) and (b) should finish with a stool that passes its checks; (c), a seated
// adult on 1/4 in plywood from one 2 × 2 ft sheet, should end without a passing stool (the reference stools all fail
// calibrated plate checks), and a pass there is flagged for a person to look at, not counted as a win.
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {GOLDEN, type Brief} from '../src/flatpack/brief.js';
import type {CandidateState} from '../src/flatpack/run.js';
import {createRun, nodeTransport, runAgents} from './flatpack/agent.js';
import {askCalls} from './flatpack/critic-calls.js';
import {stoolsEnv} from './flatpack/env.js';
import {REPO} from './flatpack/record.js';
import {claudeAsk} from './flatpack/vision.js';

export const EVAL_BRIEFS: Record<string, {brief: Brief; expect: 'pass' | 'no-pass'; why: string}> = {
  a: {brief: GOLDEN.artDecoLaser, expect: 'pass', why: 'art deco, 15 lb, laser, 2 × 2 ft: the pedestal reference passes after sizing'},
  b: {brief: GOLDEN.artDecoCnc, expect: 'pass', why: 'the same on the CNC router at 1/2 in'},
  c: {brief: GOLDEN.seatedLaser, expect: 'no-pass', why: 'a seated adult on 1/4 in from one 2 × 2 ft sheet: every reference fails calibrated plate checks'},
};

export interface EvalPlan {briefs: string[]; candidates: number; budgetPerBrief: number; critic: boolean; maxSpend: number; typical: string}

/** What a run would do and the most it could spend (the budget caps are hard: the ledger stops before passing them). */
export function evalPlan(o: {briefs: string[]; candidates: number; budget: number; critic: boolean}): EvalPlan {
  for (const b of o.briefs) if (!EVAL_BRIEFS[b]) throw new Error(`no golden brief "${b}" (a, b or c)`);
  return {
    briefs: o.briefs, candidates: o.candidates, budgetPerBrief: o.budget, critic: o.critic, maxSpend: o.briefs.length * o.budget,
    typical: `a candidate usually finishes or stops in 15–40 turns at roughly $0.15–0.40 a turn (Opus 5.5, high effort), so about $3–10 each${o.critic ? ', plus about $0.5 per critic round and a few cents per pairwise comparison' : ''}`,
  };
}

export interface BriefOutcome {brief: string; expect: 'pass' | 'no-pass'; finalized: number; states: Pick<CandidateState, 'id' | 'status' | 'turn' | 'costUsd' | 'reason' | 'valid'>[]; spentUsd: number; verdict: 'as expected' | 'unexpected pass: check by hand' | 'no passing stool'}

/** Score one brief's run against what it should do. */
export function judgeBrief(key: string, states: CandidateState[], spentUsd: number): BriefOutcome {
  const e = EVAL_BRIEFS[key], finalized = states.filter(s => s.status === 'finalized').length;
  const verdict = e.expect === 'pass' ? (finalized ? 'as expected' : 'no passing stool') : finalized ? 'unexpected pass: check by hand' : 'as expected';
  return {brief: key, expect: e.expect, finalized, spentUsd, verdict, states: states.map(s => ({id: s.id, status: s.status, turn: s.turn, costUsd: s.costUsd, reason: s.reason, valid: s.valid}))};
}

async function main() {
  const args = process.argv.slice(2), flag = (n: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
  const plan = evalPlan({briefs: (flag('briefs') ?? 'a,b,c').split(','), candidates: Number(flag('candidates') ?? 1), budget: Number(flag('budget') ?? 10), critic: args.includes('--critic')});
  console.log(`Eval: briefs ${plan.briefs.join(', ')}; ${plan.candidates} candidate(s) each; at most $${plan.budgetPerBrief} per brief, $${plan.maxSpend} in all.`);
  console.log(`Typical: ${plan.typical}.`);
  for (const b of plan.briefs) console.log(`  (${b}) ${EVAL_BRIEFS[b].why}; expected: ${EVAL_BRIEFS[b].expect}`);
  if (plan.critic) console.log('Note: the critic reviews against frozen criteria, and the golden briefs have none, so it will not run here. To test it, write criteria with `npm run flatpack -- moodboard` and pass them to `npm run flatpack -- agent --criteria ... --critic`.');
  if (!args.includes('--yes')) { console.log('Dry run: nothing was called. Add --yes to run it and spend up to the amount above.'); return; }
  const key = stoolsEnv().ANTHROPIC_API_KEY;
  if (!key) throw new Error('no LOCAL_KEY or ANTHROPIC_API_KEY in the shell or .env.local');
  const dir = join(REPO, 'flatpack-runs', `eval-${new Date().toISOString().slice(0, 19).replace(/:/g, '-')}`);
  mkdirSync(dir, {recursive: true});
  const outcomes: BriefOutcome[] = [];
  for (const b of plan.briefs) {
    const {brief} = EVAL_BRIEFS[b];
    const run = await createRun({brief, candidates: plan.candidates, concurrency: Math.min(2, plan.candidates), budget: {runUsd: plan.budgetPerBrief, candidateUsd: plan.budgetPerBrief}, dir: join(dir, `brief-${b}`)});
    const states = await runAgents(run.dir, nodeTransport(key, brief, null), e => { if (e.type === 'status') console.log(`(${b}) ${e.candidateId}: ${e.status}${e.reason ? ` (${e.reason})` : ''}`); }, undefined, plan.critic ? {calls: askCalls(claudeAsk(key, {retries: 0, retryRefused: 3}))} : undefined);
    const spent = JSON.parse(readFileSync(join(run.dir, 'states.json'), 'utf8')).spentUsd as number;
    outcomes.push(judgeBrief(b, states, spent));
  }
  const total = outcomes.reduce((s, o) => s + o.spentUsd, 0);
  writeFileSync(join(dir, 'summary.json'), JSON.stringify({plan, outcomes, totalUsd: total}, null, 2) + '\n');
  writeFileSync(join(dir, 'summary.md'), ['# Stool eval', '', `Spent $${total.toFixed(2)} of at most $${plan.maxSpend}.`, '', '| Brief | Expected | Finished | Verdict | Spent |', '|---|---|---|---|---|', ...outcomes.map(o => `| ${o.brief} | ${o.expect} | ${o.finalized} of ${o.states.length} | ${o.verdict} | $${o.spentUsd.toFixed(2)} |`), ''].join('\n'));
  console.log(`Wrote ${dir}/summary.md: spent $${total.toFixed(2)}.`);
}

if (process.argv[1]?.endsWith('flatpack-eval.ts')) main().catch(e => { console.error(e instanceof Error ? e.message : e); process.exitCode = 1; });
