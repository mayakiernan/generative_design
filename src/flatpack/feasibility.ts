/**
 * Brief feasibility, before any agent runs.
 *
 * Two kinds of reason. HARD bounds hold for any stool the agent could invent: a seat wider than the sheet, or a
 * load the whole sheet could not carry even as ideal uprights. Only these make a brief infeasible. EVIDENCE comes
 * from the reference shapes: how tall each gets on this sheet and how its own hand calculations look. The reference
 * shapes are probes, not bounds, so when none of them works the verdict is 'doubtful', never 'infeasible'.
 * Every reason says what it compared and where the number came from (physics, a standard, the brief, or policy).
 *
 * Height is a result, not a gate: for each reference shape the tallest version that builds cleanly and nests on the
 * sheet is found by search. A height band applies only when the brief sets one.
 */
import {ARCHETYPES} from './archetypes.js';
import {machineFor, sheetOf, sheetWords, type Brief, type SheetSpec} from './brief.js';
import {loadCases, type LoadCase} from './loads.js';
import {calibrated, plyFor, type MachineProfile} from './machine.js';
import {nest, usableShape, type NestResult} from './nest.js';
import {material} from './part.js';
import {area, bounds} from './region.js';
import {buildDesign, type BuildFn, type Design} from './sdk.js';

export interface Reason {
  check: string;
  passed: boolean;
  demand: number | null;
  capacity: number | null;
  units: string;
  source: 'physics' | 'standard' | 'brief' | 'policy';
  /** 'hard' holds for any design; 'evidence' is about one reference shape. */
  severity: 'hard' | 'evidence';
  text: string;
}

export interface ShapeFit {name: string; feet: string; hMax: number | null; atCap: boolean; design: Design | null; nest: NestResult | null; reasons: Reason[]}

export interface Feasibility {
  /** False only when a hard bound fails. */
  ok: boolean;
  verdict: 'feasible' | 'doubtful' | 'infeasible';
  /** Best height found over all reference shapes (mm), or null if nothing fits. */
  hMax: number | null;
  shapes: ShapeFit[];
  reasons: Reason[];
  loads: LoadCase[];
  machine: MachineProfile;
}

export function nestDesign(d: Design, sheet: SheetSpec): NestResult {
  return nest(d.parts.map(p => ({id: p.id, name: p.name, region: material(p), grain: p.grain})), sheet, d.machine);
}

function tryHeight(build: BuildFn, m: MachineProfile, overrides: Record<string, number>, sheet: SheetSpec) {
  const d = buildDesign(build, m, overrides);
  if (d.issues.some(i => i.level === 'error')) return {d, n: null as NestResult | null, ok: false};
  const n = nestDesign(d, sheet);
  return {d, n, ok: n.fits};
}

/** Tallest version of a shape that builds and nests: tried with its own sizes and with sizing params at minimum. */
export function tallest(build: BuildFn, m: MachineProfile, sheet: SheetSpec, steps = 9) {
  const probe = buildDesign(build, m);
  const hp = probe.params.find(p => p.name === 'height');
  if (!hp) return null;
  const mins = Object.fromEntries(probe.params.filter(p => p.role === 'sizing').map(p => [p.name, p.min]));
  let winner: (ReturnType<typeof tryHeight> & {h: number | null}) | null = null;
  for (const sizing of [{}, mins]) {
    // Failure is not always monotonic at the low end (a part may need height to have room for its tabs), so sample
    // the range first, then bisect between the highest working sample and the next one up.
    const samples = Array.from({length: 7}, (_, k) => hp.min + ((hp.max - hp.min) * k) / 6);
    const tried = samples.map(h => ({h, r: tryHeight(build, m, {...sizing, height: h}, sheet)}));
    const okIdx = tried.map((x, i) => (x.r.ok ? i : -1)).filter(i => i >= 0);
    let h: number | null = null, best = tried[0].r;
    if (okIdx.length) {
      const k = okIdx[okIdx.length - 1];
      best = tried[k].r; h = tried[k].h;
      if (k < tried.length - 1) {
        let lo = tried[k].h, hi = tried[k + 1].h;
        for (let i = 0; i < steps - 3; i++) {
          const mid = (lo + hi) / 2, r = tryHeight(build, m, {...sizing, height: mid}, sheet);
          if (r.ok) { lo = mid; best = r; h = mid; } else hi = mid;
        }
      }
    }
    if (!winner || (h !== null && (winner.h === null || h > winner.h))) winner = {...best, h};
  }
  return winner;
}

/** Optimistic structural bounds for one built design under the brief's loads. */
export function handCalcs(d: Design, loads: LoadCase[]): Reason[] {
  const ply = plyFor(d.machine), t = d.t, out: Reason[] = [];
  const V = Math.max(...loads.map(c => c.vertical.N));
  // Uprights as pinned–pinned columns (every joint is a hinge), at their average width, mean stiffness along grain.
  const supports = d.parts.filter(p => p.role === 'support' && p.normal !== 'z');
  let pcr = 0;
  for (const p of supports) {
    const m = material(p), b = bounds(m), h = b.hi[1] - b.lo[1];
    if (h <= 0) continue;
    const width = area(m) / h, I = (width * t ** 3) / 12;
    pcr += (Math.PI ** 2 * ply.Etc[0] * I) / (h * h);
  }
  if (supports.length) out.push({check: 'upright buckling (optimistic)', passed: pcr >= V, demand: V, capacity: pcr, units: 'N', source: 'physics', severity: 'evidence', text: `uprights buckle out of plane at about ${(pcr / 1000).toFixed(1)} kN together (pinned ends, mean stiffness, no factor) against ${(V / 1000).toFixed(2)} kN on the seat`});
  // Everything on the seat goes down through joints under it: their shoulder bearing, all at once.
  const seatIds = new Set(d.parts.filter(p => p.role === 'seat').map(p => p.id));
  const bearing = d.joints.filter(j => seatIds.has(j.host)).flatMap(j => j.capacity.filter(c => c.mode === 'shoulder bearing')).reduce((s, c) => s + c.value, 0);
  if (seatIds.size) out.push({check: 'seat joints in bearing (optimistic)', passed: bearing >= V, demand: V, capacity: bearing, units: 'N', source: 'physics', severity: 'evidence', text: `the joints under the seat bear about ${(bearing / 1000).toFixed(1)} kN in total (design values, UNCALIBRATED) against ${(V / 1000).toFixed(2)} kN`});
  return out;
}

/**
 * Hard bounds, true of any design on this sheet. Load: the whole usable sheet as ideal uprights (fixed at both ends,
 * mean stiffness along the grain, no factor) at the lowest height the brief allows (its band, else 150 mm), against
 * the largest vertical load. Size: a seat wider than the usable sheet cannot be cut from it.
 */
export function hardBounds(brief: Brief, m: MachineProfile, loads: LoadCase[]): Reason[] {
  const out: Reason[] = [], ply = plyFor(m), t = m.tMeasured ?? m.tNominal;
  // An outlined sheet (an offcut, a disc) uses its own usable area; its bounds stay the optimistic size limit.
  const uw = brief.sheet.w - 2 * m.edgeMargin, uh = brief.sheet.h - 2 * m.edgeMargin, shape = usableShape(sheetOf(brief), m), A = shape ? area(shape) : uw * uh;
  const h = brief.seat.heightBand?.[0] ?? 150, V = Math.max(...loads.map(c => c.vertical.N));
  const B = A / h, I = (B * t ** 3) / 12, pcr = (4 * Math.PI ** 2 * ply.Etc[0] * I) / (h * h);
  out.push({check: 'sheet can carry the load', passed: pcr >= V, demand: V, capacity: pcr, units: 'N', source: 'physics', severity: 'hard', text: `even the whole sheet as ideal ${h.toFixed(0)} mm uprights buckles at about ${(pcr / 1000).toFixed(0)} kN against ${(V / 1000).toFixed(2)} kN`});
  if (brief.seat.minWidth) out.push({check: 'seat fits the sheet', passed: brief.seat.minWidth <= Math.min(uw, uh), demand: brief.seat.minWidth, capacity: Math.min(uw, uh), units: 'mm', source: 'brief', severity: 'hard', text: `a ${brief.seat.minWidth.toFixed(0)} mm seat against ${Math.min(uw, uh).toFixed(0)} mm of usable sheet`});
  return out;
}

export function feasibility(brief: Brief, shapes: Record<string, {build: BuildFn; feet: string}> = ARCHETYPES, onProgress?: (done: number, total: number, name: string) => void): Feasibility {
  const m = machineFor(brief), loads = loadCases(brief);
  const sheet = sheetOf(brief);
  const results: ShapeFit[] = [];
  const entries = Object.entries(shapes);
  for (const [k, [name, {build, feet}]] of entries.entries()) {
    onProgress?.(k, entries.length, name);
    const r = tallest(build, m, sheet);
    const reasons: Reason[] = [];
    if (!r || r.h === null) {
      const why = r?.d.issues.find(i => i.level === 'error')?.text ?? (r?.n && !r.n.fits ? `${r.n.unplaced.length} part(s) do not fit on the sheet` : 'no height parameter');
      reasons.push({check: 'reference shape fits', passed: false, demand: null, capacity: null, units: '', source: 'physics', severity: 'evidence', text: `this reference shape (${name}) works at no height in its range on a ${sheetWords(brief)}: ${why}`});
      results.push({name, feet, hMax: null, atCap: false, design: r?.d ?? null, nest: r?.n ?? null, reasons});
      continue;
    }
    const cap = r.d.params.find(p => p.name === 'height')?.max ?? Infinity, atCap = r.h >= cap - 1e-6;
    reasons.push({check: 'reference shape fits', passed: true, demand: null, capacity: r.h, units: 'mm', source: 'physics', severity: 'evidence', text: atCap
      ? `the ${name} nests at ${r.h.toFixed(0)} mm, the top of its height range, using ${((r.n?.utilization ?? 0) * 100).toFixed(0)}% of the usable sheet; the sheet does not limit it`
      : `the ${name} nests up to a seat height of ${r.h.toFixed(0)} mm (${((r.n?.utilization ?? 0) * 100).toFixed(0)}% of the usable sheet)`});
    if (brief.seat.heightBand) {
      const [lo] = brief.seat.heightBand;
      reasons.push({check: 'seat height band', passed: r.h >= lo, demand: lo, capacity: r.h, units: 'mm', source: 'brief', severity: 'evidence', text: `the brief asks for a seat at ${brief.seat.heightBand.join('–')} mm; the ${name} reaches ${atCap ? 'at least ' : ''}${r.h.toFixed(0)} mm`});
    }
    reasons.push(...handCalcs(r.d, loads));
    results.push({name, feet, hMax: r.h, atCap, design: r.d, nest: r.n, reasons});
  }
  const viable = results.filter(s => s.hMax !== null && s.reasons.every(x => x.passed));
  const reasons: Reason[] = hardBounds(brief, m, loads);
  if (brief.load.kind === 'seated-adult' && !calibrated(m)) reasons.push({check: 'calibrated joints', passed: true, demand: null, capacity: null, units: '', source: 'policy', severity: 'evidence', text: 'joint strengths are UNCALIBRATED, so a seated-adult design can only reach an estimated pass; do not sit on it until coupons are cut and tested'});
  const hardFail = reasons.some(r => r.severity === 'hard' && !r.passed);
  if (!hardFail && !viable.length) reasons.push({check: 'a reference shape works', passed: false, demand: null, capacity: null, units: '', source: 'physics', severity: 'evidence', text: 'none of the reference shapes fits this sheet and clears its own checks; a new design may still, but expect a hard search'});
  const hMax = viable.length ? Math.max(...viable.map(s => s.hMax!)) : null;
  return {ok: !hardFail, verdict: hardFail ? 'infeasible' : viable.length ? 'feasible' : 'doubtful', hMax, shapes: results, reasons, loads, machine: m};
}
