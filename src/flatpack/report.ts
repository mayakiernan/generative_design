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
  L.push(`- Load: ${brief.load.label}`);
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
