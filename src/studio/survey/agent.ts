/**
 * Asking Claude for a layout. The page measures the two drawings and sends only numbers; the answer is a layout,
 * which is clamped to sane ranges and rebuilt here. If the rebuilt stool has errors, Claude is told them once.
 */
import {bounds, stripIntervals} from '../../flatpack/region';
import {applyAdds, arrangementOf, build, connectorModeOf, defaultLayout, drawnRegion, drawSig, errors, feetOf, flatEdges, IN, legPt, prepareDrawnPanel, prepareLeg, simplifyLine, type Addition, type Inputs, type Layout, type Pt, sheetsOf, materialOf, methodOf, bitOf} from '../../stools2/engine';
import type {ChatLine} from './store';

const r2 = (v: number) => Math.round(v * 100) / 100;
const inch = (iv: [number, number][]) => iv.slice(0, 12).map(([a, b]) => [r2(a / IN), r2(b / IN)] as [number, number]);

export function agentContext(inp: Inputs) {
  const seat = drawnRegion(inp.seat, IN, inp.seatHoles)!, sb = bounds(seat);
  const under = inp.heightIn * IN - inp.tMm;
  const prepared = (inp.fullSize ? prepareDrawnPanel(inp.leg, under, 1, inp.legHoles) : prepareLeg(inp.leg, under, true, inp.legHoles))!;
  // The leg as it will be cut: with any material added to it (a widened top, strengthening), as the engine builds it.
  const leg = {region: applyAdds(prepared.region, 'leg', inp, p => legPt(prepared.tf, p), IN * prepared.tf.xScale, drawSig(inp.leg), [0, under]).region}, lb = bounds(leg.region);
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

/** adds: the leg's additions when the page widened its top (see widenLegTop); absent when it did not. */
export interface AgentAnswer {layout: Layout; reply: string; cost: number; retried: boolean; adds?: Addition[]}

/** Leg errors a wider top can fix: too little seat contact, or no room for a tab beside the cross slot. */
const TOP_ERROR = /seat contact|usable seat tab position|does not reach the seat/;
const topOf = (leg: Pt[]) => Math.max(...leg.map(p => p[1]));

/** The widening the page added at the top of the leg drawing: a thicken addition centred on the drawing's top. */
export function topWidening(inp: Inputs): Addition | undefined {
  if (!inp.leg) return undefined;
  const sig = drawSig(inp.leg), top = topOf(inp.leg);
  return inp.adds?.find(a => a.target === 'leg' && a.kind === 'thicken' && a.sig === sig && Math.abs(a.at[1] - top) < 1e-6);
}

/**
 * The smallest widening of the leg's top that clears its seat-contact and seat-tab errors under this layout, as the
 * leg's new list of additions; null when the top has no such errors or no widening up to 2.5 in a side clears them
 * without new errors. Wood is only added, near the top and below the seat line; the drawing itself is untouched, so
 * the legs stay verified, and a redrawn leg leaves the addition stale.
 */
export function widenLegTop(inp: Inputs, layout: Layout, maxAmount = 2.5): Addition[] | null {
  if (!inp.leg || inp.structure === 'asymmetrical') return null;
  const old = topWidening(inp), others = (inp.adds ?? []).filter(a => a !== old);
  const base = errors(build({...inp, adds: others}, layout));
  if (!base.some(e => TOP_ERROR.test(e.text))) return null;
  const known = new Set(base.map(e => e.text));
  const top = topOf(inp.leg), near = inp.leg.filter(p => p[1] >= top - 0.25).map(p => p[0]);
  const at: Pt = [(Math.min(...near) + Math.max(...near)) / 2, top], sig = drawSig(inp.leg);
  // Smallest first: how far the outline grows, then how far down from the top it may grow.
  for (let amount = 0.25; amount <= maxAmount + 1e-9; amount += 0.125) {
    for (const r of [1.5, 2, 2.5, 3, 4]) {
      if (r < amount) continue;
      const adds = [...others, {target: 'leg' as const, kind: 'thicken' as const, at, r, amount, sig}];
      const errs = errors(build({...inp, adds}, layout));
      if (!errs.some(e => TOP_ERROR.test(e.text)) && errs.every(e => known.has(e.text))) return adds;
    }
  }
  return null;
}

const inches = (v: number) => v.toFixed(2).replace(/\.?0+$/, '');

async function call(body: unknown, signal?: AbortSignal): Promise<{layout: Layout; reply: string; cost: number}> {
  const res = await fetch('/api/stools', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body), signal});
  const j = await res.json().catch(() => ({error: `The server answered ${res.status}.`}));
  if (!res.ok) throw new Error(j.error ?? `The server answered ${res.status}.`);
  return {layout: j.layout, reply: j.reply, cost: j.cost ?? 0};
}

/** fix: the participant asked the agent to fix a listed problem (the "Get assistance" link on Assemble). Only then, or when
 * their own words ask for it, may it add wood to their drawing; it never changes a drawing on its own. */
export async function askAgent(inp: Inputs, current: Layout | null, history: ChatLine[], message: string, signal?: AbortSignal, opts: {fix?: boolean} = {}): Promise<AgentAnswer> {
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
  // The layout cannot give the leg's top enough seat contact: widen the top, the smallest addition that works, but
  // only when the participant asked (never in the first automatic layout).
  const asked = !!opts.fix || /\b(widen|wider|top|fix)/i.test(message);
  const adds = asked && errors(build(inp, layout)).some(e => TOP_ERROR.test(e.text)) ? widenLegTop(inp, layout) : null;
  if (adds) {
    const amount = adds[adds.length - 1].amount;
    reply = `The top of your leg barely touched the seat, so I made it wider there, adding up to ${inches(amount)} in on each side. That gives it room for its tab${inp.structure === 'crossed' ? ' beside the cross slot' : ''}. The added wood is outlined on the leg below; the rest is as you drew it.`;
    return {layout, reply, cost, retried, adds};
  }
  return {layout, reply, cost, retried};
}

export {defaultLayout};
