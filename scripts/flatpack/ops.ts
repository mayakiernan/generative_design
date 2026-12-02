// The harness operations on a stool run, in process. The child-process worker (worker.ts) calls these so a
// runaway design file cannot take the caller down; run.ts is the parent side with timeouts.
import {mkdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {encodePNG} from '../slotwright/png.js';
import {assemblyGuide, cutSheet} from '../../src/flatpack/export.js';
import {planAssembly} from '../../src/flatpack/assembly.js';
import {initKernel} from '../../src/flatpack/region.js';
import {render, toOBJ, VIEWS, viewSheet, type Shade} from '../../src/flatpack/render.js';
import {reportMarkdown} from '../../src/flatpack/report.js';
import type {BuildFn} from '../../src/flatpack/sdk.js';
import {suggest, type Suggestion} from '../../src/flatpack/sensitivity.js';
import {size} from '../../src/flatpack/sizing.js';
import {errorText, reportText, validate, type FlatReport} from '../../src/flatpack/validate.js';
import {designView} from '../../src/flatpack/view.js';
import {designStats, signature} from '../../src/flatpack/signature.js';
import type {FlatRecord} from './record.js';

export async function loadBuild(rec: FlatRecord): Promise<BuildFn> {
  await initKernel();
  const mod = await import(`${pathToFileURL(rec.buildPath).href}?v=${rec.sha.slice(0, 12)}`);
  const fn = mod.build ?? mod.default;
  if (typeof fn !== 'function') throw new Error('build.mjs must export a function build(fp)');
  return fn as BuildFn;
}

export interface ValidateResult {ok: boolean; sha: string; text: string; report: FlatReport; signature?: string; stats?: {parts: number; ornamentArea: number}}

export async function opValidate(rec: FlatRecord): Promise<ValidateResult> {
  const sha = rec.sha;
  let report: FlatReport, sig: string | undefined, stats: {parts: number; ornamentArea: number} | undefined;
  try {
    const v = validate(await loadBuild(rec), rec.brief(), {overrides: rec.params()});
    report = v.report;
    if (v.design) { sig = signature(designView(v.design).parts); stats = designStats(v.design); }
  } catch (e) {
    const msg = errorText(e);
    report = {ok: false, estimated: true, buildError: msg, firstFailing: 'build', gates: [{stage: 'build', name: 'runs', passed: false, detail: msg, calibrated: true}], loads: '', params: [], joints: [], nest: null, summary: {size: {w: 0, d: 0, h: 0}, parts: 0, joints: 0, feet: 0, seatHeight: null}, score: 0, notes: [], ms: 0};
  }
  rec.snapshot(rec.readBuild(), {params: rec.params(), report});
  rec.update({validatedSha: sha, validatedOk: report.ok, status: report.buildError ? 'error' : report.ok ? 'valid' : 'invalid'});
  return {ok: report.ok, sha, text: reportText(report), report, signature: sig, stats};
}

export async function opSize(rec: FlatRecord): Promise<{ok: boolean; params: Record<string, number>; log: string[]; text: string}> {
  const r = size(await loadBuild(rec), rec.brief(), rec.params());
  rec.writeParams(r.overrides);
  rec.update({validatedSha: rec.sha, validatedOk: r.report.ok, status: r.report.ok ? 'valid' : 'invalid'});
  return {ok: r.ok, params: r.overrides, log: [...r.log, `material ${Math.round(r.before.area)} → ${Math.round(r.after.area)} mm²`], text: reportText(r.report)};
}

export async function opSuggest(rec: FlatRecord): Promise<{suggestions: Suggestion[]}> {
  const build = await loadBuild(rec), brief = rec.brief(), params = rec.params();
  const base = validate(build, brief, {overrides: params}).report;
  return {suggestions: base.ok ? [] : suggest(build, brief, base, params)};
}

export async function opRender(rec: FlatRecord, o: {shade?: Shade; view?: string; explode?: number}): Promise<{ok: boolean; path?: string; error?: string}> {
  const v = validate(await loadBuild(rec), rec.brief(), {overrides: rec.params(), quick: true});
  if (!v.design) return {ok: false, error: v.report.buildError};
  const parts = designView(v.design).parts, shade = o.shade ?? 'parts';
  const cam = VIEWS.find(x => x.name === o.view)?.camera;
  const img = cam ? render(parts, cam, {size: 640, shade, explode: o.explode ?? 0, labels: shade === 'parts'}) : viewSheet(parts, shade, 384, o.explode ?? 0);
  const path = rec.nextRender();
  writeFileSync(path, encodePNG(img));
  return {ok: true, path};
}

export async function opFinalize(rec: FlatRecord, o: {summary?: string; relaxed?: string[]} = {}): Promise<{ok: boolean; error?: string; files?: string[]}> {
  const meta = rec.meta();
  if (meta.validatedSha !== rec.sha) return {ok: false, error: 'build.mjs or params.json changed since they last validated; validate again (and get VALID) before finalizing'};
  if (!meta.validatedOk) return {ok: false, error: 'the current design did not pass validation; fix it and validate until VALID before finalizing'};
  const brief = rec.brief(), build = await loadBuild(rec);
  const v = validate(build, brief, {overrides: rec.params()});
  if (!v.report.ok || !v.design || !v.nest?.fits) return {ok: false, error: 'validation no longer passes; validate again'};
  const d = v.design, out = rec.outDir;
  mkdirSync(out, {recursive: true});
  const parts = designView(d).parts, files: string[] = [];
  const put = (name: string, data: string | Uint8Array) => { writeFileSync(join(out, name), data); files.push(name); };
  put('render-clay.png', encodePNG(viewSheet(parts, 'clay')));
  put('render-plywood.png', encodePNG(viewSheet(parts, 'plywood')));
  put('exploded.png', encodePNG(render(parts, VIEWS[0].camera, {size: 640, shade: 'plywood', explode: Math.max(60, d.t * 12)})));
  put('model.obj', toOBJ(parts, d.parts.map(p => p.name)));
  const cs = cutSheet(d, v.nest, brief.title);
  put('cut-sheet.svg', cs.svg);
  put('cut-sheet.dxf', cs.dxf);
  const plan = planAssembly(d);
  const verdict = `${v.report.estimated ? 'estimated pass (joints not calibrated)' : 'passes'}`;
  put('assembly.html', assemblyGuide({title: brief.title, design: d, sheet: cs, steps: plan.steps, verdict, notes: v.report.notes}));
  const relaxed = o.relaxed?.length ? `\n## What the designer relaxed\n\n${o.relaxed.map(r => `- ${r}`).join('\n')}\n` : '';
  put('report.md', `${o.summary ? `> ${o.summary}\n\n` : ''}${reportMarkdown({brief, report: v.report, design: d, steps: plan.steps.map(s => s.text)})}${relaxed}`);
  put('design.json', JSON.stringify({brief, params: rec.params(), report: v.report, view: designView(d)}, null, 1));
  rec.update({finalized: true});
  return {ok: true, files};
}
