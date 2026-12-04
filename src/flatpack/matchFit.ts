/**
 * Fit a Match plan to the brief: try each way of building the replica, closest to the picture first, and for each the
 * smallest changes that make it pass (match.ts variantsFor: legs a little further out, feet flared, wider legs),
 * shrinking every size together whenever the parts do not fit the sheet. The first design that passes the full
 * check wins.
 *
 * It runs design files, so it belongs in a builder (a worker that never judges); `load` turns build.mjs into a build
 * function. The judge checks the winner again from its build log before anything is saved.
 */
import type {Brief} from './brief.js';
import {matchSource, scaleParams, variantsFor, type FitSummary, type MatchCandidate, type MatchParams, type MatchPlan} from './match.js';
import type {BuildFn} from './sdk.js';
import {validate, type FlatReport} from './validate.js';

export interface FitResult extends FitSummary {
  source: string;
  report: FlatReport;
  /** Designs tried. */
  tried: number;
  log: string[];
}

const failing = (r: FlatReport) => r.gates.filter(g => !g.passed && g.level !== 'warn').map(g => g.name);

/**
 * How much smaller each try gets, the shortest design worth trying to fit the sheet, and the shortest worth shrinking
 * to for strength (below that, changing the shape is closer to the picture than shrinking it further).
 */
const SHRINK = 0.92, MIN_HEIGHT = 200, MIN_STRONG = 300;

/** The search stops after this many designs or seconds and keeps the closest miss (a phone is slower than a laptop). */
export const MAX_TRIES = 90, MAX_SECONDS = 45;

export async function fitMatch(plan: MatchPlan, brief: Brief, load: (source: string) => Promise<BuildFn>, o: {title?: string; onProgress?: (tried: number, label: string) => void; maxTries?: number; maxSeconds?: number} = {}): Promise<FitResult> {
  const log: string[] = [], t0 = Date.now(), maxTries = o.maxTries ?? MAX_TRIES, maxMs = (o.maxSeconds ?? MAX_SECONDS) * 1000;
  const spent = () => tried >= maxTries || Date.now() - t0 > maxMs;
  let tried = 0, first: FitSummary['first'] = null;
  let best: (Omit<FitSummary, 'ok' | 'first' | 'size' | 'feet'> & {r: FlatReport}) | null = null;
  const run = async (p: MatchParams, quick: boolean) => {
    tried++;
    try { return validate(await load(matchSource(p, o.title)), brief, {quick}).report; } catch (e) {
      log.push(`  build failed: ${e instanceof Error ? e.message : String(e)}`);
      return null;
    }
  };
  const errs = (r: FlatReport) => r.gates.filter(g => !g.passed && g.level !== 'warn');
  const fails = (r: FlatReport, stage: string) => errs(r).some(g => g.stage === stage);
  // The checks that say something about the design (a geometry slip says nothing a person can act on).
  const named = (r: FlatReport) => errs(r).filter(g => g.stage !== 'build' && g.stage !== 'geometry').map(g => g.name);
  // The closest miss: one that builds beats one that does not, then the better worst margin, then fewer fails.
  const rank = (x: FlatReport) => [fails(x, 'build') || fails(x, 'geometry') ? 0 : 1, x.score, -errs(x).length];
  const better = (a: number[], b: number[]) => (a[0] !== b[0] ? a[0] > b[0] : a[1] !== b[1] ? a[1] > b[1] : a[2] > b[2]);
  for (const c of plan.candidates) {
    if (spent()) { log.push(`stopped after ${tried} designs: keeping the closest`); break; }
    // Each try of this layout and what it failed (at the size it ended at); the largest size the sheet took.
    const trail: FitSummary['trail'] = [];
    let sheetK = 1;
    for (const v of variantsFor(plan.start, c)) {
      if (spent()) break;
      o.onProgress?.(tried, `${c.label}: ${v.label}`);
      // Start at the size the sheet last took for this layout: later tries only widen parts.
      let k = sheetK, tabs = v.p.tabs, shrunk: FitSummary['shrunk'] = null, last: string[] = [], fitK: number | null = null;
      for (;;) {
        const p = {...scaleParams(v.p, k), tabs}, r = await run(p, true);
        if (!r) break;
        // The first size on the way down that the sheet takes is the largest it takes.
        if (fitK === null && !fails(r, 'nesting') && !fails(r, 'geometry')) fitK = k;
        if (!best || better(rank(r), rank(best.r))) best = {r, params: p, scale: k, chosen: c, trail: [...trail, {label: v.label, failing: named(r)}], shrunk, sheetScale: fitK ?? k};
        log.push(`${c.label}, ${v.label}, scale ${k.toFixed(2)}${tabs !== v.p.tabs ? `, ${tabs} tab` : ''}: ${r.ok ? 'passes (quick)' : errs(r).map(g => g.name).join('; ')}`);
        if (r.ok) {
          const full = await run(p, false);
          if (full?.ok) {
            log.push('  passes the full check');
            return {ok: true, params: p, scale: k, chosen: c, first, trail: [...trail, {label: v.label, failing: []}], shrunk, sheetScale: fitK ?? k, size: full.summary.size, feet: full.summary.feet, source: matchSource(p, o.title), report: full, tried, log};
          }
          log.push(`  the full check fails: ${full ? errs(full).map(g => g.name).join('; ') : 'build failed'}`);
          last = full ? named(full) : [];
          break;
        }
        if (named(r).length) last = named(r);
        // Parts this small have no room for two tabs side by side: one each, at the same size.
        if (fails(r, 'geometry') && errs(r).some(g => g.name === 'joint') && tabs > 1) { tabs = 1; continue; }
        // Shrink everything together while the sheet is in the way: only a size that fits says anything about the
        // other checks, so they are judged there. Once it fits, shrink further only while just joints or plates are
        // overloaded (shorter levers for the same load), down to a real height; a solver that cannot settle says
        // nothing about size.
        const sheet = fails(r, 'nesting'), strength = !sheet && errs(r).length > 0 && errs(r).every(g => g.stage === 'strength' && g.name !== 'could not settle');
        if ((!sheet && !strength) || fails(r, 'geometry')) break;
        if (p.height * SHRINK < (sheet ? MIN_HEIGHT : MIN_STRONG) || spent()) break;
        shrunk = sheet ? (shrunk ?? 'sheet') : 'strength';
        k *= SHRINK;
      }
      trail.push({label: v.label, failing: last});
      if (fitK !== null) sheetK = fitK;
    }
    if (!first) first = {candidate: c, failing: trail.find(x => x.failing.length)?.failing ?? []};
  }
  const b = best!;
  return {ok: false, params: b.params, scale: b.scale, chosen: b.chosen, first, trail: b.trail, shrunk: b.shrunk, sheetScale: b.sheetScale, size: b.r.summary.size, feet: b.r.summary.feet, source: matchSource(b.params, o.title), report: b.r, tried, log};
}
