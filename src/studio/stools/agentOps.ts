/// <reference lib="webworker" />
/**
 * The agent's tools as worker operations: validate, render, size, suggest and finish one candidate's design file.
 * Each runs the file fresh from its source text; the page keeps the file and the numbers.
 */
import type {Brief} from '../../flatpack/brief';
import {assemblyGuide, cutSheet} from '../../flatpack/export';
import {assemblyShifts, planAssembly} from '../../flatpack/assembly';
import {render, VIEWS, viewSheet, type Image, type Shade} from '../../flatpack/render';
import {reportMarkdown} from '../../flatpack/report';
import type {BuildFn} from '../../flatpack/sdk';
import {parseLog, replayBuild, type BuildLog} from '../../flatpack/replay';
import {suggest} from '../../flatpack/sensitivity';
import {designStats, signature} from '../../flatpack/signature';
import {size} from '../../flatpack/sizing';
import type {RenderOpts} from '../../flatpack/tools';
import {errorText, reportText, validate} from '../../flatpack/validate';
import {designView} from '../../flatpack/view';

/**
 * Judge operations (validate, render, finish) take a build log and replay it; they run only in a worker that has never
 * run design code. Builder operations (size, suggest) run the design file itself and only propose numbers.
 */
export type AgentOp =
  | {op: 'validate'; log: BuildLog}
  | {op: 'render'; log: BuildLog; opts: RenderOpts}
  | {op: 'size'; source: string}
  | {op: 'suggest'; source: string}
  | {op: 'finish'; log: BuildLog; summary: string; relaxed: string[]};
export const JUDGE_OPS = ['validate', 'render', 'finish'] as const;

export type AgentOpResult =
  | {op: 'validate'; ok: boolean; text: string; score: number; signature: string | null; stats: {parts: number; ornamentArea: number} | null; view: ReturnType<typeof designView> | null}
  | {op: 'render'; ok: boolean; image?: string; text?: string; error?: string}
  | {op: 'size'; ok: boolean; overrides: Record<string, number>; text: string}
  | {op: 'suggest'; text: string}
  | {op: 'finish'; ok: boolean; error?: string; files?: {svg: string; dxf: string; guide: string; report: string}; view?: ReturnType<typeof designView>; preview?: string};

/** A rendered image as base64 JPEG (smaller than PNG, so long conversations stay under the request limit). */
async function jpeg(img: Image, quality = 0.85): Promise<string> {
  const c = new OffscreenCanvas(img.width, img.height), g = c.getContext('2d')!, data = g.createImageData(img.width, img.height);
  for (let i = 0, j = 0; i < img.rgb.length; i += 3, j += 4) { data.data[j] = img.rgb[i]; data.data[j + 1] = img.rgb[i + 1]; data.data[j + 2] = img.rgb[i + 2]; data.data[j + 3] = 255; }
  g.putImageData(data, 0, 0);
  const bytes = new Uint8Array(await (await c.convertToBlob({type: 'image/jpeg', quality})).arrayBuffer());
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export async function agentOp(brief: Brief, overrides: Record<string, number>, req: AgentOp, loadSource: (s: string) => Promise<BuildFn>): Promise<AgentOpResult> {
  const build = 'log' in req ? replayBuild(parseLog(req.log)) : await loadSource(req.source);
  if (req.op === 'validate') {
    try {
      const v = validate(build, brief, {overrides});
      return {op: 'validate', ok: v.report.ok, text: reportText(v.report), score: Number.isFinite(v.report.score) ? v.report.score : 10, signature: v.design ? signature(designView(v.design).parts) : null, stats: v.design ? designStats(v.design) : null, view: v.design ? designView(v.design) : null};
    } catch (e) { return {op: 'validate', ok: false, text: `build failed: ${errorText(e)}`, score: 0, signature: null, stats: null, view: null}; }
  }
  if (req.op === 'render') {
    const v = validate(build, brief, {overrides, quick: true});
    if (!v.design) return {op: 'render', ok: false, error: v.report.buildError ?? 'the design did not build'};
    const parts = designView(v.design).parts, shade: Shade = req.opts.shade ?? 'parts', cam = VIEWS.find(x => x.name === req.opts.view)?.camera;
    const explode = req.opts.explode ?? 0, shifts = explode ? assemblyShifts(v.design, explode) : undefined;
    const img = cam ? render(parts, cam, {size: 640, shade, explode, shifts, labels: shade === 'parts'}) : viewSheet(parts, shade, 384, explode, shifts);
    return {op: 'render', ok: true, image: await jpeg(img), text: `Rendered ${cam ? `the ${req.opts.view} view` : 'front, side, top, iso, back and low views'} (${shade}${req.opts.explode ? `, exploded ${req.opts.explode} mm` : ''}).`};
  }
  if (req.op === 'size') {
    const r = size(build, brief, overrides);
    return {op: 'size', ok: r.report.ok, overrides: r.overrides, text: `${r.log.join('\n')}\nmaterial ${Math.round(r.before.area)} → ${Math.round(r.after.area)} mm²\n\n${reportText(r.report)}`};
  }
  if (req.op === 'suggest') {
    const base = validate(build, brief, {overrides}).report;
    if (base.ok) return {op: 'suggest', text: 'It passes; nothing to suggest.'};
    const s = suggest(build, brief, base, overrides);
    return {op: 'suggest', text: s.length ? s.map(x => `- ${x.text}`).join('\n') : 'No change to the declared numbers improves the worst margin. Change the design itself.'};
  }
  const v = validate(build, brief, {overrides});
  if (!v.report.ok || !v.design || !v.nest?.fits) return {op: 'finish', ok: false, error: 'validation no longer passes; validate again'};
  const d = v.design, cs = cutSheet(d, v.nest, brief.title), plan = planAssembly(d), view = designView(d);
  const verdict = v.report.estimated ? 'estimated pass (joints not calibrated)' : 'passes';
  const relaxed = req.relaxed.length ? `\n## What the designer relaxed\n\n${req.relaxed.map(r => `- ${r}`).join('\n')}\n` : '';
  return {
    op: 'finish', ok: true, view, preview: await jpeg(render(view.parts, VIEWS.find(x => x.name === 'iso')!.camera, {size: 480, shade: 'plywood'})),
    files: {svg: cs.svg, dxf: cs.dxf, guide: assemblyGuide({title: brief.title, design: d, sheet: cs, steps: plan.steps, verdict, notes: v.report.notes}), report: `> ${req.summary}\n\n${reportMarkdown({brief, report: v.report, design: d, steps: plan.steps.map(s => s.text)})}${relaxed}`},
  };
}
