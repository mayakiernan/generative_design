/// <reference lib="webworker" />
/**
 * The Stools page's worker: builds, feasibility, nesting and cut files run here, off the page thread.
 * Feasibility searches every reference shape and takes several seconds, so it reports progress.
 */
import wasmUrl from 'manifold-3d/manifold.wasm?url';
import {ARCHETYPES} from '../../flatpack/archetypes';
import {parseBrief, type BriefInput, machineFor, sheetGrain} from '../../flatpack/brief';
import {cutSheet} from '../../flatpack/export';
import {feasibility, nestDesign} from '../../flatpack/feasibility';
import {loadTable} from '../../flatpack/loads';
import {initKernel} from '../../flatpack/region';
import {buildDesign} from '../../flatpack/sdk';
import {designView} from '../../flatpack/view';

export type StoolRequest =
  | {id: number; cmd: 'feasibility'; brief: BriefInput}
  | {id: number; cmd: 'design'; brief: BriefInput; shape: string; overrides: Record<string, number>};

export type StoolReply =
  | {id: number; cmd: 'progress'; done: number; total: number; name: string}
  | {id: number; cmd: 'feasibility'; ok: true; result: FeasibilitySummary}
  | {id: number; cmd: 'design'; ok: true; result: DesignResult}
  | {id: number; cmd: 'error'; ok: false; error: string};

export interface FeasibilitySummary {
  ok: boolean; verdict: 'feasible' | 'doubtful' | 'infeasible'; hMax: number | null;
  reasons: {check: string; passed: boolean; source: string; severity: string; text: string}[];
  shapes: {name: string; feet: string; hMax: number | null; atCap: boolean; ok: boolean; reasons: {check: string; passed: boolean; source: string; severity: string; text: string}[]}[];
  loads: string;
  ms: number;
}

export interface DesignResult {
  view: ReturnType<typeof designView>;
  sheet: {fits: boolean; utilization: number; unplaced: string[]; svg: string; dxf: string; notes: string[]} | null;
  ms: number;
}

const ready = initKernel({locateFile: () => wasmUrl});
const scope = self as unknown as DedicatedWorkerGlobalScope;

scope.onmessage = async ({data}: MessageEvent<StoolRequest>) => {
  const post = (r: StoolReply) => scope.postMessage(r);
  try {
    await ready;
    const t0 = performance.now();
    const brief = parseBrief(data.brief);
    if (data.cmd === 'feasibility') {
      const f = feasibility(brief, ARCHETYPES, (done, total, name) => post({id: data.id, cmd: 'progress', done, total, name}));
      const strip = (r: {check: string; passed: boolean; source: string; severity: string; text: string}) => ({check: r.check, passed: r.passed, source: r.source, severity: r.severity, text: r.text});
      post({id: data.id, cmd: 'feasibility', ok: true, result: {
        ok: f.ok, verdict: f.verdict, hMax: f.hMax, reasons: f.reasons.map(strip),
        shapes: f.shapes.map(s => ({name: s.name, feet: s.feet, hMax: s.hMax, atCap: s.atCap, ok: s.hMax !== null && s.reasons.every(r => r.passed), reasons: s.reasons.map(strip)})),
        loads: loadTable(f.loads), ms: performance.now() - t0,
      }});
      return;
    }
    const shape = ARCHETYPES[data.shape];
    if (!shape) throw new Error(`no reference shape called ${data.shape}`);
    const m = machineFor(brief), d = buildDesign(shape.build, m, data.overrides);
    let sheet: DesignResult['sheet'] = null;
    if (!d.issues.some(i => i.level === 'error')) {
      const n = nestDesign(d, {w: brief.sheet.w, h: brief.sheet.h, grain: sheetGrain(brief)});
      const name = new Map(d.parts.map(p => [p.id, p.name]));
      const cs = n.placements.length ? cutSheet(d, n, brief.title) : null;
      sheet = {fits: n.fits, utilization: n.utilization, unplaced: n.unplaced.map(i => name.get(i)!), svg: cs?.svg ?? '', dxf: cs?.dxf ?? '', notes: cs?.notes ?? []};
    }
    post({id: data.id, cmd: 'design', ok: true, result: {view: designView(d), sheet, ms: performance.now() - t0}});
  } catch (e) {
    post({id: data.id, cmd: 'error', ok: false, error: e instanceof Error ? e.message : String(e)});
  }
};
