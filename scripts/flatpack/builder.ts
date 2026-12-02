// The builder: the only place a design file's code runs on the command line. sandbox.ts bundles this file and runs
// it with Node's permission model: no environment, read access to the bundle, the design file and the geometry
// kernel only, no writes, no child processes. It proposes: a log of the design's calls (record), or numbers (size,
// suggest). The judge (ops.ts) decides by replaying the log; nothing this process prints is taken as a verdict.
import {pathToFileURL} from 'node:url';
import {machineFor, parseBrief, type BriefInput} from '../../src/flatpack/brief.js';
import {initKernel} from '../../src/flatpack/region.js';
import {recordBuild} from '../../src/flatpack/replay.js';
import type {BuildFn} from '../../src/flatpack/sdk.js';
import {suggest} from '../../src/flatpack/sensitivity.js';
import {size} from '../../src/flatpack/sizing.js';
import {errorText, validate} from '../../src/flatpack/validate.js';

export const RESULT_MARK = '@@STOOLS-BUILDER-RESULT@@';

interface Input {op: 'record' | 'size' | 'suggest'; brief: BriefInput; overrides: Record<string, number>}

async function main() {
  const [wasm, designPath] = process.argv.slice(2);
  let text = '';
  for await (const c of process.stdin) text += c;
  const input = JSON.parse(text) as Input, brief = parseBrief(input.brief), m = machineFor(brief);
  await initKernel({locateFile: () => wasm});
  let build: BuildFn | null = null, loadError: string | null = null;
  try {
    const mod = await import(pathToFileURL(designPath).href);
    build = mod.build ?? mod.default;
    if (typeof build !== 'function') { build = null; loadError = 'build.mjs must export a function build(fp)'; }
  } catch (e) { loadError = errorText(e); }
  let result: unknown;
  if (input.op === 'record') result = {log: build ? recordBuild(build, m, input.overrides, {motifs: brief.motifs}, errorText) : {version: 1, entries: [], error: loadError}};
  else if (!build) result = {error: loadError};
  else if (input.op === 'size') { const r = size(build, brief, input.overrides); result = {overrides: r.overrides, log: [...r.log, `material ${Math.round(r.before.area)} → ${Math.round(r.after.area)} mm²`]}; }
  else {
    const base = validate(build, brief, {overrides: input.overrides}).report;
    result = {suggestions: base.ok ? [] : suggest(build, brief, base, input.overrides).map(s => ({text: s.text}))};
  }
  process.stdout.write(`\n${RESULT_MARK}${JSON.stringify(result)}\n`);
}

main().then(() => process.exit(0), e => { process.stdout.write(`\n${RESULT_MARK}${JSON.stringify({error: e instanceof Error ? e.message : String(e)})}\n`); process.exit(0); });
