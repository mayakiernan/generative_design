// Stool harness from the terminal:
//   npm run flatpack -- init [--brief a|b|c|file.json] [--from pedestal|file.mjs] [--title "..."]
//   npm run flatpack -- validate|size|suggest|finalize <run>
//   npm run flatpack -- render <run> [--shade clay|plywood|parts|normals] [--view iso|front|side|top] [--explode mm]
//   npm run flatpack -- moodboard <run> <moodboard.json>   (calls Claude: motifs, synthesis, criteria)
//   npm run flatpack -- agent [--brief a|b|c|brief.json] [--criteria criteria.json] [--candidates N] [--concurrency K]
//                             [--budget USD] [--candidate-budget USD] [--directions] [--critic [--moodboard bundle.json]]
//                             (calls Claude: designs stools; --directions plans one per candidate; --critic reviews
//                             each finalize and ranks the finished ones)
//   npm run flatpack -- rerun <run folder> <candidate id>                      (one candidate again, same config)
//   npm run flatpack -- coupons [--machine laser-6.35|cnc-12.7] [--out dir]    (test cuts and calibration template)
//   A filled calibration goes in the brief JSON as "calibration": {...}.
//   npm run flatpack -- list
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {GOLDEN, parseBrief, type BriefInput} from '../src/flatpack/brief.js';
import {FrozenCriteria} from '../src/flatpack/criteria.js';
import {MoodBundle} from '../src/flatpack/moodboard.js';
import {createRun, nodeTransport, rerunCandidate, runAgents} from './flatpack/agent.js';
import {stoolsEnv} from './flatpack/env.js';
import {readBundleIntoRun} from './flatpack/moodboard-run.js';
import {createRecord, findRecord, listRecords, REPO, RUNS_DIR} from './flatpack/record.js';
import {couponFiles} from '../src/flatpack/coupon.js';
import {MACHINES} from '../src/flatpack/machine.js';
import {initKernel} from '../src/flatpack/region.js';
import {judged} from './flatpack/run.js';
import {claudeAsk} from './flatpack/vision.js';
import {askCalls, askDirections} from './flatpack/critic-calls.js';
import {cropsFromBundle} from './flatpack/moodboard-run.js';
import {runpodVision} from './flatpack/runpod.js';

const [cmd, ...rest] = process.argv.slice(2);
const flag = (name: string) => { const i = rest.indexOf(`--${name}`); return i >= 0 ? rest[i + 1] : undefined; };
const positional = rest.filter((a, i) => !a.startsWith('--') && !(i > 0 && rest[i - 1].startsWith('--')));
const BRIEFS: Record<string, BriefInput> = {a: GOLDEN.artDecoLaser, b: GOLDEN.artDecoCnc, c: GOLDEN.seatedLaser};

async function main() {
  if (cmd === 'list') { for (const m of listRecords()) console.log(`${m.id}  ${m.status}${m.finalized ? ' · finalized' : ''}  ${m.title}`); return; }
  if (cmd === 'init') {
    const b = flag('brief') ?? 'a', brief = BRIEFS[b] ?? JSON.parse(readFileSync(resolve(b), 'utf8'));
    const from = flag('from') ?? 'pedestal', file = existsSync(resolve(from)) ? resolve(from) : join(REPO, 'scripts/flatpack/fixtures', `${from}.mjs`);
    const rec = createRecord({brief, source: readFileSync(file, 'utf8'), title: flag('title'), from});
    console.log(rec.dir);
    return;
  }
  if (cmd === 'coupons') {
    await initKernel();
    const m = MACHINES[(flag('machine') ?? 'laser-6.35') as 'laser-6.35' | 'cnc-12.7'];
    if (!m) throw new Error('--machine laser-6.35 or cnc-12.7');
    const f = couponFiles(m), out = resolve(flag('out') ?? join(RUNS_DIR, `coupons-${m.id}`));
    mkdirSync(out, {recursive: true});
    writeFileSync(join(out, 'coupons.svg'), f.svg);
    writeFileSync(join(out, 'coupons.dxf'), f.dxf);
    writeFileSync(join(out, 'calibration-template.json'), JSON.stringify(f.template, null, 2) + '\n');
    writeFileSync(join(out, 'coupons.md'), `# Test cuts: ${m.label}\n\n${f.notes.map(n => `- ${n}`).join('\n')}\n`);
    console.log(`${f.specimens.length} specimens${f.fits ? '' : ' (DO NOT all fit the sheet)'}; wrote coupons.svg, coupons.dxf, coupons.md and calibration-template.json to ${out}`);
    return;
  }
  if (cmd === 'agent' || cmd === 'rerun') {
    let planCost = 0;
    const key = stoolsEnv().ANTHROPIC_API_KEY;
    if (!key) throw new Error('no LOCAL_KEY or ANTHROPIC_API_KEY in the shell or .env.local');
    const made = cmd === 'rerun'
      ? await rerunCandidate(resolve(positional[0] ?? ''), positional[1] ?? 'cand-1')
      : await (async () => {
        const b = flag('brief') ?? 'a', brief = parseBrief(BRIEFS[b] ?? JSON.parse(readFileSync(resolve(b), 'utf8')));
        const criteria = flag('criteria') ? FrozenCriteria.parse(JSON.parse(readFileSync(resolve(flag('criteria')!), 'utf8'))) : null;
        const n = Number(flag('candidates') ?? 1);
        let directions;
        if (rest.includes('--directions') && n > 1) {
          const d = await askDirections(claudeAsk(key, {retries: 0, retryRefused: 3}), {title: brief.title, vibe: brief.vibe, load: {label: brief.load.label}}, brief.motifs, null, criteria?.criteria ?? null, n);
          directions = d.directions;
          for (const x of d.directions) console.log(`direction: ${x.concept} [${x.motifIds.join(', ')}]`);
          console.log(`directions: ${d.cost.toFixed(2)} USD`);
          planCost = d.cost;
        }
        const moodboard = flag('moodboard') ? MoodBundle.parse(JSON.parse(readFileSync(resolve(flag('moodboard')!), 'utf8'))).moodboard : null;
        return createRun({brief, criteria, moodboard, candidates: n, directions, concurrency: Number(flag('concurrency') ?? 1), budget: {runUsd: Number(flag('budget') ?? 10), candidateUsd: Number(flag('candidate-budget') ?? flag('budget') ?? 10)}});
      })();
    console.log(`run ${made.dir}: ${made.manifest.candidates.length} candidate(s), budget $${made.manifest.budget.runUsd}`);
    const stop = new AbortController();
    process.once('SIGINT', () => { console.log('stopping…'); stop.abort(); });
    const states = await runAgents(made.dir, nodeTransport(key, made.manifest.brief, made.manifest.criteria), e => {
      if (e.type === 'status' || e.type === 'tool' || e.type === 'turn' || e.type === 'done') console.log(`[${e.candidateId}] ${e.type === 'status' ? `${e.status}${e.reason ? `: ${e.reason}` : ''}` : e.type === 'tool' ? e.name : e.type === 'turn' ? `turn ${e.turn}, $${e.costUsd.toFixed(2)}` : `done: ${e.summary}`}`);
      if (e.type === 'validate') console.log(`[${e.candidateId}] validate: ${e.ok ? 'VALID' : 'fails'} (score ${e.score.toFixed(2)})`);
      if (e.type === 'review') console.log(`[${e.candidateId}] critic, round ${e.round}: ${e.report.verdicts.filter(v => v.verdict === 'met').length} of ${e.report.verdicts.length} met${e.feedback ? '; sent back with feedback' : ''}`);
      if (e.type === 'review-failed') console.log(`[${e.candidateId}] critic, round ${e.round}: could not review (${e.error})`);
    }, stop.signal, rest.includes('--critic') ? {calls: askCalls(claudeAsk(key, {retries: 0, retryRefused: 3})), crops: flag('moodboard') ? await cropsFromBundle(readFileSync(resolve(flag('moodboard')!), 'utf8')) : {}, vision: runpodVision({apiKey: stoolsEnv().RUNPOD_API_KEY, endpoint: stoolsEnv().STOOLS_VISION_ENDPOINT})} : undefined, planCost);
    for (const s of states) console.log(`${s.id}: ${s.status}${s.reason ? ` (${s.reason})` : ''}, ${s.turn} turns, $${s.costUsd.toFixed(2)}`);
    return;
  }
  const ref = positional[0];
  if (!ref) throw new Error('which run? (npm run flatpack -- list)');
  const rec = findRecord(ref);
  if (cmd === 'moodboard') {
    const file = positional[1];
    if (!file) throw new Error('which moodboard bundle? (save one from the Stools page)');
    const key = stoolsEnv().ANTHROPIC_API_KEY;
    if (!key) throw new Error('no LOCAL_KEY or ANTHROPIC_API_KEY in the shell or .env.local');
    const out = await readBundleIntoRun(rec, readFileSync(resolve(file), 'utf8'), claudeAsk(key), s => console.log(s));
    console.log(`${out.motifs.length} motifs and ${out.criteria} criteria written to ${rec.dir} (Claude: ${out.cost.toFixed(2)} USD)`);
    return;
  }
  // A record made by `init` is judged against its own brief.json; agent runs use the run manifest's (agent.ts).
  const j = judged(rec, rec.brief());
  if (cmd === 'validate') { const r = await j.validate(); if (r.stdout) console.log(`[build.mjs output]\n${r.stdout}`); console.log(r.text); return; }
  if (cmd === 'size') { const r = await j.size(); console.log(r.text); return; }
  if (cmd === 'suggest') { console.log((await j.suggest()).text); return; }
  if (cmd === 'render') { const r = await j.render({shade: flag('shade'), view: flag('view'), explode: flag('explode') ? Number(flag('explode')) : undefined}); if (r.ok) console.log(r.path); else { console.error(r.error); process.exitCode = 1; } return; }
  if (cmd === 'finalize') { const r = await j.finalize(); if (r.ok) console.log(`wrote ${r.files?.join(', ')} to ${rec.outDir}`); else { console.error(r.error); process.exitCode = 1; } return; }
  throw new Error(`unknown command ${cmd}`);
}
main().catch(e => { console.error(e instanceof Error ? e.message : e); process.exitCode = 1; });
