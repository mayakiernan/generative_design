/**
 * Repair suggestions in the spirit of Umetani et al. (2012): which numbers move the worst margin most, and by how
 * much they must move to pass. Each parameter is probed at 5%, 15% and 30% of its range both ways (gates switch
 * on and off, so the margin is not smooth enough for one small nudge); parameters are ranked by the best gain a
 * probe found, a probe that passes outright first. The best one, two and three are then moved together toward their
 * improving ends, sampling the move and bisecting for the smallest change that passes.
 * Every suggestion is re-validated in full and carries both the predicted and the verified margin.
 *
 * Geometry changes rebuild the stiffness model, so this uses finite differences rather than Umetani's analytic
 * dx/dγ. Margins are only as good as the gates: joint numbers stay UNCALIBRATED.
 */
import type {Brief} from './brief.js';
import type {BuildFn} from './sdk.js';
import {validate, type FlatReport} from './validate.js';

export interface Suggestion {
  changes: {name: string; from: number; to: number}[];
  /** Worst margin a straight-line extrapolation expects. */
  predicted: number;
  /** Worst margin the full validation found. */
  verified: number;
  passes: boolean;
  text: string;
}

export function suggest(build: BuildFn, brief: Brief, base: FlatReport, overrides: Record<string, number> = {}, maxCombos = 3): Suggestion[] {
  const cur = Object.fromEntries(base.params.map(p => [p.name, overrides[p.name] ?? p.value]));
  const quick = (o: Record<string, number>) => { const r = validate(build, brief, {overrides: o, quick: true}).report; return {score: Number.isFinite(r.score) ? r.score : 10, ok: r.ok}; };
  const s0 = quick(cur).score;
  // Gates switch on and off (a load that stops tipping starts loading the joints), so the worst margin jumps.
  // Probe each number at several distances both ways and keep the direction and slope of the best probe.
  const probes = [-0.3, -0.15, -0.05, 0.05, 0.15, 0.3];
  const slopes = base.params.map(p => {
    let best = {gain: 0, dv: 0, passes: false};
    for (const f of probes) {
      const v = Math.min(p.max, Math.max(p.min, cur[p.name] + f * (p.max - p.min))), dv = v - cur[p.name];
      if (Math.abs(dv) < 1e-9) continue;
      const q = quick({...cur, [p.name]: v}), gain = q.score - s0;
      if ((q.ok && !best.passes) || (q.ok === best.passes && gain > best.gain)) best = {gain, dv, passes: q.ok};
    }
    const g = best.dv ? best.gain / best.dv : 0;
    return {p, g, reach: best.gain + (best.passes ? 10 : 0)};
  }).filter(x => Number.isFinite(x.g) && Math.abs(x.g) > 1e-9 && x.reach > 1e-6).sort((a, b) => b.reach - a.reach);
  const out: Suggestion[] = [];
  for (let n = 1; n <= Math.min(maxCombos, slopes.length); n++) {
    const pick = slopes.slice(0, n);
    const at = (t: number) => ({...cur, ...Object.fromEntries(pick.map(({p, g}) => [p.name, cur[p.name] + t * ((g > 0 ? p.max : p.min) - cur[p.name])]))});
    // Moving all the way can overshoot (a wider footprint stops tipping, then stops fitting the sheet), so sample
    // the move, take the first fraction that passes and bisect back toward zero; failing that, the best score.
    const ts = [0.125, 0.25, 0.375, 0.5, 0.75, 1], tried = ts.map(t1 => ({t: t1, ...quick(at(t1))}));
    const k = tried.findIndex(x => x.ok);
    let t: number;
    if (k >= 0) {
      let lo = k > 0 ? ts[k - 1] : 0, hi = ts[k];
      for (let i = 0; i < 5; i++) { const mid = (lo + hi) / 2; if (quick(at(mid)).ok) hi = mid; else lo = mid; }
      t = hi;
    } else t = tried.reduce((b, x) => (x.score > b.score ? x : b)).t;
    let o = at(t), full = validate(build, brief, {overrides: o}).report;
    // The quick check runs the estimated joint stiffness only; if the full one (softer and stiffer joints too) still
    // fails, keep going a little further along the same move.
    for (let t2 = t + 0.125; k >= 0 && !full.ok && t2 <= 1 + 1e-9; t2 += 0.125) {
      const o2 = at(t2), f2 = validate(build, brief, {overrides: o2}).report;
      if (f2.ok || f2.score > full.score) { o = o2; full = f2; t = t2; }
    }
    const predicted = s0 + pick.reduce((s, {p, g}) => s + g * (o[p.name] - cur[p.name]), 0);
    const changes = pick.map(({p}) => ({name: p.name, from: cur[p.name], to: Math.round(o[p.name] * 10) / 10}));
    out.push({
      changes, predicted, verified: full.score, passes: full.ok,
      text: `${changes.map(c => `${c.name} ${c.from.toFixed(0)} → ${c.to.toFixed(0)}`).join(', ')}: worst margin ${s0.toFixed(2)} → ${full.score.toFixed(2)} (predicted ${predicted.toFixed(2)})${full.ok ? ', passes' : `, still failing at ${full.firstFailing}`}`,
    });
  }
  return out.sort((a, b) => Number(b.passes) - Number(a.passes) || a.changes.length - b.changes.length || b.verified - a.verified);
}
