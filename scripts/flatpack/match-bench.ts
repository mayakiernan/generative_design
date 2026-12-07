// Run Match on the bench of stool kinds (and jittered copies) and print what it built:
//   node --import tsx scripts/flatpack/match-bench.ts [--jitter]
// No API calls: the bench traces are written by hand (src/flatpack/matchBench.ts).
import {initKernel} from '../../src/flatpack/region.js';
import {feetOf, planMatch} from '../../src/flatpack/match.js';
import {fitMatch} from '../../src/flatpack/matchFit.js';
import {BENCH, jitter} from '../../src/flatpack/matchBench.js';

await initKernel();
const load = async (src: string) => (await import(`data:text/javascript;base64,${Buffer.from(src).toString('base64')}`)).build;
const cases = BENCH.flatMap(b => (process.argv.includes('--jitter') ? [b, ...[1, 2].map(k => ({...b, name: `${b.name}~${k}`, read: jitter(b.read, 7 * k + b.name.length)}))] : [b]));
console.log('case            pass  built as                                            feet (read)  planes   size mm         tries  s');
for (const c of cases) {
  const t0 = Date.now(), plan = planMatch(c.read, c.brief), fit = await fitMatch(plan, c.brief, load);
  const p = fit.params, planes = p.layout === 'legs' ? p.legs.map(l => (l.plane === 'yz' ? '|' : '-')).join('') : p.layout;
  const size = fit.size ? `${Math.round(fit.size.w)}×${Math.round(fit.size.d)}×${Math.round(fit.size.h)}` : '';
  console.log(`${c.name.padEnd(15)} ${fit.ok ? 'yes ' : 'NO  '}  ${fit.chosen.label.slice(0, 50).padEnd(50)}  ${String(fit.feet ?? feetOf(p)).padStart(4)} (${c.read.legs.length})  ${planes.padEnd(8)} ${size.padEnd(15)} ${String(fit.tried).padStart(5)}  ${((Date.now() - t0) / 1000).toFixed(1)}`);
}
