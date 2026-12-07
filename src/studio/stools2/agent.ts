/**
 * Asking Claude for a layout. The page measures the two drawings and sends only numbers; the answer is a layout,
 * which is clamped to sane ranges and rebuilt here. If the rebuilt stool has errors, Claude is told them once.
 */
import {bounds, stripIntervals} from '../../flatpack/region';
import {arrangementOf, build, connectorModeOf, defaultLayout, drawnRegion, errors, feetOf, flatEdges, IN, prepareDrawnPanel, prepareLeg, simplifyLine, type Inputs, type Layout, type Pt, sheetsOf, materialOf, methodOf, bitOf} from '../../stools2/engine';
import type {ChatLine} from './store';

const r2 = (v: number) => Math.round(v * 100) / 100;
const inch = (iv: [number, number][]) => iv.slice(0, 12).map(([a, b]) => [r2(a / IN), r2(b / IN)] as [number, number]);

export function agentContext(inp: Inputs) {
  const seat = drawnRegion(inp.seat, IN, inp.seatHoles)!, sb = bounds(seat);
  const under = inp.heightIn * IN - inp.tMm;
  const leg = (inp.fullSize ? prepareDrawnPanel(inp.leg, under, 1, inp.legHoles) : prepareLeg(inp.leg, under, true, inp.legHoles))!, lb = bounds(leg.region);
  const outline = (pts: Pt[]) => simplifyLine([...pts, pts[0]], 0.04).slice(0, 200).map(([x, y]) => [r2(x), r2(y)] as [number, number]);
  const legPts = leg.region.reduce((a, l) => (l.length > a.length ? l : a), leg.region[0]).map(([x, y]) => [x / IN, y / IN] as Pt);
  const solidAt: {u: number; z: [number, number][]}[] = [];
  for (let u = Math.ceil(lb.lo[0] / IN); u <= lb.hi[0] / IN && solidAt.length < 40; u += 1) solidAt.push({u, z: inch(stripIntervals(leg.region, 1, u * IN - 3, u * IN + 3))});
  const feet = inp.fullSize ? flatEdges(leg.region, 0) : feetOf(leg.region);
  const top = inp.fullSize ? flatEdges(leg.region, under) : stripIntervals(leg.region, 0, under - 1, under);
  return {
    material: {material: materialOf(inp), method: methodOf(inp), bitMm: bitOf(inp), sheetW: inp.sheetW, sheetH: inp.sheetH, sheets: sheetsOf(inp), tMm: inp.tMm, heightIn: inp.heightIn, structure: inp.structure, fullSize: inp.fullSize, connectorMode: inp.structure === 'parallel' ? connectorModeOf(inp) : undefined},
    seat: {outline: outline(inp.seat!), width: r2((sb.hi[0] - sb.lo[0]) / IN), depth: r2((sb.hi[1] - sb.lo[1]) / IN), centre: [r2((sb.lo[0] + sb.hi[0]) / 2 / IN), r2((sb.lo[1] + sb.hi[1]) / 2 / IN)] as [number, number]},
    leg: {outline: outline(legPts), width: r2((lb.hi[0] - lb.lo[0]) / IN), height: r2((lb.hi[1] - lb.lo[1]) / IN), feet: inch(feet), topContacts: inch(top), solidAt, symmetric: isSymmetric(inp.leg!)},
  };
}

const isSymmetric = (pts: Pt[]) => {
  const xs = pts.map(p => p[0]);
  return Math.abs(Math.max(...xs) + Math.min(...xs)) < 0.05;
};

const clamp = (v: number, lo: number, hi: number) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : lo);
export function sanitize(l: Layout, inp: Inputs): Layout {
  return {
    ...l,
    arrangement: arrangementOf(inp.structure),
    tusk: !!l.tusk,
    cx: clamp(l.cx, -30, 30), cy: clamp(l.cy, -30, 30),
    spread: clamp(l.spread, 0, 40), spread2: clamp(l.spread2, 0, 40), slide: clamp(l.slide, -20, 20),
    stretcher: {on: !!l.stretcher.on, bottom: clamp(l.stretcher.bottom, 0, inp.heightIn), top: clamp(l.stretcher.top, 0, inp.heightIn), along: clamp(l.stretcher.along ?? 0, -20, 20)},
    tabs: ([1, 2, 3] as const).includes(l.tabs) ? l.tabs : 2,
    seatScale: clamp(l.seatScale, 0.5, 2),
  };
}

export interface AgentAnswer {layout: Layout; reply: string; cost: number; retried: boolean}

async function call(body: unknown, signal?: AbortSignal): Promise<{layout: Layout; reply: string; cost: number}> {
  const res = await fetch('/api/stools', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body), signal});
  const j = await res.json().catch(() => ({error: `The server answered ${res.status}.`}));
  if (!res.ok) throw new Error(j.error ?? `The server answered ${res.status}.`);
  return {layout: j.layout, reply: j.reply, cost: j.cost ?? 0};
}

export async function askAgent(inp: Inputs, current: Layout | null, history: ChatLine[], message: string, signal?: AbortSignal): Promise<AgentAnswer> {
  const ctx = agentContext(inp);
  const issues = current ? build(inp, current).issues.map(i => `${i.level}: ${i.text}`) : [];
  const hist = history.slice(-12).map(h => ({role: h.role, text: h.text.slice(0, 2000)}));
  const first = await call({op: 'v2design', ...ctx, current, issues: issues.slice(0, 20), history: hist, message}, signal);
  let layout = sanitize(first.layout, inp), cost = first.cost, reply = first.reply, retried = false;
  const errs = errors(build(inp, layout));
  if (errs.length) {
    retried = true;
    const again = await call({op: 'v2design', ...ctx, current: layout, issues: errs.slice(0, 20).map(e => `error: ${e.text}`), history: [...hist, {role: 'agent', text: reply}].slice(-12), message: 'The engine rebuilt your layout and found the problems listed. Fix them while keeping what the designer asked for.'}, signal);
    const l2 = sanitize(again.layout, inp);
    cost += again.cost;
    if (errors(build(inp, l2)).length <= errs.length) { layout = l2; reply = again.reply; }
  }
  return {layout, reply, cost, retried};
}

export {defaultLayout};
