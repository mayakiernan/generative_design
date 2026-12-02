// The builder: the only place a design file's code runs on the command line. sandbox.ts bundles this file and runs
// it with Node's permission model (no environment, read access to the bundle, the design file and the geometry
// kernel only, no writes, no child processes or workers) and with code generation from strings turned off. Node's
// permission model does not cover the network, so before the design loads this process removes every way to reach
// it: a design file may contain no `import` at all (static or dynamic; with eval and Function off it cannot build
// one), and `process`, `fetch`, `WebSocket` and the other network globals are deleted. It proposes: a log of the
// design's calls (record), or numbers (size, suggest). The judge (ops.ts) decides by replaying the log.
import {readFileSync} from 'node:fs';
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

/** Globals that reach outside the process. The design never sees them. */
export const NETWORK_GLOBALS = ['process', 'fetch', 'WebSocket', 'EventSource', 'Request', 'Response', 'Headers', 'FormData', 'XMLHttpRequest', 'navigator'];

const proc = process, out = proc.stdout;
/** Write the answer and exit only once it has left this process (a pipe write is asynchronous). */
const finish = (result: unknown) => out.write(`\n${RESULT_MARK}${JSON.stringify(result)}\n`, () => proc.exit(0));

async function main() {
  const [wasm, designPath] = proc.argv.slice(2);
  let text = '';
  for await (const c of proc.stdin) text += c;
  const input = JSON.parse(text) as Input, brief = parseBrief(input.brief), m = machineFor(brief);
  await initKernel({locateFile: () => wasm});
  let build: BuildFn | null = null, loadError: string | null = null;
  const source = readFileSync(designPath, 'utf8');
  if (/\bimport\b/.test(source)) loadError = 'a design file imports nothing (the SDK is passed in as build(fp)); remove every import';
  else {
    for (const k of NETWORK_GLOBALS) { try { delete (globalThis as Record<string, unknown>)[k]; } catch { /* not deletable */ } }
    for (const s of Object.getOwnPropertySymbols(globalThis)) if (/undici/i.test(String(s.description))) delete (globalThis as Record<symbol, unknown>)[s];
    try {
      const mod = await import(pathToFileURL(designPath).href);
      build = mod.build ?? mod.default;
      if (typeof build !== 'function') { build = null; loadError = 'build.mjs must export a function build(fp)'; }
    } catch (e) { loadError = errorText(e); }
  }
  if (input.op === 'record') return finish({log: build ? recordBuild(build, m, input.overrides, {motifs: brief.motifs}, errorText) : {version: 1, entries: [], error: loadError}});
  if (!build) return finish({error: loadError});
  if (input.op === 'size') { const r = size(build, brief, input.overrides); return finish({overrides: r.overrides, log: [...r.log, `material ${Math.round(r.before.area)} → ${Math.round(r.after.area)} mm²`]}); }
  const base = validate(build, brief, {overrides: input.overrides}).report;
  return finish({suggestions: base.ok ? [] : suggest(build, brief, base, input.overrides).map(s => ({text: s.text}))});
}

main().catch(e => finish({error: e instanceof Error ? e.message : String(e)}));
