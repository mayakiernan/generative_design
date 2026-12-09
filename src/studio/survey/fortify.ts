/**
 * Strength step plumbing for the survey (crossed and parallel stools; asymmetrical ones use asymAgent.ts): the solver
 * workers, moving between a part's coordinates and its drawing pad's, and strengthening a stool. As on Stools v2
 * (src/studio/stools2/fortify.ts, which this follows), strengthening measures before it asks: every change the
 * designer allows is tried on the solver (src/stools2/strengthen.ts), the agent chooses from those measured options,
 * and its choice is re-checked and kept only if it is better. The survey checks sitting still only, asks its own op
 * (surveyFortify, for plain replies) and words its notes for a participant.
 */
import {bounds} from '../../flatpack/region';
import {build, drawSig, simplifyLine, type Addition, type Build, type Inputs, type Layout, type Pt, sheetsOf, materialOf, methodOf, bitOf} from '../../stools2/engine';
import type {StrengthResult} from '../../stools2/solver';
import {speciesOf} from '../../stools2/materials';
import {applyMoves, changeText, errorsOf, modeChanges, modesOf, pct, regressions, scoreOf, searchPlan, thickerStock, toPad, type Change, type Design, type Move} from '../../stools2/strengthen';
import type {ChatLine, Design2} from './store';
import type {StrengthReply, StrengthRequest} from './strengthWorker';

export {legMmToPad, seatMmToPad, toPad} from '../../stools2/strengthen';

/** Grid spacing for a quick (coarse) solve: about four times faster, good for ranking changes, not for levels. */
export const COARSE_MESH = {seat: 14, plane: 9};
/** Strengthening aims for the worst spot at or under this (a little margin under the material's strength). */
export const PLAN_TARGET = 0.95;

// ---------------------------------------------------------------- the solver workers

interface Job {msg: Omit<StrengthRequest, 'id'>; resolve: (r: StrengthResult) => void; reject: (e: Error) => void; signal?: AbortSignal}
interface Slot {w: Worker; job: (Job & {id: number}) | null}
let slots: Slot[] = [], next = 1;
const queue: Job[] = [];
function startPool() {
  // A few workers, so strengthening can try changes side by side (each loads its own geometry kernel). Each takes one
  // request at a time from our queue, so a stopped run's queued solves can be dropped instead of blocking the heat map.
  const n = Math.max(1, Math.min(3, ((typeof navigator !== 'undefined' && navigator.hardwareConcurrency) || 2) - 1));
  slots = Array.from({length: n}, () => {
    const s: Slot = {w: new Worker(new URL('./strengthWorker.ts', import.meta.url), {type: 'module'}), job: null};
    s.w.onmessage = ({data}: MessageEvent<StrengthReply>) => {
      const job = s.job;
      s.job = null;
      if (job && job.id === data.id) { if (data.ok) job.resolve(data.result); else job.reject(new Error(data.error)); }
      pump();
    };
    s.w.onerror = event => {
      const jobs = [...slots.flatMap(x => (x.job ? [x.job] : [])), ...queue.splice(0)];
      for (const x of slots) x.w.terminate();
      slots = [];
      for (const j of jobs) j.reject(new Error(event.message || 'The strength check could not start.'));
    };
    return s;
  });
}
function pump() {
  for (const s of slots) {
    if (s.job) continue;
    let job = queue.shift();
    while (job?.signal?.aborted) { job.reject(new DOMException('Stopped.', 'AbortError') as unknown as Error); job = queue.shift(); }
    if (!job) return;
    s.job = {...job, id: next++};
    s.w.postMessage({...job.msg, id: s.job.id} satisfies StrengthRequest);
  }
}
export function runStrength(inp: Inputs, lay: Layout, weightN: number, mesh?: {seat?: number; plane?: number}, signal?: AbortSignal): Promise<StrengthResult> {
  if (!slots.length) startPool();
  return new Promise((resolve, reject) => {
    const job: Job = {msg: {inp, lay, weightN, mesh}, resolve, reject, signal};
    // The heat map's own check goes first: it is what the designer is looking at.
    if (signal) queue.push(job); else queue.unshift(job);
    signal?.addEventListener('abort', () => { const i = queue.indexOf(job); if (i >= 0) { queue.splice(i, 1); reject(new DOMException('Stopped.', 'AbortError')); } }, {once: true});
    pump();
  });
}

export const LB = 4.44822;
export const DEFAULT_WEIGHT_LB = 240;

// ---------------------------------------------------------------- the agent's answer

const LOCK_OF: Record<string, string> = {spread: 'spacing', slide: 'spacing', turn: 'spacing', stretcher: 'stretcher', tusk: 'keys', seatScale: 'seatSize'};
/** Layout numbers a crossed stool does not have. */
const PARALLEL_ONLY = new Set(['spread', 'stretcher', 'tusk']);

export interface FortifyAnswer {
  moves: string[];
  adds: (Omit<Addition, 'sig'> & {why?: string})[];
  layout: Partial<Record<'spread' | 'slide' | 'turn' | 'stretcher' | 'tusk' | 'seatScale' | 'tabs', unknown>>;
  reply: string; cost: number;
}

const clamp = (v: number, lo: number, hi: number) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : lo);

/** Apply an answer: menu moves by id, then any layout numbers and additions it asked for besides. Locked aspects,
 * protected shapes and numbers this kind of stool does not have are refused; sizes are clamped. */
export function applyAnswer(d: Pick<Design2, 'inputs' | 'layout' | 'locks'>, a: Pick<FortifyAnswer, 'moves' | 'adds' | 'layout'>, menu: Move[] = []): {inputs: Inputs; layout: Layout; refused: string[]; used: Move[]; unknown: string[]} {
  const locks = new Set<string>(d.locks ?? []), refused: string[] = [];
  const moved = applyMoves({inputs: d.inputs, layout: d.layout!}, menu, a.moves ?? []);
  const lay = {...moved.d.layout};
  const crossed = d.inputs.structure !== 'parallel';
  for (const [k, v] of Object.entries(a.layout ?? {})) {
    if (v === null || v === undefined) continue;
    if (LOCK_OF[k] && locks.has(LOCK_OF[k])) { refused.push(`left ${k} alone (locked)`); continue; }
    if (crossed && PARALLEL_ONLY.has(k)) {
      if (k !== 'stretcher' || (v as {on?: boolean}).on) refused.push(`no ${k === 'tusk' ? 'keys' : k === 'stretcher' ? 'crossbar' : k} on a crossed stool`);
      continue;
    }
    if (k === 'spread' || k === 'slide') (lay as Record<string, unknown>)[k] = clamp(Number(v), k === 'spread' ? 1 : -20, 40);
    else if (k === 'seatScale') lay.seatScale = clamp(Number(v), 0.5, 2);
    else if (k === 'turn' || k === 'tusk') (lay as Record<string, unknown>)[k] = !!v;
    else if (k === 'tabs') lay.tabs = ([1, 2, 3] as const).includes(v as 1) ? (v as 1 | 2 | 3) : lay.tabs;
    else if (k === 'stretcher' && typeof v === 'object') { const s = v as Layout['stretcher']; lay.stretcher = {on: !!s.on, bottom: clamp(s.bottom, 0, d.inputs.heightIn), top: clamp(s.top, 0, d.inputs.heightIn), along: s.along == null ? lay.stretcher.along : clamp(s.along, -20, 20)}; }
  }
  const adds: Addition[] = [...(moved.d.inputs.adds ?? [])];
  for (const x of a.adds ?? []) {
    if (x.target === 'seat' && locks.has('seatShape')) { refused.push('no additions to the seat (its shape is locked)'); continue; }
    if (x.target === 'leg' && locks.has('legShape')) { refused.push('no additions to the leg pane (its shape is locked)'); continue; }
    const sig = drawSig(x.target === 'seat' ? d.inputs.seat : d.inputs.leg);
    const at = x.at as unknown as {x: number; y: number} | [number, number];
    const ax = Array.isArray(at) ? at[0] : at.x, ay = Array.isArray(at) ? at[1] : at.y;
    if (!Number.isFinite(ax) || !Number.isFinite(ay)) continue;
    adds.push({target: x.target, kind: x.kind === 'fill' ? 'fill' : 'thicken', at: [Number(ax), Number(ay)], r: clamp(x.r, 0.5, 4), amount: clamp(x.amount, 0.1, 1.5), sig});
  }
  return {inputs: {...moved.d.inputs, adds}, layout: lay, refused: [...new Set(refused)], used: moved.used, unknown: moved.unknown};
}

// ---------------------------------------------------------------- asking

const r2 = (v: number) => Math.round(v * 100) / 100;

export interface Measured {
  now: {mode: string; level: string}[];
  menu: {id: string; change: string; cost: number; worst: string; effect: string; error?: string}[];
  plan: {ids: string[]; worst: string; effect: string; worse: string};
  stock: {label: string; worst: string}[];
}

/** The request the agent sees: the stool, its check, what has been measured, the talk so far. */
export function fortifyBody(d: Design2, b: Build, res: StrengthResult, measured: Measured | null, history: ChatLine[], message: string, feedback: string[]) {
  const inp = d.inputs, lay = d.layout!;
  const outline = (pts: Pt[]) => simplifyLine([...pts, pts[0]], 0.05).slice(0, 200).map(([x, y]) => [r2(x), r2(y)] as [number, number]);
  const sb = bounds([inp.seat!.map(p => [p[0], p[1]] as [number, number])]), lb = bounds([inp.leg!.map(p => [p[0], p[1]] as [number, number])]);
  const sigS = drawSig(inp.seat), sigL = drawSig(inp.leg);
  return {
    op: 'surveyFortify' as const,
    material: {tMm: inp.tMm, heightIn: inp.heightIn, structure: inp.structure === 'crossed' ? 'crossed' as const : 'parallel' as const, material: materialOf(inp), ...(materialOf(inp) === 'hardwood' ? {species: speciesOf(inp)} : {}), stock: res.stock, method: methodOf(inp), bitMm: bitOf(inp), sheetW: inp.sheetW, sheetH: inp.sheetH, sheets: sheetsOf(inp)},
    weightLb: Math.round(res.weightN / LB),
    seat: {outline: outline(inp.seat!), width: r2(sb.hi[0] - sb.lo[0]), depth: r2(sb.hi[1] - sb.lo[1])},
    leg: {outline: outline(inp.leg!), width: r2(lb.hi[0] - lb.lo[0]), height: r2(lb.hi[1] - lb.lo[1])},
    layout: lay as unknown as Record<string, unknown>,
    locks: d.locks ?? [],
    protect: (inp.protect ?? []).filter(p => p.sig === (p.target === 'seat' ? sigS : sigL)).map(p => ({target: p.target, box: p.box.map(r2) as [number, number, number, number]})),
    adds: (inp.adds ?? []).filter(a => a.sig === (a.target === 'seat' ? sigS : sigL)).map(a => ({target: a.target, kind: a.kind, at: a.at.map(r2) as [number, number], r: r2(a.r), amount: r2(a.amount)})),
    cases: res.cases.map(c => ({id: c.id, label: c.label, worst: r2(c.worst), tips: c.tips, hotspots: c.hotspots.slice(0, 8).map(h => {
      const p = b.parts[h.part], w = toPad(b, lay, p, h.at);
      return {part: p.name, role: p.role, where: w.pt.map(r2) as [number, number], frame: w.frame === 'part' ? `${p.name}'s own (inches)` : `${w.frame} pad (inches)`, util: r2(h.util), mode: h.mode, text: h.text.slice(0, 300)};
    })})),
    ...(measured ?? {}),
    feedback,
    history: history.slice(-12).map(h => ({role: h.role, text: h.text.slice(0, 2000)})),
    message,
  };
}
export type FortifyBody = ReturnType<typeof fortifyBody>;

export async function askFortify(body: FortifyBody, signal?: AbortSignal): Promise<FortifyAnswer> {
  const r = await fetch('/api/stools', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body), signal});
  const j = await r.json().catch(() => ({error: `The server answered ${r.status}.`}));
  if (!r.ok) throw new Error(j.error ?? `The server answered ${r.status}.`);
  return {moves: j.moves ?? [], adds: j.adds ?? [], layout: j.layout ?? {}, reply: j.reply ?? '', cost: j.cost ?? 0};
}

// ---------------------------------------------------------------- strengthening

export interface RunDeps {
  /** Solve a design: coarse to rank changes, fine for the real check (the Strength step's own figures). */
  solve: (d: Design, coarse: boolean) => Promise<StrengthResult>;
  ask: (body: FortifyBody, signal?: AbortSignal) => Promise<FortifyAnswer>;
  build?: (d: Design) => Build;
  onProgress?: (text: string) => void;
  signal?: AbortSignal;
}
export interface RunOutcome {
  /** Whether the stool changed. When false, inputs and layout are the original's. */
  applied: boolean;
  inputs: Inputs; layout: Layout;
  before: StrengthResult; after: StrengthResult;
  /** The agent's words, then the re-checked numbers. */
  reply: string; cost: number;
  changes: Change[]; worse: Change[];
  planIds: string[]; chosen: string[]; refused: string[];
}

/**
 * Strengthen a stool: measure every allowed change and build a plan, ask the agent to choose (usually the plan, or
 * what the designer asked for), re-check its choice, give it one chance to fix a choice that measures worse than the
 * plan or breaks a rule, and keep the original unless the result is better. Shared by the page and the bench.
 */
export async function strengthenRun(d: Design2, b: Build, res: StrengthResult, history: ChatLine[], message: string, deps: RunDeps): Promise<RunOutcome> {
  const base: Design = {inputs: d.inputs, layout: d.layout!};
  const bld = deps.build ?? ((x: Design) => build(x.inputs, x.layout));
  const baseErr = new Set(errorsOf(b)), baseScore = scoreOf(res);
  const say = deps.onProgress ?? (() => {});
  say('Trying the changes you allow…');
  const {probes, plan, moves} = await searchPlan({d: base, b, res, locks: d.locks ?? [], build: bld, solve: deps.solve, signal: deps.signal, target: PLAN_TARGET,
    onProgress: (k, n) => say(`Trying the changes you allow… ${k} of about ${n}`)});
  const stock: Measured['stock'] = [];
  if (plan.res.worst > 1) {
    say('Checking thicker wood…');
    // Each size up checked side by side.
    const sized = await Promise.all(thickerStock(d.inputs).map(async (t, i) => {
      const d2: Design = {inputs: {...plan.d.inputs, tMm: t.mm}, layout: plan.d.layout};
      let r = await deps.solve(d2, false), extra: Move[] = [];
      if (r.blocked) return null;
      // Thicker stock may want a different layout (the thin-stock plan can trade tipping for seat bending): re-plan
      // briefly for the next size up, so the suggestion is one the designer can act on.
      if (i === 0 && r.worst > PLAN_TARGET) {
        const sub = await searchPlan({d: d2, b: bld(d2), res: r, locks: d.locks ?? [], build: bld, solve: deps.solve, signal: deps.signal, target: PLAN_TARGET, maxSteps: 3});
        if (sub.plan.score < scoreOf(r)) { r = sub.plan.res; extra = sub.plan.moves; }
      }
      const how = [plan.moves.length ? 'with the plan' : '', extra.length ? `and also: ${extra.map(m => m.label).join('; ')}` : ''].filter(Boolean).join(' ');
      return {label: `${t.label} ${materialOf(d.inputs)}${how ? `, ${how}` : ''}`, worst: pct(r.worst)};
    }));
    for (const x of sized) if (x) stock.push(x);
  }
  const fb = modesOf(res);
  const measured: Measured = {
    now: Object.entries(fb).filter(([, u]) => u > 0.35).sort((p, q) => q[1] - p[1]).map(([mode, u]) => ({mode, level: pct(u)})),
    menu: probes.slice(0, 40).map(p => ({id: p.id, change: p.label.slice(0, 200), cost: p.cost, worst: pct(p.worst), effect: (changeText(p.changes) || 'no change to any weak spot').slice(0, 400), ...(p.error ? {error: p.error.slice(0, 200)} : {})})),
    plan: {ids: plan.moves.map(m => m.id), worst: pct(plan.res.worst), effect: (changeText(modeChanges(res, plan.res)) || 'nothing changes').slice(0, 600), worse: changeText(regressions(res, plan.res)).slice(0, 400)},
    stock,
  };

  const tryAnswer = async (a: FortifyAnswer) => {
    const ap = applyAnswer(d, a, moves), cand: Design = {inputs: ap.inputs, layout: ap.layout};
    const fresh = errorsOf(bld(cand)).filter(e => !baseErr.has(e));
    const r = fresh.length ? null : await deps.solve(cand, false);
    return {a, ap, cand, res: r, fresh, score: fresh.length ? Infinity : scoreOf(r)};
  };
  let cost = 0;
  say('Asking the agent…');
  const a1 = await deps.ask(fortifyBody(d, b, res, measured, history, message, []), deps.signal);
  cost += a1.cost;
  say('Re-checking its choice…');
  let best = await tryAnswer(a1);
  const planScore = plan.score;
  const problems = (t: typeof best) => [
    ...t.fresh.map(e => `It breaks a rule the design kept before: ${e}`),
    ...(t.res?.blocked ? [`The stool cannot be checked after it: ${t.res.blocked}`] : []),
    ...(t.ap.unknown.length ? [`These ids are not on the menu: ${t.ap.unknown.join(', ')}.`] : []),
    ...(!message && plan.moves.length && t.score > planScore * 1.03 && (t.res?.worst ?? Infinity) > PLAN_TARGET ? [`It measures worse than the plan: worst ${pct(t.res?.worst ?? Infinity)} (${changeText(modeChanges(res, t.res)) || 'no change'}); the plan (${plan.moves.map(m => m.id).join(', ')}) measures ${pct(plan.res.worst)}.`] : []),
  ];
  const p1 = problems(best);
  if (p1.length) {
    say('Its choice fell short; asking again…');
    const fbText = [`Your choice (${best.ap.used.map(m => m.id).join(', ') || 'no menu ids'}) was re-checked.`, ...p1, ...best.ap.refused.map(x => `Refused: ${x}.`)];
    const a2 = await deps.ask(fortifyBody(d, b, res, measured, [...history, ...(message ? [{role: 'user' as const, text: message}] : []), {role: 'agent', text: a1.reply}], 'Your last choice measured worse than the plan or broke a rule: fix it.', fbText), deps.signal);
    cost += a2.cost;
    const t2 = await tryAnswer(a2);
    if (t2.score < best.score || (t2.score === best.score && t2.ap.used.length < best.ap.used.length)) best = t2;
  }

  // Keep the original unless the result is better, or, when the designer asked for it, no worse.
  const sameAdds = (x: Inputs) => JSON.stringify(x.adds ?? []);
  const changed = JSON.stringify(best.cand.layout) !== JSON.stringify(base.layout) || sameAdds(best.cand.inputs) !== sameAdds(base.inputs);
  const ok = changed && !best.fresh.length && !!best.res && !best.res.blocked && (best.score < baseScore * 0.99 || (!!message && best.score <= baseScore * 1.02));
  const after = ok ? best.res! : res;
  const changes = ok ? modeChanges(res, after) : [], worse = ok ? regressions(res, after) : [];
  // Plain notes for a participant: the page shows the before and after levels itself.
  const notes: string[] = [];
  if (ok) {
    if (worse.length) notes.push('Another part got a little weaker, but the stool is stronger overall.');
  } else if (!changed) notes.push('Nothing was changed.');
  else if (best.fresh.length) notes.push('Nothing was changed: that change would have made the stool impossible to build.');
  else if (best.res?.blocked) notes.push('Nothing was changed: that change would have left a part in pieces.');
  else notes.push('Nothing was changed: on checking again, it was not stronger.');
  if (best.ap.refused.length) notes.push('What you asked to keep was kept.');
  return {applied: ok, inputs: ok ? best.cand.inputs : d.inputs, layout: ok ? best.cand.layout : d.layout!, before: res, after,
    reply: [best.a.reply.trim(), ...notes].filter(Boolean).join(' '), cost, changes, worse,
    planIds: plan.moves.map(m => m.id), chosen: best.ap.used.map(m => m.id), refused: best.ap.refused};
}
