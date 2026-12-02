// The judge's operations: validate, render and finalize a design from its build log. They run in a child process
// (worker.ts) for crash isolation, and never load a design file: the log is replayed through a fresh kit
// (src/flatpack/replay.ts). The brief comes from a file the parent wrote from its own copy, not from the run folder.
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {encodePNG} from '../slotwright/png.js';
import {assemblyGuide, cutSheet} from '../../src/flatpack/export.js';
import {assemblyShifts, explodeShifts, planAssembly} from '../../src/flatpack/assembly.js';
import {parseBrief, type Brief} from '../../src/flatpack/brief.js';
import {initKernel} from '../../src/flatpack/region.js';
import {render, toOBJ, VIEWS, viewSheet, type Shade} from '../../src/flatpack/render.js';
import {parseLog, replayBuild} from '../../src/flatpack/replay.js';
import {reportMarkdown} from '../../src/flatpack/report.js';
import {designStats, signature} from '../../src/flatpack/signature.js';
import {reportText, validate, type FlatReport} from '../../src/flatpack/validate.js';
import {designView} from '../../src/flatpack/view.js';

export interface JudgeInput {logPath: string; briefPath: string; overrides: Record<string, number>}
export interface ValidateResult {ok: boolean; text: string; report: FlatReport; signature?: string; stats?: {parts: number; ornamentArea: number}}

async function load(i: JudgeInput): Promise<{build: ReturnType<typeof replayBuild>; brief: Brief}> {
  await initKernel();
  return {build: replayBuild(parseLog(JSON.parse(readFileSync(i.logPath, 'utf8')))), brief: parseBrief(JSON.parse(readFileSync(i.briefPath, 'utf8')))};
}

export async function judgeValidate(i: JudgeInput): Promise<ValidateResult> {
  const {build, brief} = await load(i);
  const v = validate(build, brief, {overrides: i.overrides});
  return {ok: v.report.ok, text: reportText(v.report), report: v.report, ...(v.design ? {signature: signature(designView(v.design).parts), stats: designStats(v.design)} : {})};
}

export async function judgeRender(i: JudgeInput & {shade?: Shade; view?: string; explode?: number; outPath: string}): Promise<{ok: boolean; error?: string}> {
  const {build, brief} = await load(i);
  const v = validate(build, brief, {overrides: i.overrides, quick: true});
  if (!v.design) return {ok: false, error: v.report.buildError};
  const parts = designView(v.design).parts, shade = i.shade ?? 'parts', cam = VIEWS.find(x => x.name === i.view)?.camera;
  const explode = i.explode ?? 0, shifts = explode ? assemblyShifts(v.design, explode) : undefined;
  const img = cam ? render(parts, cam, {size: 640, shade, explode, shifts, labels: shade === 'parts'}) : viewSheet(parts, shade, 384, explode, shifts);
  writeFileSync(i.outPath, encodePNG(img));
  return {ok: true};
}

/** Validate again from the log and, only if it passes and nests, write every output. */
export async function judgeFinalize(i: JudgeInput & {outDir: string; summary?: string; relaxed?: string[]}): Promise<{ok: boolean; error?: string; files?: string[]}> {
  const {build, brief} = await load(i);
  const v = validate(build, brief, {overrides: i.overrides});
  if (!v.report.ok || !v.design || !v.nest?.fits) return {ok: false, error: 'validation no longer passes; validate again'};
  const d = v.design, out = i.outDir;
  mkdirSync(out, {recursive: true});
  const parts = designView(d).parts, files: string[] = [];
  const put = (name: string, data: string | Uint8Array) => { writeFileSync(join(out, name), data); files.push(name); };
  put('render-clay.png', encodePNG(viewSheet(parts, 'clay')));
  put('render-plywood.png', encodePNG(viewSheet(parts, 'plywood')));
  const plan = planAssembly(d), apart = Math.max(60, d.t * 12);
  put('exploded.png', encodePNG(render(parts, VIEWS[0].camera, {size: 640, shade: 'plywood', explode: apart, shifts: explodeShifts(plan.steps, apart)})));
  put('model.obj', toOBJ(parts, d.parts.map(p => p.name)));
  const cs = cutSheet(d, v.nest, brief.title);
  put('cut-sheet.svg', cs.svg);
  put('cut-sheet.dxf', cs.dxf);
  const verdict = `${v.report.estimated ? 'estimated pass (joints not calibrated)' : 'passes'}`;
  put('assembly.html', assemblyGuide({title: brief.title, design: d, sheet: cs, steps: plan.steps, verdict, notes: v.report.notes}));
  const relaxed = i.relaxed?.length ? `\n## What the designer relaxed\n\n${i.relaxed.map(r => `- ${r}`).join('\n')}\n` : '';
  put('report.md', `${i.summary ? `> ${i.summary}\n\n` : ''}${reportMarkdown({brief, report: v.report, design: d, steps: plan.steps.map(s => s.text)})}${relaxed}`);
  put('design.json', JSON.stringify({brief, params: i.overrides, report: v.report, view: designView(d)}, null, 1));
  return {ok: true, files};
}
