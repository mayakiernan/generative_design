/// <reference lib="webworker" />
/**
 * The Stools page's worker: builds, feasibility, nesting and cut files run here, off the page thread.
 * Feasibility searches every reference shape and takes several seconds, so it reports progress.
 */
import wasmUrl from 'manifold-3d/manifold.wasm?url';
import {ARCHETYPES} from '../../flatpack/archetypes';
import {parseBrief, type BriefInput, machineFor, sheetOf} from '../../flatpack/brief';
import {assemblyGuide, cutSheet} from '../../flatpack/export';
import {assemblyGates, planAssembly} from '../../flatpack/assembly';
import {machinability} from '../../flatpack/machinability';
import {feasibility, nestDesign} from '../../flatpack/feasibility';
import {loadTable} from '../../flatpack/loads';
import {difference, initKernel, rectRegion, type Region} from '../../flatpack/region';
import {buildMotif, helperKind} from '../../flatpack/motif';
import type {Motif} from '../../flatpack/motif-schema';
import {buildDesign, type BuildFn} from '../../flatpack/sdk';
import {errorText, reportText} from '../../flatpack/validate';
import type {MatchPlan} from '../../flatpack/match';
import {fitMatch, type FitResult} from '../../flatpack/matchFit';
import {parseLog, recordBuild, replayBuild, type BuildLog} from '../../flatpack/replay';
import {designView} from '../../flatpack/view';
import {loadCases} from '../../flatpack/loads';
import {strength, type StrengthResult} from '../../flatpack/strength';
import {fullBrief, fullSizeDesign, fullSizeGate, isModel, sizeOf, testPlan, MODEL_SCALE, type TestPlan} from '../../flatpack/scale';
import type {Gate} from '../../flatpack/gates';
import {agentOp, JUDGE_OPS, type AgentOp, type AgentOpResult} from './agentOps';
import {couponFiles} from '../../flatpack/coupon';
import {MACHINES} from '../../flatpack/machine';

export type StoolRequest =
  | {id: number; cmd: 'record'; brief: BriefInput; source: string; overrides: Record<string, number>}
  | {id: number; cmd: 'feasibility'; brief: BriefInput}
  | {id: number; cmd: 'design'; brief: BriefInput; shape?: string; log?: BuildLog; overrides: Record<string, number>}
  | {id: number; cmd: 'motifs'; motifs: Motif[]}
  | {id: number; cmd: 'agent'; brief: BriefInput; overrides: Record<string, number>; req: AgentOp}
  | {id: number; cmd: 'coupons'; machine: 'laser-6.35' | 'cnc-12.7'}
  | {id: number; cmd: 'match'; brief: BriefInput; plan: MatchPlan; title: string};

/** A Match fit as it leaves the builder: the report as text (the judge checks the winner again anyway). */
export type MatchFit = Omit<FitResult, 'report'> & {text: string};

/** A motif drawn in a 100-wide box: the outline itself, or a plain plate with the cutout taken out. */
export type MotifPreview = {loops: Region; w: number; h: number} | {error: string};

export type StoolReply =
  | {id: number; cmd: 'progress'; done: number; total: number; name: string}
  | {id: number; cmd: 'record'; ok: true; result: BuildLog}
  | {id: number; cmd: 'feasibility'; ok: true; result: FeasibilitySummary}
  | {id: number; cmd: 'design'; ok: true; result: DesignResult}
  | {id: number; cmd: 'motifs'; ok: true; result: Record<string, MotifPreview>}
  | {id: number; cmd: 'agent'; ok: true; result: AgentOpResult}
  | {id: number; cmd: 'coupons'; ok: true; result: ReturnType<typeof couponFiles>}
  | {id: number; cmd: 'match'; ok: true; result: MatchFit}
  | {id: number; cmd: 'error'; ok: false; error: string};

export interface FeasibilitySummary {
  ok: boolean; verdict: 'feasible' | 'doubtful' | 'infeasible'; hMax: number | null;
  reasons: {check: string; passed: boolean; source: string; severity: string; text: string}[];
  shapes: {name: string; feet: string; hMax: number | null; atCap: boolean; ok: boolean; reasons: {check: string; passed: boolean; source: string; severity: string; text: string}[]}[];
  loads: string;
  ms: number;
}

export interface StrengthSummary {
  ok: boolean;
  estimated: boolean;
  feet: {kind: string; center: [number, number]}[];
  failing: {stage: string; name: string; detail: string; calibrated: boolean}[];
  /** Joint checks that fail only if joints are stiffer than estimated. */
  guess: {name: string; detail: string}[];
  gates: {stage: string; name: string; passed: boolean; level: string; guess: boolean; margin: number | null; detail: string; calibrated: boolean}[];
  joints: {between: string; type: string; critical: string; margin: number}[];
  /** Worst utilisation (stress or buckling) per part id, for the stress view. */
  util: Record<number, number>;
  cases: {id: string; detail: string}[];
  notes: string[];
  /** A 1:4 test model: these checks are the full-size stool's; its size, and what a weight on the model can show. */
  fullSize: {size: {w: number; d: number; h: number}; test: TestPlan | null} | null;
  ms: number;
}

export interface AssemblySummary {
  ok: boolean;
  steps: string[];
  gates: {stage: string; name: string; passed: boolean; detail: string}[];
  guide: string | null;
}

export interface DesignResult {
  view: ReturnType<typeof designView>;
  strength: StrengthSummary | null;
  assembly: AssemblySummary | null;
  /** outline: an outlined sheet's edge, in the cut file's coordinates (mm, y down), drawn on the page only, never in the files. */
  sheet: {fits: boolean; utilization: number; unplaced: string[]; svg: string; dxf: string; notes: string[]; outline: [number, number][] | null; keepOut: [number, number][][]} | null;
  ms: number;
}

const ready = initKernel({locateFile: () => wasmUrl});

/** A strength result that is only one failing gate (a test model whose full-size stool does not build). */
const failedStrength = (g: Gate): StrengthResult => ({ok: false, estimated: true, gates: [g], feet: [], mechanisms: [], free: [], cases: [], joints: [], plates: [], guards: {equilibrium: 0, rigidCap: null}, notes: [], ms: 0});

/**
 * A worker that has run design code is a builder for good: it never judges again, so nothing a design file does to
 * this worker (its globals, prototypes or replies) can reach a verdict. Before the first design file runs, everything
 * that reaches beyond the worker goes: the network (so a design cannot call /api/stools with the page's credentials),
 * nested workers (which would start with a fresh global that has it), and the page's shared storage (IndexedDB, the
 * cache), so a design cannot rewrite the saved moodboard or checklist. Each is removed along the whole prototype
 * chain, so WorkerGlobalScope.prototype.fetch.call(self, …) is gone too.
 */
let tainted = false;
export const LOCKED = ['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'importScripts', 'Request', 'Worker', 'SharedWorker', 'indexedDB', 'caches', 'WebTransport', 'BroadcastChannel'];
function lockdown() {
  if (tainted) return;
  tainted = true;
  const no = () => { throw new Error('a design file cannot reach outside its worker'); };
  for (const k of LOCKED) {
    for (let o: object | null = self; o; o = Object.getPrototypeOf(o)) {
      if (!Object.getOwnPropertyDescriptor(o, k)) continue;
      try { Object.defineProperty(o, k, {value: no, writable: false, configurable: false}); } catch { /* not configurable: shadowed on self below */ }
    }
    try { Object.defineProperty(self, k, {value: no, writable: false, configurable: false}); } catch { /* already locked */ }
  }
}

/** A design file's text as a module, loaded from a blob URL. The SDK is passed to build(fp), so it imports nothing. */
async function loadSource(source: string): Promise<BuildFn> {
  lockdown();
  // No import of any kind, static or dynamic: the SDK is passed in, and a design has nothing else to load.
  if (/\bimport\b/.test(source)) throw new Error('a design file imports nothing (the SDK is passed in as build(fp)); remove every import');
  const url = URL.createObjectURL(new Blob([source], {type: 'text/javascript'}));
  try {
    const mod = await import(/* @vite-ignore */ url);
    const fn = mod.build ?? mod.default;
    if (typeof fn !== 'function') throw new Error('the design file must export a function build(fp)');
    return fn as BuildFn;
  } finally {
    URL.revokeObjectURL(url);
  }
}
const scope = self as unknown as DedicatedWorkerGlobalScope;

scope.onmessage = async ({data}: MessageEvent<StoolRequest>) => {
  const post = (r: StoolReply) => scope.postMessage(r);
  try {
    await ready;
    const t0 = performance.now();
    if (data.cmd === 'coupons') {
      post({id: data.id, cmd: 'coupons', ok: true, result: couponFiles(MACHINES[data.machine])});
      return;
    }
    if (data.cmd === 'motifs') {
      const result: Record<string, MotifPreview> = {};
      for (const m of data.motifs) {
        try {
          const aspect = m.helper === 'proportion' ? Math.min(3, Math.max(0.4, m.params.aspect ?? 1.4)) : 1, w = 100, h = 100 * aspect;
          const shape = buildMotif(m, {x0: 0, y0: 0, x1: w, y1: h});
          result[m.id] = {loops: helperKind(m.helper) === 'outline' ? shape : difference(rectRegion(0, 0, w, h), shape), w, h};
        } catch (e) { result[m.id] = {error: e instanceof Error ? e.message : String(e)}; }
      }
      post({id: data.id, cmd: 'motifs', ok: true, result});
      return;
    }
    const brief = parseBrief(data.brief);
    if (data.cmd === 'record') {
      // Builder: run the design file against a recording kit; only its log leaves this worker.
      let log: BuildLog;
      try { log = recordBuild(await loadSource(data.source), machineFor(brief), data.overrides, {motifs: brief.motifs}, errorText); } catch (e) { log = {version: 1, entries: [], error: `build.mjs could not load: ${errorText(e)}`}; }
      post({id: data.id, cmd: 'record', ok: true, result: log});
      return;
    }
    if (data.cmd === 'match') {
      // Builder: Match tries design files (its own, written from the traced numbers), so this worker never judges
      // again. The page saves only what the judge passes when it replays the winner's log.
      const {report, ...fit} = await fitMatch(data.plan, brief, loadSource, {title: data.title, onProgress: (done, name) => post({id: data.id, cmd: 'progress', done, total: 0, name})});
      post({id: data.id, cmd: 'match', ok: true, result: {...fit, text: reportText(report)}});
      return;
    }
    if (data.cmd === 'agent') {
      if ((JUDGE_OPS as readonly string[]).includes(data.req.op) && tainted) throw new Error('this worker has run design code, so it cannot judge; use a judge worker');
      try {
        post({id: data.id, cmd: 'agent', ok: true, result: await agentOp(brief, data.overrides, data.req, loadSource)});
      } catch (e) {
        const error = errorText(e);
        const r: AgentOpResult = data.req.op === 'validate' ? {op: 'validate', ok: false, text: `NOT VALID: ${error}`, score: 0, signature: null, stats: null, view: null}
          : data.req.op === 'render' ? {op: 'render', ok: false, error}
          : data.req.op === 'size' ? {op: 'size', ok: false, overrides: data.overrides, text: error}
          : data.req.op === 'suggest' ? {op: 'suggest', text: error} : {op: 'finish', ok: false, error};
        post({id: data.id, cmd: 'agent', ok: true, result: r});
      }
      return;
    }
    if (data.cmd === 'feasibility') {
      // A test model's feasibility is the full-size stool's: the reference stools are sized for it.
      const f = feasibility(fullBrief(brief), ARCHETYPES, (done, total, name) => post({id: data.id, cmd: 'progress', done, total, name}));
      const strip = (r: {check: string; passed: boolean; source: string; severity: string; text: string}) => ({check: r.check, passed: r.passed, source: r.source, severity: r.severity, text: r.text});
      post({id: data.id, cmd: 'feasibility', ok: true, result: {
        ok: f.ok, verdict: f.verdict, hMax: f.hMax, reasons: f.reasons.map(strip),
        shapes: f.shapes.map(s => ({name: s.name, feet: s.feet, hMax: s.hMax, atCap: s.atCap, ok: s.hMax !== null && s.reasons.every(r => r.passed), reasons: s.reasons.map(strip)})),
        loads: loadTable(f.loads), ms: performance.now() - t0,
      }});
      return;
    }
    // A reference stool runs its own trusted code; an agent's design is replayed from its builder's log, so a worker
    // that judges never runs design code.
    if (data.log && tainted) throw new Error('this worker has run design code, so it cannot judge; use a judge worker');
    const shape = data.shape ? ARCHETYPES[data.shape] : null;
    if (!data.log && !shape) throw new Error(`no reference shape called ${data.shape}`);
    // A test model is built from a log either way, so its full-size stool can be rebuilt from the same one.
    const model = isModel(brief), m = machineFor(brief);
    const log = data.log ? parseLog(data.log) : model ? recordBuild(shape!.build, m, data.overrides) : null;
    const d = buildDesign(log ? replayBuild(log) : shape!.build, m, data.overrides);
    let sheet: DesignResult['sheet'] = null, cs: ReturnType<typeof cutSheet> | null = null;
    if (!d.issues.some(i => i.level === 'error')) {
      const n = nestDesign(d, sheetOf(brief));
      const name = new Map(d.parts.map(p => [p.id, p.name]));
      cs = n.placements.length ? cutSheet(d, n, brief.title) : null;
      sheet = {fits: n.fits, utilization: n.utilization, unplaced: n.unplaced.map(i => name.get(i)!), svg: cs?.svg ?? '', dxf: cs?.dxf ?? '', notes: cs?.notes ?? [], outline: n.outline ? n.outline.map(([x, y]) => [x, brief.sheet.h - y] as [number, number]) : null, keepOut: (brief.sheet.keepOut ?? []).map(k => k.outline.map(([x, y]) => [x, brief.sheet.h - y] as [number, number]))};
    }
    let str: StrengthSummary | null = null;
    if (!d.issues.some(i => i.level === 'error')) {
      let r: StrengthResult, fullSize: StrengthSummary['fullSize'] = null, k = 1;
      if (model && log) {
        // Judged on the full-size stool; if that does not build, its gate is the one failing check.
        const f = fullSizeDesign(log, d, brief), g = fullSizeGate(f, brief);
        if (f.design && g.passed) {
          r = strength(f.design, loadCases(fullBrief(brief)));
          r = {...r, gates: [g, ...r.gates], notes: [g.detail!, ...r.notes]};
          fullSize = {size: sizeOf(f.design), test: testPlan(log, d, brief)};
          k = MODEL_SCALE;
        } else r = failedStrength(g);
      } else r = strength(d, loadCases(brief));
      const byName = new Map(d.parts.map(p => [p.name, p.id]));
      const util: Record<number, number> = {};
      for (const p of r.plates) { const id = byName.get(p.name); if (id !== undefined) util[id] = Math.max(p.util, p.buckling); }
      const fin = (x: number | undefined) => (x === undefined || !Number.isFinite(x) ? null : x);
      str = {
        ok: r.ok, estimated: r.estimated,
        feet: r.feet.map(f => ({kind: f.kind, center: [f.center[0] / k, f.center[1] / k] as [number, number]})),
        failing: r.gates.filter(g => !g.passed && g.level !== 'warn').map(g => ({stage: g.stage, name: g.name, detail: g.detail ?? '', calibrated: g.calibrated})),
        guess: r.gates.filter(g => g.dependsOnStiffness && !g.passed).map(g => ({name: g.name, detail: g.detail ?? ''})),
        gates: r.gates.map(g => ({stage: g.stage, name: g.name, passed: g.passed, level: g.level ?? 'error', guess: !!g.dependsOnStiffness, margin: fin(g.margin), detail: g.detail ?? '', calibrated: g.calibrated})),
        joints: r.joints.map(j => ({between: j.between, type: j.type, critical: j.critical, margin: Number.isFinite(j.margin) ? j.margin : 999})),
        util, cases: r.cases.map(c => ({id: c.id, detail: c.detail})), notes: r.notes, fullSize, ms: r.ms,
      };
    }
    let assembly: AssemblySummary | null = null;
    if (!d.issues.some(i => i.level === 'error')) {
      const plan = planAssembly(d), mc = machinability(d);
      const gates = [...assemblyGates(d, plan), ...mc.gates].map(g => ({stage: g.stage, name: g.name, passed: g.passed, detail: g.detail ?? ''}));
      const verdict = str ? (str.ok ? `holds its loads${str.estimated ? ' (estimated: joints not calibrated)' : ''}` : `does not hold its loads: ${str.failing.length} problem(s)`) : '';
      assembly = {
        ok: gates.every(g => g.passed), steps: plan.steps.map(s => s.text), gates,
        guide: cs && sheet?.fits ? assemblyGuide({title: brief.title, design: d, sheet: cs, steps: plan.steps, verdict, notes: str?.notes}) : null,
      };
    }
    post({id: data.id, cmd: 'design', ok: true, result: {view: designView(d), strength: str, assembly, sheet, ms: performance.now() - t0}});
  } catch (e) {
    post({id: data.id, cmd: 'error', ok: false, error: e instanceof Error ? e.message : String(e)});
  }
};
