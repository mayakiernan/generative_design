/**
 * report.md for a finished stool: what was asked, what the checks found and on what numbers, how to build it, and
 * its physical limits in plain words.
 */
import {familyOf} from './families.js';
import {sheetWords, type Brief} from './brief.js';
import {STAGES} from './gates.js';
import type {Design} from './sdk.js';
import type {FlatReport} from './validate.js';

export function reportMarkdown(o: {brief: Brief; report: FlatReport; design: Design; steps: string[]; suggestions?: string[]}): string {
  const {brief, report: r, design: d} = o, m = d.machine, L: string[] = [];
  L.push(`# ${brief.title}`, '');
  L.push(`**Verdict:** ${r.ok ? `passes every check${r.estimated ? ' — an estimated pass: joint strengths are not calibrated yet' : ''}` : `does not pass (first failing stage: ${r.firstFailing})`}.`, '');
  L.push('## Brief', '');
  L.push(`- Sheet: one ${sheetWords(brief)}`);
  L.push(`- Machine: ${m.label}; sheet ${m.tMeasured ?? m.tNominal} mm${m.tMeasured ? ' (measured)' : ' (nominal, not measured)'}; calibration: ${m.calibration.file ?? 'none (UNCALIBRATED)'}`);
  if (r.fullSize) {
    const f = r.fullSize.size;
    L.push(`- Scale: a 1:4 test model of a ${Math.round(f.w)} × ${Math.round(f.d)} × ${Math.round(f.h)} mm stool cut from 1/2 in plywood on a CNC router. Strength and stability are that stool's; the sheet, cutting and assembly checks are the model's.`);
  }
  L.push(`- Load: ${brief.load.label}${r.fullSize ? ' (full size)' : ''}`);
  if (brief.family) L.push(`- Style family: ${familyOf(brief.family)?.name ?? brief.family}`);
  if (brief.familyRefs?.length) L.push(`- Priority references: ${brief.familyRefs.join(', ')}`);
  if (brief.vibe) L.push(`- ${brief.family ? 'Theme' : 'Style'}: ${brief.vibe}`);
  L.push('', '## Load cases', '', '```', r.loads, '```', '');
  L.push('## Checks', '', '| Stage | Check | Result | Margin | Calibrated |', '|---|---|---|---|---|');
  for (const st of STAGES) for (const g of r.gates.filter(x => x.stage === st)) {
    L.push(`| ${st} | ${g.name} | ${g.passed ? 'pass' : g.level === 'warn' ? (g.dependsOnStiffness ? 'fails only if joints are stiffer than estimated' : 'note') : 'FAIL'} | ${g.margin !== undefined && Number.isFinite(g.margin) ? `${g.margin.toFixed(2)}×` : ''} | ${g.calibrated ? 'yes' : 'no'} |`);
  }
  L.push('');
  const tight = [...r.joints].filter(j => Number.isFinite(j.margin)).sort((a, b) => a.margin - b.margin).slice(0, 5);
  if (tight.length) {
    L.push('## Tightest joints', '', '| Joint | Type | Critical | Demand | Capacity | Margin |', '|---|---|---|---|---|---|');
    for (const j of tight) L.push(`| ${j.between} | ${j.type} | ${j.critical} | ${j.demand[j.critical]?.toFixed(j.critical === 'hinge moment' ? 2 : 0)} | ${j.capacity[j.critical]?.toFixed(j.critical === 'hinge moment' ? 2 : 0)} | ${j.margin.toFixed(2)}× |`);
    L.push('');
  }
  const test = r.fullSize?.test;
  if (test) {
    L.push('## Testing the 1:4 model', '');
    const w = test.weakest, g = test.governs;
    if (w && (!g || g.key !== w.key)) L.push(`A plywood model cannot test this stool's weak point (${w.label}): it would need about ${w.modelLb === null ? '—' : w.modelLb.toFixed(0)} lb on the model, against ${test.fullLb.toFixed(0)} lb at full size, because 1/4 in plywood is far stronger than ${test.wood} across the grain. Check that part in ${test.wood} itself.`, '');
    if (g && test.testLb !== null) L.push(`Put ${test.testLb.toFixed(0)} lb on the seat centre through a ${Math.round(test.padMm)} mm pad: the model then uses as much of its strength (${g.label}) as the full-size ${test.wood} stool does at ${test.fullLb.toFixed(0)} lb.`, '');
    if (test.fullBreaks || test.modelBreaks) L.push(`Expected to break at the seat centre (mean strengths): full size ≈${test.fullBreaks?.lb.toFixed(0) ?? '—'} lb (${test.fullBreaks?.how ?? '—'}); model ≈${test.modelBreaks?.lb.toFixed(0) ?? '—'} lb (${test.modelBreaks?.how ?? '—'}).`, '');
    L.push(`| Check | Full size at ${test.fullLb.toFixed(0)} lb | Model weight |`, '|---|---|---|');
    for (const c of test.checks.slice(0, 15)) L.push(`| ${c.label} | ${Math.round(c.fullUtil * 100)}% | ${c.modelLb === null ? '—' : `${c.modelLb.toFixed(0)} lb`}${c.testable ? '' : ' (cannot test)'} |`);
    L.push('', `Shares of expected strength (clear ${test.wood}, USDA Wood Handbook Table 5-3a; birch plywood with an assumed 12% spread). Past half the full load a model weight is not a scale test. Largest departure from straight proportion over the load sweeps: ${(test.nonlinearity * 100).toFixed(1)}%. Not modelled: joint slack, crushing past the proportional limit, size effect.`, '');
  }
  L.push('## Build', '', ...o.steps.map((s, i) => `${i + 1}. ${s}`), '');
  if (r.nest) L.push(`Nests on the sheet using ${Math.round(r.nest.utilization * 100)}% of its usable area.`, '');
  if (o.suggestions?.length) L.push('## Suggested changes', '', ...o.suggestions.map(s => `- ${s}`), '');
  L.push('## Physical limits', '');
  const fails = r.gates.filter(g => !g.passed && g.level !== 'warn');
  if (fails.length) L.push(...fails.slice(0, 8).map(g => `- ${g.detail}`));
  L.push(
    `- Joint stiffness and strength are estimates (${r.estimated ? 'UNCALIBRATED' : 'calibrated'}); cut and test the coupon sheet before trusting a seated load.`,
    '- Friction, glue, screws and press-fit grip are not counted: a tab holds nothing against lifting except gravity.',
    '- Plates are treated as rigid between joints; joint forces act along each joint\'s line.',
  );
  for (const n of r.notes) L.push(`- ${n}`);
  return L.join('\n') + '\n';
}
