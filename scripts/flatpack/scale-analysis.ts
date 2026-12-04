// What weight on a 1:4 plywood model is fair for a full-size stool? Takes 1:4 models of the reference stools' kinds
// (src/flatpack/scale-fixtures.ts), builds each one's full-size stool ×4, and compares the two check by check (src/flatpack/scale.ts testPlan), first with the full
// size in plywood (which must recover the textbook shares: 1/8 for t × length, 1/4 for t², 1/2 for buckling), then in
// each hardwood. Also measures how far the engine's response departs from straight proportion to load.
//
//   npx tsx scripts/flatpack/scale-analysis.ts [--json out.json]
import {writeFileSync} from 'node:fs';
import {MODELS} from '../../src/flatpack/scale-fixtures.js';
import {IN, LBF, parseBrief, type Brief} from '../../src/flatpack/brief.js';
import {MACHINES, WOODS, plyMean, PLY, type MachineProfile, type WoodId} from '../../src/flatpack/machine.js';
import {initKernel} from '../../src/flatpack/region.js';
import {recordBuild, replayBuild} from '../../src/flatpack/replay.js';
import {centreLoad, checkUtils, crossing, scaleLog, scaledDesign, testPlan, MODEL_SCALE, type TestPlan} from '../../src/flatpack/scale.js';
import {buildDesign, type BuildFn, type Design} from '../../src/flatpack/sdk.js';
import {strength} from '../../src/flatpack/strength.js';

await initKernel();
const LB = 200, W = LB * LBF;
const laser = MACHINES['laser-6.35'] as MachineProfile, cnc = MACHINES['cnc-12.7'] as MachineProfile;

/** A 1:4 model: its log and design on the laser. */
function model(build: BuildFn) {
  const log = recordBuild(build, laser), d = buildDesign(replayBuild(log), laser);
  return {model: d, modelLog: log, problems: d.issues.filter(i => i.level === 'error').map(i => i.text)};
}

const modelBrief = (wood?: WoodId): Brief => parseBrief({title: 'analysis', sheet: {w: 48 * IN, h: 48 * IN}, machine: 'laser-6.35', scale: 4, ...(wood ? {fullWood: wood} : {}), load: {kind: 'object', N: W, label: `${LB} lb`}});

/** Mode family of a check, for the summary. */
const family = (key: string, label: string) => {
  if (key.startsWith('buckling|')) return 'buckling';
  if (key.startsWith('foot|')) return 'foot bearing';
  if (key.startsWith('plate|')) return `plate ${key.split('|')[2]}`;
  return key.split('|')[3];
};

/** Plywood to plywood: the same comparison with the full size in birch ply (mean values), to check the method. */
function plywoodShares(model: Design, modelLog: ReturnType<typeof recordBuild>) {
  const meanFull = {...cnc, material: plyMean(PLY['12'])}, meanModel = {...laser, material: plyMean(PLY['6.5'])};
  const full = scaledDesign(modelLog, model, MODEL_SCALE, meanFull).design!, mod = buildDesign(replayBuild(modelLog), meanModel);
  const fu = checkUtils(strength(full, centreLoad(W, 50), {envelope: false}), true);
  const loads = [1 / 32, 1 / 16, 1 / 8, 1 / 4, 1 / 2, 1].map(s => s * W), curves = loads.map(N => checkUtils(strength(mod, centreLoad(N, 12.5), {envelope: false}), true));
  const out: {family: string; share: number}[] = [];
  for (const [key, {util, label}] of fu) {
    if (util < 1e-3) continue;
    const ys = curves.map(c => c.get(key)?.util ?? 0), N = crossing(loads, ys, util);
    if (N !== null) out.push({family: family(key, label), share: N / W});
  }
  return out;
}

const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor((s.length - 1) / 2)] : NaN; };
const range = (xs: number[]) => (xs.length ? `${(1 / Math.max(...xs)).toFixed(1)}–${(1 / Math.min(...xs)).toFixed(1)}` : '—');

const report: Record<string, unknown> = {};
const pairs = Object.entries(MODELS).map(([name, b]) => ({name, ...model(b)}));
console.log('1:4 models:');
for (const p of pairs) console.log(`  ${p.name}: ${p.problems.length ? `does not build (${p.problems.slice(0, 2).join('; ')})` : 'builds'}`);
const ok = pairs.filter(p => !p.problems.length);

// 1. Plywood to plywood: must recover 1/8, 1/4, 1/2.
const ply: Record<string, number[]> = {};
for (const p of ok) for (const {family: f, share} of plywoodShares(p.model, p.modelLog)) (ply[f] ??= []).push(share);
console.log('\n1. Full size in 1/2 in birch plywood: fair model weight ÷ full load, by way of failing (divisor: median, range)');
for (const [f, xs] of Object.entries(ply).sort()) console.log(`  ${f.padEnd(22)} ÷${(1 / median(xs)).toFixed(1)}  (${range(xs)}, ${xs.length} checks)`);
report.plywood = ply;

// 2. Full size in each hardwood.
const woods = Object.keys(WOODS) as WoodId[];
const byWood: Record<string, {stool: string; plan: TestPlan}[]> = {};
for (const w of woods) byWood[w] = [];
for (const w of woods) for (const p of ok) byWood[w].push({stool: p.name, plan: testPlan(p.modelLog, p.model, modelBrief(w))});
console.log(`\n2. Full size in 1/2 in solid hardwood, ${LB} lb at the seat centre (object pad), mean strengths`);
for (const w of woods) {
  console.log(`\n  ${WOODS[w].label}`);
  const fam: Record<string, number[]> = {};
  for (const {stool, plan} of byWood[w]) {
    for (const c of plan.checks) if (c.share !== null) (fam[family(c.key, c.label)] ??= []).push(c.share);
    const wk = plan.weakest;
    console.log(`    ${stool.padEnd(10)} weakest ${wk?.label ?? '—'} ${wk ? Math.round(wk.fullUtil * 100) : '—'}% → model ${wk?.modelLb?.toFixed(0) ?? '—'} lb${wk?.testable ? '' : ' (cannot test)'}; test ${plan.testLb === null ? '—' : `${plan.testLb.toFixed(0)} lb`} for ${plan.governs?.label ?? '—'}; full size breaks ≈${plan.fullBreaks ? plan.fullBreaks.lb.toFixed(0) : '—'} lb by ${plan.fullBreaks?.how ?? '—'}; model breaks ≈${plan.modelBreaks ? plan.modelBreaks.lb.toFixed(0) : '—'} lb by ${plan.modelBreaks?.how ?? '—'}; untestable ${plan.untestable.length}; nonlinearity ${(plan.nonlinearity * 100).toFixed(1)}%`);
  }
  for (const [f, xs] of Object.entries(fam).sort()) console.log(`    ${f.padEnd(22)} ÷${(1 / median(xs)).toFixed(1)}  (${range(xs)}, ${xs.length} checks)`);
}
report.hardwood = byWood;

const out = process.argv.indexOf('--json');
if (out > 0) writeFileSync(process.argv[out + 1], JSON.stringify(report, null, 1));
