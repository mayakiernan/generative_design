/**
 * One report for a design file under a brief: every gate, in stage order, cheapest first.
 *
 *   build       the file ran (an error carries its message and the line it came from)
 *   geometry    every overlap is a joint, every part one piece, webs wide enough, what the brief asks of the base
 *               and the seat height
 *   nesting     every part fits the one sheet
 *   fabrication the machine can cut every feature
 *   assembly    a build order exists; once built nothing slides or drops out
 *   stability   it does not tip or rock under the load cases
 *   strength    joints, plates, buckling and feet within their capacities
 *   tests       the design's own checks (fp.test); they can add failures, never remove one
 *
 * A design with geometry errors stops there: forces in overlapping plates mean nothing. The report's `score` is
 * its worst margin (capacity ÷ demand, or how far from tipping): at least 1 passes, and search can push on it.
 * `reportText` is what an agent reads: the first failing stage in full, every other stage in one line.
 */
import {planAssembly, assemblyGates} from './assembly.js';
import {machineFor, sheetOf, sheetWords, type Brief} from './brief.js';
import {nestDesign} from './feasibility.js';
import {STAGES, type Gate, type Stage} from './gates.js';
import {loadCases, loadTable} from './loads.js';
import {machinability} from './machinability.js';
import type {Motif} from './motif-schema.js';
import type {NestResult} from './nest.js';
import {recordBuild, replayBuild, type BuildLog} from './replay.js';
import {fullBrief, fullSizeDesign, fullSizeGate, fullSizeNote, isModel, sizeOf, testPlan, type TestPlan} from './scale.js';
import {buildDesign, type BuildFn, type Design, type ParamSpec} from './sdk.js';
import {buildModel} from './stiffness.js';
import {strength, type JointResult} from './strength.js';

export interface FlatReport {
  ok: boolean;
  /** Passing rests on joint numbers not yet calibrated. */
  estimated: boolean;
  buildError?: string;
  firstFailing: Stage | null;
  gates: Gate[];
  loads: string;
  params: ParamSpec[];
  joints: JointResult[];
  nest: {fits: boolean; utilization: number; unplaced: string[]} | null;
  summary: {size: {w: number; d: number; h: number}; parts: number; joints: number; feet: number; seatHeight: number | null};
  /** Worst margin over every error-level gate (1 or more passes; a failure with no measure counts 0). */
  score: number;
  notes: string[];
  /** A 1:4 test model: the full-size stool's size, and what a weight on the model can show. */
  fullSize?: {size: {w: number; d: number; h: number}; test: TestPlan | null};
  ms: number;
}

export interface ValidateOpts {
  overrides?: Record<string, number>;
  /** Search mode: estimated joint stiffness only, no assembly or machining checks. */
  quick?: boolean;
  /** The run's moodboard motifs, for fp.motif(id). */
  motifs?: Motif[];
}

export interface Validation {report: FlatReport; design: Design | null; nest: NestResult | null}

/** The line in the design file an error came from: the first stack frame in build.mjs (or the blob URL a browser
 * loads it from), whatever query string or prefix the loader added. */
export function designLine(stack: string | undefined): number | null {
  for (const l of (stack ?? '').split('\n')) {
    if (!/build\.mjs|blob:/.test(l)) continue;
    const m = /:(\d+):(\d+)\)?\s*$/.exec(l);
    if (m) return Number(m[1]);
  }
  return null;
}

export const errorText = (e: unknown) => {
  if (!(e instanceof Error)) return String(e);
  const line = designLine(e.stack);
  return `${e.message}${line ? ` (build.mjs line ${line})` : ''}`;
};

export function scoreOf(gates: Gate[]): number {
  let s = Infinity;
  for (const g of gates) {
    if (g.level === 'warn') continue;
    if (g.passed) { if (g.margin !== undefined && Number.isFinite(g.margin)) s = Math.min(s, g.margin); }
    else s = Math.min(s, g.margin !== undefined && Number.isFinite(g.margin) ? Math.min(g.margin, 0.999) : 0);
  }
  return s;
}

export function validate(build: BuildFn, brief: Brief, opts: ValidateOpts = {}): Validation {
  const t0 = performance.now(), m = machineFor(brief), gates: Gate[] = [], notes: string[] = [];
  const empty = {size: {w: 0, d: 0, h: 0}, parts: 0, joints: 0, feet: 0, seatHeight: null};
  let d: Design, log: BuildLog | null = null;
  const ctx = {motifs: opts.motifs ?? brief.motifs};
  try {
    // A test model's strength is judged on the full-size stool rebuilt from its log, so the model is built from
    // that same log: the two cannot drift apart.
    if (isModel(brief)) { log = recordBuild(build, m, opts.overrides ?? {}, ctx, errorText); d = buildDesign(replayBuild(log), m, opts.overrides ?? {}, ctx); }
    else d = buildDesign(build, m, opts.overrides ?? {}, ctx);
  } catch (e) {
    const msg = errorText(e);
    gates.push({stage: 'build', name: 'runs', passed: false, detail: msg, calibrated: true});
    return {report: {ok: false, estimated: true, buildError: msg, firstFailing: 'build', gates, loads: '', params: [], joints: [], nest: null, summary: empty, score: 0, notes, ms: performance.now() - t0}, design: null, nest: null};
  }
  gates.push({stage: 'build', name: 'runs', passed: true, detail: `${d.parts.length} parts, ${d.joints.length} joints`, calibrated: true});

  // Geometry: what the SDK found while building.
  for (const i of d.issues) gates.push({stage: 'geometry', name: i.code === 'joint' ? 'joint' : i.code, passed: false, level: i.level, offenders: i.parts?.map(p => d.parts[p]?.name).filter(Boolean).slice(0, 8), detail: i.text, calibrated: true});
  if (!d.issues.some(i => i.level === 'error')) gates.push({stage: 'geometry', name: 'clean', passed: true, detail: 'every overlap is a joint, every part one piece, no web too thin', calibrated: true});
  const seat = d.parts.filter(p => p.role === 'seat' && p.normal === 'z').sort((a, b) => b.offset - a.offset)[0];
  const seatHeight = seat ? seat.offset + seat.t / 2 : null;
  if (brief.seat.heightBand) {
    const [lo, hi] = brief.seat.heightBand, ok = seatHeight !== null && seatHeight >= lo && seatHeight <= hi;
    gates.push({stage: 'geometry', name: 'seat height', passed: ok, value: seatHeight ?? undefined, limit: lo, units: 'mm', detail: seatHeight === null ? 'no seat plate (role "seat", horizontal)' : `seat top at ${seatHeight.toFixed(0)} mm; the brief asks ${lo}–${hi} mm`, calibrated: true});
  }
  const geometryOk = !gates.some(g => g.stage === 'geometry' && !g.passed && g.level !== 'warn');
  let nest: NestResult | null = null, joints: JointResult[] = [], estimated = true, feet = 0, fullSize: FlatReport['fullSize'];
  if (geometryOk) {
    const model = buildModel(d);
    feet = model.feet.length;
    if (brief.base) {
      const {contacts, kind} = brief.base, [lo, hi] = contacts === undefined ? [1, 99] : typeof contacts === 'number' ? [contacts, contacts] : contacts;
      const kinds = new Set(model.feet.map(f => f.kind)), want = kind && kind !== 'any' ? ({points: 'point', edges: 'edge', face: 'face'} as const)[kind] : null;
      const ok = feet >= lo && feet <= hi && (!want || (kinds.size === 1 && kinds.has(want)));
      gates.push({stage: 'geometry', name: 'base', passed: ok, value: feet, detail: `stands on ${feet} ${feet === 1 ? 'foot' : 'feet'} (${[...kinds].join(', ')}); the brief asks ${contacts ?? 'any number'}${want ? ` of kind ${kind}` : ''}`, calibrated: true});
    }
    nest = nestDesign(d, sheetOf(brief));
    const name = new Map(d.parts.map(p => [p.id, p.name]));
    gates.push(nest.fits
      ? {stage: 'nesting', name: 'fits the sheet', passed: true, value: nest.utilization, detail: `every part nests on the ${sheetWords(brief)} (${Math.round(nest.utilization * 100)}% used)`, calibrated: true}
      : {stage: 'nesting', name: 'fits the sheet', passed: false, offenders: nest.unplaced.map(i => name.get(i)!).slice(0, 8), detail: `${nest.unplaced.map(i => name.get(i)).join(', ')} do not fit on the sheet with the others; make parts smaller, fewer, or shapes that nest`, calibrated: true});
    if (!opts.quick) {
      gates.push(...machinability(d).gates);
      gates.push(...assemblyGates(d, planAssembly(d)));
    }
    if (log) {
      const f = fullSizeDesign(log, d, brief, ctx), g = fullSizeGate(f, brief);
      gates.push(g);
      notes.push(fullSizeNote(brief));
      if (f.design && g.passed) {
        const s = strength(f.design, loadCases(fullBrief(brief)), {envelope: !opts.quick});
        gates.push(...s.gates);
        joints = s.joints;
        estimated = s.estimated;
        notes.push(...s.notes);
        // The test plan costs a few more strength runs; search (quick) does without it.
        fullSize = {size: sizeOf(f.design), test: opts.quick ? null : testPlan(log, d, brief, ctx)};
      }
    } else {
      const s = strength(d, loadCases(brief), {envelope: !opts.quick});
      gates.push(...s.gates);
      joints = s.joints;
      estimated = s.estimated;
      notes.push(...s.notes);
    }
  } else {
    notes.push('Later stages were not run: fix the geometry first.');
  }
  for (const t of d.tests) gates.push({stage: 'tests', name: t.name, passed: t.passed, detail: t.detail, calibrated: true});

  const failing = (g: Gate) => !g.passed && g.level !== 'warn';
  const firstFailing = STAGES.find(st => gates.some(g => g.stage === st && failing(g))) ?? null;
  const report: FlatReport = {
    ok: firstFailing === null, estimated, firstFailing, gates, loads: loadsText(brief), params: d.params, joints,
    nest: nest ? {fits: nest.fits, utilization: nest.utilization, unplaced: nest.unplaced.map(i => d.parts.find(p => p.id === i)!.name)} : null,
    summary: {size: sizeOf(d), parts: d.parts.length, joints: d.joints.length, feet, seatHeight},
    score: scoreOf(gates), notes, ...(fullSize ? {fullSize} : {}), ms: performance.now() - t0,
  };
  return {report, design: d, nest};
}

/** The load table a report prints: a test model's is the full-size stool's. */
export const loadsText = (brief: Brief) => (isModel(brief) ? `Full size (the model ×4, 1/2 in plywood):\n${loadTable(loadCases(fullBrief(brief)))}` : loadTable(loadCases(brief)));

const STAGE_LABEL: Record<Stage, string> = {build: 'build', geometry: 'geometry', nesting: 'sheet', fabrication: 'cutting', assembly: 'assembly', stability: 'stability', strength: 'strength', tests: 'your tests'};

/** The report as an agent (or a person at a terminal) should read it. */
export function reportText(r: FlatReport): string {
  const lines: string[] = [];
  const s = r.summary;
  lines.push(r.ok ? `VALID${r.estimated ? ' (estimated: joint strengths are not calibrated)' : ''}` : `NOT VALID: first failing stage is ${STAGE_LABEL[r.firstFailing!]}`);
  if (r.buildError) { lines.push(`build error: ${r.buildError}`); return lines.join('\n'); }
  lines.push(`${Math.round(s.size.w)} × ${Math.round(s.size.d)} × ${Math.round(s.size.h)} mm · ${s.parts} parts · ${s.joints} joints · ${s.feet} ${s.feet === 1 ? 'foot' : 'feet'}${s.seatHeight !== null ? ` · seat top at ${Math.round(s.seatHeight)} mm` : ''}${r.nest ? ` · ${Math.round(r.nest.utilization * 100)}% of the sheet` : ''} · worst margin ${Number.isFinite(r.score) ? r.score.toFixed(2) : '—'}`);
  if (r.fullSize) {
    const f = r.fullSize.size;
    lines.push(`1:4 model of a ${Math.round(f.w)} × ${Math.round(f.d)} × ${Math.round(f.h)} mm full-size stool in 1/2 in plywood; strength and stability below are the full-size stool's`);
  }
  for (const st of STAGES) {
    const gs = r.gates.filter(g => g.stage === st);
    if (!gs.length) continue;
    const bad = gs.filter(g => !g.passed && g.level !== 'warn'), notes = gs.filter(g => !g.passed && g.level === 'warn');
    if (st === r.firstFailing) {
      lines.push(`${STAGE_LABEL[st]}: ✗ ${bad.length} failing`);
      for (const g of bad.slice(0, 20)) lines.push(`  ✗ ${g.name}: ${g.detail ?? ''}${g.calibrated ? '' : ' [UNCALIBRATED]'}`);
      if (bad.length > 20) lines.push(`  … and ${bad.length - 20} more`);
      for (const g of notes.slice(0, 5)) lines.push(`  · ${g.name}: ${g.detail ?? ''}`);
    } else if (bad.length) {
      lines.push(`${STAGE_LABEL[st]}: ✗ ${bad.length} failing (first: ${bad[0].name})`);
    } else {
      lines.push(`${STAGE_LABEL[st]}: ✓${notes.length ? ` (${notes.length} note${notes.length === 1 ? '' : 's'}: ${notes[0].name})` : ''}`);
    }
  }
  if (r.params.length) lines.push(`params: ${r.params.map(p => `${p.name}=${Math.round(p.value * 10) / 10} [${p.min}–${p.max}${p.role === 'sizing' ? ', sizing' : ''}]`).join(', ')}`);
  for (const n of r.notes) lines.push(`note: ${n}`);
  return lines.join('\n');
}
