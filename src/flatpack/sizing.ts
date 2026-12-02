/**
 * Sizing: the harness, not the designer, picks the numbers marked `role: 'sizing'`. Each one goes to the least
 * material that still passes every gate: a coarse sweep of its range, then bisection next to the first passing
 * value. Search uses the quick validation (estimated joint stiffness only); the result is checked with the full one
 * and stepped up if the stiffness envelope needs more.
 */
import type {Brief} from './brief.js';
import {material} from './part.js';
import {area} from './region.js';
import type {BuildFn, Design} from './sdk.js';
import {validate, type FlatReport} from './validate.js';

export interface SizingResult {
  ok: boolean;
  overrides: Record<string, number>;
  before: {area: number; score: number};
  after: {area: number; score: number};
  report: FlatReport;
  log: string[];
}

const areaOf = (d: Design | null) => (d ? d.parts.reduce((s, p) => s + area(material(p)), 0) : Infinity);

export function size(build: BuildFn, brief: Brief, start: Record<string, number> = {}): SizingResult {
  const log: string[] = [], overrides = {...start};
  const first = validate(build, brief, {overrides, quick: true});
  const sizing = first.report.params.filter(p => p.role === 'sizing');
  const before = {area: areaOf(first.design), score: first.report.score};
  const passes = (o: Record<string, number>) => validate(build, brief, {overrides: o, quick: true}).report.ok;
  for (const p of sizing) {
    const at = (v: number) => ({...overrides, [p.name]: v});
    const grid = Array.from({length: 7}, (_, k) => p.min + ((p.max - p.min) * k) / 6);
    const k = grid.findIndex(v => passes(at(v)));
    if (k < 0) { log.push(`${p.name}: no value in ${p.min}–${p.max} passes on its own; left at ${overrides[p.name] ?? p.value}`); continue; }
    let lo = k > 0 ? grid[k - 1] : p.min, hi = grid[k];
    if (k > 0) for (let i = 0; i < 5; i++) { const mid = (lo + hi) / 2; if (passes(at(mid))) hi = mid; else lo = mid; }
    overrides[p.name] = Math.round(hi * 10) / 10;
    log.push(`${p.name}: ${p.value} → ${overrides[p.name]} (least that passes)`);
  }
  // The full check runs the stiffness envelope too; step sizing numbers up until it passes.
  let full = validate(build, brief, {overrides});
  for (let round = 0; round < 4 && !full.report.ok && sizing.length; round++) {
    for (const p of sizing) overrides[p.name] = Math.min(p.max, (overrides[p.name] ?? p.value) + (p.max - p.min) / 8);
    full = validate(build, brief, {overrides});
    log.push(`full check failed (${full.report.firstFailing}); stepped sizing up: ${sizing.map(p => `${p.name}=${overrides[p.name]}`).join(', ')}`);
  }
  return {ok: full.report.ok, overrides, before, after: {area: areaOf(full.design), score: full.report.score}, report: full.report, log};
}
