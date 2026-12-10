/**
 * Step 5, Strength: where the stool is stressed under a person sitting still at the middle of the seat, for
 * the design's own material and thickness, as a heat map
 * on the stool and on each part. Drag boxes on the seat or the leg pane to protect areas, lock aspects of the layout,
 * and ask the agent to strengthen the rest. Every answer is re-checked here before and after.
 */
import {useEffect, useMemo, useRef, useState} from 'react';
import type {Region} from '../../flatpack/region';
import {build, defaultLayout, drawSig, errors, IN, material, type Build, type Inputs, type Layout, type Protect, type Target} from '../../stools2/engine';
import {band, type CaseResult, type Heat, type LoadCase, type StrengthResult} from '../../stools2/solver';
import {askFortify, COARSE_MESH, DEFAULT_WEIGHT_LB, LB, legMmToPad, runStrength, seatMmToPad, strengthenRun, toPad} from './fortify';
import {applyAsymAnswer, askAsymFortify, liveSigs} from './asymAgent';
import {BAND_TEXT, heatColor} from './heat';
import {partCncIssues} from './partPreparation';
import {completeStep, LOCK_LABEL, stepHash, strengthenedShowing, update, type Design2, type Lock} from './store';
import {View3D} from './View3D';

const pct = (u: number) => (u >= 10 ? `${Math.round(u)}×` : `${Math.round(u * 100)}%`);

/** Plain-language results for the survey: one line per part of the stool, no figures. */
const PLAIN_CASE: Record<LoadCase, string> = {sit: 'Sitting still', push: 'Leaning'};
type Thing = 'tipping' | 'seat' | 'legs' | 'joints' | 'crossbar' | 'other';
const SAY: Record<Thing, [ok: string, close: string, bad: string]> = {
  tipping: ['It stays standing.', 'It is close to tipping over.', 'It tips over. Spread the feet wider apart under the seat.'],
  seat: ['The seat is strong enough.', 'The seat is close to its limit.', 'The seat is too weak and could break.'],
  legs: ['The legs are strong enough.', 'The legs are close to their limit.', 'The legs are too weak and could break.'],
  joints: ['The joints are strong enough.', 'The joints are close to their limit.', 'The joints are too weak and could break.'],
  crossbar: ['The crossbar is strong enough.', 'The crossbar is close to its limit.', 'The crossbar is too weak and could break.'],
  other: ['The other parts are strong enough.', 'Some parts are close to their limit.', 'Some parts are too weak and could break.'],
};
const level = (u: number) => (u > 1 ? 2 : u > 0.8 ? 1 : 0);
function thingOf(h: CaseResult['hotspots'][number]): Thing {
  if (h.mode === 'tipping') return 'tipping';
  if (h.mode === 'seat bending') return 'seat';
  if (h.mode.startsWith('tab') || h.mode === 'crossbar joint' || /^Key/.test(h.text)) return 'joints';
  if (/^(Stretcher|Crossbar)/i.test(h.text)) return 'crossbar';
  if (/^Leg/.test(h.text)) return 'legs';
  return 'other';
}
function plainLines(c: CaseResult): {text: string; util: number}[] {
  const worst = new Map<Thing, number>();
  for (const h of c.hotspots) { const t = thingOf(h); worst.set(t, Math.max(worst.get(t) ?? 0, h.util)); }
  return [...worst].sort((a, b) => b[1] - a[1]).map(([t, u]) => ({text: SAY[t][level(u)], util: u}));
}
const verdict = (c: CaseResult) => (c.tips ? 'tips over' : c.worst > 1 ? 'could break' : c.worst > 0.8 ? 'near its limit' : 'strong enough');
const pathPad = (loops: [number, number][][]) => loops.map(l => `M${l.map(([x, y]) => `${x.toFixed(3)} ${(-y).toFixed(3)}`).join('L')}Z`).join('');

/** Keep the most recent result for this geometry visible while a new weight is checked. */
function useStrength(inp: Inputs, lay: Layout, weightN: number) {
  const [result, setResult] = useState<{inp: Inputs; lay: Layout; weightN: number; value: StrengthResult} | null>(null);
  const [failure, setFailure] = useState<{inp: Inputs; lay: Layout; weightN: number; message: string} | null>(null);
  const inFlight = useRef<Promise<void> | null>(null);
  useEffect(() => {
    let live = true;
    const timer = setTimeout(async () => {
      await inFlight.current;
      if (!live) return;
      const check = Promise.resolve().then(() => runStrength(inp, lay, weightN)).then(value => {
        if (live) { setResult({inp, lay, weightN, value}); setFailure(null); }
      }, error => {
        if (live) setFailure({inp, lay, weightN, message: String(error.message ?? error)});
      });
      inFlight.current = check;
      await check;
      if (inFlight.current === check) inFlight.current = null;
    }, 350);
    return () => { live = false; clearTimeout(timer); };
  }, [inp, lay, weightN]);
  const current = result?.inp === inp && result.lay === lay ? result : null;
  const err = failure?.inp === inp && failure.lay === lay && failure.weightN === weightN ? failure.message : null;
  return {res: current?.value ?? null, shownWeightN: current?.weightN, busy: !err && current?.weightN !== weightN, err};
}

/** One drawing (seat or leg pane) in pad inches, with its heat, additions and protected boxes; drag to protect. */
function Pad({target, d, b, heat, protecting}: {target: Target; d: Design2; b: Build; heat: {pts: [number, number][]; util: number[]; cell: number} | null; protecting: boolean}) {
  const inp = d.inputs, lay = d.layout!, drawing = target === 'seat' ? inp.seat! : inp.leg!, sig = drawSig(drawing);
  const svg = useRef<SVGSVGElement>(null);
  const [drag, setDragState] = useState<[number, number, number, number] | null>(null);
  const dragRef = useRef<[number, number, number, number] | null>(null);
  const setDrag = (v: [number, number, number, number] | null) => { dragRef.current = v; setDragState(v); };
  const xs = drawing.map(p => p[0]), ys = drawing.map(p => p[1]), pad = 1;
  const box = {x0: Math.min(...xs) - pad, x1: Math.max(...xs) + pad, y0: Math.min(...ys) - pad, y1: Math.max(...ys) + pad};
  if (target === 'leg') { box.y0 = Math.min(box.y0, -0.5); box.y1 = Math.max(box.y1, inp.heightIn - inp.tMm / IN + 0.5); }
  const added: Region = target === 'seat' ? b.added.seat.map(l => l.map(q => seatMmToPad(lay, q) as [number, number])) : b.added.leg.map(l => l.map(q => legMmToPad(b, q) as [number, number]));
  const boxes = (inp.protect ?? []).map((p, i) => ({p, i})).filter(o => o.p.target === target && o.p.sig === sig);
  const at = (e: React.PointerEvent): [number, number] => { const q = new DOMPoint(e.clientX, e.clientY).matrixTransform(svg.current!.getScreenCTM()!.inverse()); return [q.x, -q.y]; };
  const down = (e: React.PointerEvent) => { if (!protecting) return; e.preventDefault(); try { svg.current!.setPointerCapture(e.pointerId); } catch { /* synthetic */ } const q = at(e); setDrag([q[0], q[1], q[0], q[1]]); };
  const move = (e: React.PointerEvent) => { const g = dragRef.current; if (!g) return; const q = at(e); setDrag([g[0], g[1], q[0], q[1]]); };
  const up = () => {
    const g = dragRef.current;
    if (!g) return;
    const [a, c, e2, f] = g, b4: Protect['box'] = [Math.min(a, e2), Math.min(c, f), Math.max(a, e2), Math.max(c, f)];
    setDrag(null);
    if (b4[2] - b4[0] < 0.25 || b4[3] - b4[1] < 0.25) return;
    update(d.id, x => ({inputs: {...x.inputs, protect: [...(x.inputs.protect ?? []), {target, box: b4, sig}]}}));
  };
  const remove = (i: number) => update(d.id, x => ({inputs: {...x.inputs, protect: (x.inputs.protect ?? []).filter((_, k) => k !== i)}}));
  const s = heat ? heat.cell * 1.15 : 0;
  const clip = `clip-${target}-${d.id}`;
  return (
    <figure className="d2-pad-card">
      <figcaption><b>{target === 'seat' ? 'Seat, from above' : 'Leg pane'}</b>{target === 'leg' && <span className="d2-muted"> · both legs are cut from it</span>}</figcaption>
      <svg ref={svg} className={protecting ? 'is-protecting' : ''} viewBox={`${box.x0} ${-box.y1} ${box.x1 - box.x0} ${box.y1 - box.y0}`} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={() => setDrag(null)} role="img" aria-label={`${target} heat map`}>
        <defs><clipPath id={clip}><path d={pathPad([drawing, ...added])} /></clipPath>
          <pattern id={`hatch-${clip}`} width="0.3" height="0.3" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="0.3" stroke="#2b2b2b" strokeWidth="0.06" /></pattern></defs>
        {target === 'leg' && <><line x1={box.x0} x2={box.x1} y1={0} y2={0} className="d2-guide d2-guide-floor" /><line x1={box.x0} x2={box.x1} y1={-(inp.heightIn - inp.tMm / IN)} y2={-(inp.heightIn - inp.tMm / IN)} className="d2-guide d2-guide-seat" /></>}
        <g clipPath={`url(#${clip})`}>
          <path d={pathPad([drawing, ...added])} fill={heatColor(0)} />
          {heat?.pts.map(([x, y], k) => <rect key={k} x={x - s / 2} y={-y - s / 2} width={s} height={s} fill={heatColor(heat.util[k])} />)}
        </g>
        {added.length > 0 && <path d={pathPad(added)} className="d2-added" />}
        <path d={pathPad([drawing])} className="d2-heat-outline" />
        {boxes.map(({p, i}) => (
          <g key={i} className="d2-protect">
            <rect x={p.box[0]} y={-p.box[3]} width={p.box[2] - p.box[0]} height={p.box[3] - p.box[1]} fill={`url(#hatch-${clip})`} />
            <g className="d2-protect-x" onPointerDown={e => { e.stopPropagation(); remove(i); }}><circle cx={p.box[2]} cy={-p.box[3]} r={0.45} /><text x={p.box[2]} y={-p.box[3]} textAnchor="middle" dominantBaseline="central">×</text></g>
          </g>
        ))}
        {drag && <rect x={Math.min(drag[0], drag[2])} y={-Math.max(drag[1], drag[3])} width={Math.abs(drag[2] - drag[0])} height={Math.abs(drag[3] - drag[1])} className="d2-protect-live" />}
      </svg>
    </figure>
  );
}

/** Heat for a drawing pad: the seat's own, or the worst of the legs at each point, moved into pad inches. */
function padHeat(b: Build, lay: Layout, c: CaseResult, target: Target) {
  const heats = c.heats.filter(h => b.parts[h.part]?.role === (target === 'seat' ? 'seat' : 'leg'));
  if (!heats.length) return null;
  const k = target === 'seat' ? IN * lay.seatScale : IN * (b.legTf?.xScale ?? 1);
  const cell = heats[0].cell / k;
  const grid = new Map<string, {pt: [number, number]; u: number}>();
  for (const h of heats) h.pts.forEach((q, i) => {
    const pt = toPad(b, lay, b.parts[h.part], q).pt, key = `${Math.round(pt[0] / cell)},${Math.round(pt[1] / cell)}`;
    const o = grid.get(key);
    if (!o || h.util[i] > o.u) grid.set(key, {pt, u: h.util[i]});
  });
  const all = [...grid.values()];
  return {pts: all.map(o => o.pt), util: all.map(o => o.u), cell};
}

function PartHeat({b, h}: {b: Build; h: Heat}) {
  const p = b.parts[h.part], m = material(p);
  const xs = m.flat().map(q => q[0]), ys = m.flat().map(q => q[1]);
  const x0 = Math.min(...xs) - 6, x1 = Math.max(...xs) + 6, y0 = Math.min(...ys) - 6, y1 = Math.max(...ys) + 6, s = h.cell * 1.15;
  const id = `ph-${h.part}`;
  return (
    <figure className="d2-pad-card d2-small-card">
      <figcaption><b>{p.name}</b></figcaption>
      <svg viewBox={`${x0} ${-y1} ${x1 - x0} ${y1 - y0}`} role="img" aria-label={`${p.name} heat map`}>
        <defs><clipPath id={id}><path d={pathPad(m)} fillRule="evenodd" /></clipPath></defs>
        <g clipPath={`url(#${id})`}><path d={pathPad(m)} fill={heatColor(0)} />{h.pts.map(([x, y], k) => <rect key={k} x={x - s / 2} y={-y - s / 2} width={s} height={s} fill={heatColor(h.util[k])} />)}</g>
        <path d={pathPad(m)} className="d2-heat-outline-mm" fillRule="evenodd" />
      </svg>
    </figure>
  );
}

export function StrengthStep({d, contestHref}: {d: Design2; contestHref?: string}) {
  const inp = d.inputs, asym = inp.structure === 'asymmetrical';
  const lay = useMemo(() => d.layout ?? defaultLayout(inp), [d.layout, inp]);
  const [weightLb, setWeightLb] = useState(d.weightLb ?? DEFAULT_WEIGHT_LB);
  const pendingWeight = useRef<number | null>(null);
  useEffect(() => {
    const save = () => {
      if (pendingWeight.current === null) return;
      const weightLb = pendingWeight.current;
      pendingWeight.current = null;
      update(d.id, () => ({weightLb}));
    };
    const timer = setTimeout(save, 250);
    return () => clearTimeout(timer);
  }, [d.id, weightLb]);
  useEffect(() => () => {
    const weightLb = pendingWeight.current;
    if (weightLb !== null) update(d.id, () => ({weightLb}));
  }, [d.id]);
  const weightN = weightLb * LB;
  const b = useMemo(() => build(inp, lay), [inp, lay]);
  const hasCncIssues = useMemo(() => partCncIssues({inputs: inp}).length > 0, [inp]);
  const {res, shownWeightN, busy, err} = useStrength(inp, lay, weightN);
  const [view, setView] = useState<LoadCase | null>(null);
  const [tab, setTab] = useState<'3d' | 'parts'>('3d');
  const [protecting, setProtecting] = useState(false);
  const [msg, setMsg] = useState('');
  const [asking, setAsking] = useState(false);
  const [fail, setFail] = useState<string | null>(null);
  const [progress, setProgress] = useState('');
  const [delta, setDelta] = useState<{before: number; after: number} | null>(null);
  const stop = useRef<AbortController | null>(null);
  // A stool that cannot be built has no meaningful strength: say so instead of showing results.
  const unbuildable = errors(b).length > 0 || hasCncIssues;
  const c = res && !res.blocked && !unbuildable ? res.cases.find(x => x.id === (view ?? res.worstCase)) ?? res.cases[0] ?? null : null;
  const hasResult = !!res && !res.blocked && !unbuildable;
  const ready = hasResult && !busy && !err;
  const strengthComplete = d.completedSteps?.includes('strength');
  useEffect(() => {
    if (strengthComplete || !ready || !res || (d.weightLb ?? DEFAULT_WEIGHT_LB) !== weightLb) return;
    if (res.worst <= 1 && res.cases.length > 0 && res.cases.every(result => !result.tips)) completeStep(d.id, 'strength');
  }, [d.id, d.weightLb, ready, res, strengthComplete, weightLb]);
  useEffect(() => { if (view === null && res && !res.blocked) setView(res.worstCase); }, [res, view]);
  const locks = new Set(d.locks ?? []);
  const chat = d.fortifyChat ?? [];
  const sigS = drawSig(inp.seat), sigL = drawSig(inp.leg), live = liveSigs(inp);
  const nAdds = (inp.adds ?? []).filter(a => (a.target === 'seat' ? a.sig === sigS : live.has(a.sig))).length;
  const nBoxes = (inp.protect ?? []).filter(p => p.sig === (p.target === 'seat' ? sigS : sigL)).length;
  const others = c ? c.heats.filter(h => !['seat', 'leg'].includes(b.parts[h.part]?.role ?? '')) : [];
  const showing = strengthenedShowing(d);

  async function strengthen(text: string) {
    if (!ready || !res) return;
    setAsking(true); setFail(null); setDelta(null); setProgress('');
    const ac = new AbortController(); stop.current = ac;
    const history = text ? [...chat, {role: 'user' as const, text}] : chat;
    if (text) update(d.id, () => ({fortifyChat: history}));
    // Keep the version from before strengthening (the first one, when strengthening again) to switch back to.
    const before = d.strengthened && strengthenedShowing(d) === 'after' ? d.strengthened.before : {inputs: d.inputs, layout: d.layout};
    try {
      if (!asym) {
        // Crossed and parallel: measure every allowed change first, then let the agent choose (as on Stools v2).
        // Stop answers at once: the run is raced against the stop, and its queued solves are dropped.
        const stopped = new Promise<never>((_, reject) => ac.signal.addEventListener('abort', () => reject(new DOMException('Stopped.', 'AbortError')), {once: true}));
        const run = strengthenRun(d, b, res, chat, text, {
          solve: (x, coarse) => runStrength(x.inputs, x.layout, weightN, coarse ? COARSE_MESH : undefined, ac.signal),
          ask: askFortify, onProgress: t => { if (!ac.signal.aborted) setProgress(t); }, signal: ac.signal,
        });
        run.catch(() => { /* a stopped run's own end is not news */ });
        const out = await Promise.race([stopped, run]);
        if (!out.applied) {
          update(d.id, x => ({fortifyChat: [...history, {role: 'agent', text: out.reply, cost: out.cost}], cost: x.cost + out.cost}));
          return;
        }
        update(d.id, x => ({inputs: out.inputs, layout: out.layout, strengthened: {before, after: {inputs: out.inputs, layout: out.layout}}, fortifyChat: [...history, {role: 'agent', text: out.reply, cost: out.cost}], cost: x.cost + out.cost}));
        setDelta({before: out.before.worst, after: out.after.worst});
        return;
      }
      // Asymmetrical: its own agent adds wood to the seat or any one leg, or moves legs; every answer is re-checked.
      let a = await askAsymFortify(d, b, res, chat, text, [], ac.signal);
      let applied = applyAsymAnswer(d, a), cost = a.cost;
      let after = await runStrength(applied.inputs, applied.layout, weightN);
      const nb = build(applied.inputs, applied.layout);
      const problems = [...nb.issues.filter(i => i.level === 'error').map(i => i.text), ...nb.added.rejected, ...applied.refused];
      // A stool the check cannot read (a part in pieces) is the worst outcome, not a perfect one.
      const score = (r: StrengthResult) => (r.blocked ? Infinity : r.worst);
      if (score(after) > res.worst * 1.02 || nb.issues.some(i => i.level === 'error')) {
        // Tell it once what went wrong, and keep the better of the two.
        const fb = [after.blocked ? `After your changes the stool cannot be checked: ${after.blocked}` : `After your changes the worst spot is ${pct(after.worst)} (it was ${pct(res.worst)}).`, ...problems];
        const a2 = await askAsymFortify({...d, inputs: applied.inputs, layout: applied.layout}, nb, after, [...history, {role: 'agent', text: a.reply}], 'Your last proposal did not help enough or broke a rule: fix it.', fb, ac.signal);
        const ap2 = applyAsymAnswer({...d, inputs: applied.inputs, layout: applied.layout}, a2);
        const after2 = await runStrength(ap2.inputs, ap2.layout, weightN);
        cost += a2.cost;
        if (score(after2) < score(after)) { a = a2; applied = ap2; after = after2; }
      }
      const broken = after.blocked;
      if (broken) {
        update(d.id, x => ({fortifyChat: [...history, {role: 'agent', text: `${a.reply} (Not applied: ${broken.replace(/ Fix that on the Design step\.$/, '')})`, cost}], cost: x.cost + cost}));
        setFail('That change would leave a part in pieces, so nothing was changed. Try again, or ask for something smaller.');
        return;
      }
      const refusedNote = applied.refused.length ? ` (Kept as you set: ${applied.refused.join('; ')}.)` : '';
      update(d.id, x => ({inputs: applied.inputs, layout: applied.layout, strengthened: {before, after: {inputs: applied.inputs, layout: applied.layout}}, fortifyChat: [...history, {role: 'agent', text: a.reply + refusedNote, cost}], cost: x.cost + cost}));
      setDelta({before: res.worst, after: after.worst});
    } catch (e) {
      if (!ac.signal.aborted) setFail(e instanceof Error ? e.message : String(e));
    } finally { setAsking(false); setProgress(''); if (stop.current === ac) stop.current = null; }
  }

  const toggleLock = (k: Lock) => update(d.id, x => { const s = new Set(x.locks ?? []); if (s.has(k)) s.delete(k); else s.add(k); return {locks: [...s]}; });
  const lockKeys: Lock[] = inp.structure === 'parallel' ? ['spacing', 'stretcher', 'keys', 'seatSize', 'seatShape', 'legShape'] : ['spacing', 'seatSize', 'seatShape', 'legShape'];

  return (
    <section className="d2-step d2-design d2-strength">
      <div className="d2-stage">
        <div className="d2-load">
          <label className="d2-slider"><span>Seat should hold: <b>{weightLb} lb</b> <small className="d2-muted">({Math.round(weightLb * 0.4536)} kg)</small></span>
            <input type="range" min={40} max={350} step={5} value={weightLb} onChange={e => {
              const lb = e.currentTarget.valueAsNumber;
              pendingWeight.current = lb;
              setWeightLb(lb);
            }} /></label>
        </div>
        <div className="d2-tabs" role="tablist">
          {([['3d', '3D'], ['parts', 'Parts · protect']] as const).filter(([id]) => !asym || id === '3d').map(([id, label]) => <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)}>{label}</button>)}
        </div>
        <div className="d2-view">
          {tab === '3d' && <View3D b={b} heats={c?.heats} />}
          {tab === 'parts' && c && (
            <div className="d2-heat-parts">
              <div className="d2-protect-bar">
                <button type="button" className="d2-toggle" aria-pressed={protecting} onClick={() => setProtecting(!protecting)}>⬚ {protecting ? 'Drag over an area to protect it' : 'Protect an area'}</button>
                {nBoxes > 0 && <span className="d2-muted">{nBoxes} protected · tap × to remove</span>}
              </div>
              <Pad target="seat" d={d} b={b} heat={padHeat(b, lay, c, 'seat')} protecting={protecting} />
              <Pad target="leg" d={d} b={b} heat={padHeat(b, lay, c, 'leg')} protecting={protecting} />
              {others.map(h => <PartHeat key={h.part} b={b} h={h} />)}
            </div>
          )}
          {busy && <div className="d2-busy" role="status">Checking {weightLb} lb…</div>}
          {contestHref && ready && c && !asking &&
            <a className="d2-canvas-next d2-submit-contest" href={contestHref}>
              Submit to Contest <span aria-hidden="true">→</span>
            </a>}
        </div>
        <div className="d2-legend-heat">
          {(['low', 'moderate', 'high', 'over'] as const).map((k, i) => <span key={k}><i style={{background: heatColor([0.25, 0.65, 0.9, 1.3][i])}} />{BAND_TEXT[k]}</span>)}
          <span className="d2-muted">share of the material's strength used</span>
        </div>
      </div>

      <aside className="d2-panel">
        {err && <p className="d2-err">{err}</p>}
        {unbuildable && <div className="d2-status is-bad">
          <b>Make sure your stool can be built before checking its strength.</b>
          <ul><li><a className="d2-issue-link" href={stepHash(d.id, 'design')} onClick={() => update(d.id, () => ({step: 'design'}))}>See what to fix on Assemble</a></li></ul>
        </div>}
        {!unbuildable && res?.blocked && <p className="d2-warn">{res.blocked}</p>}
        {c && (
          <div className={'d2-status ' + (c.worst > 1 ? 'is-bad' : c.worst > 0.8 ? 'is-warn' : 'is-ok')}>
            <b>{PLAIN_CASE[c.id]}{shownWeightN !== weightN && shownWeightN !== undefined ? ` at ${Math.round(shownWeightN / LB)} lb` : ''}: {verdict(c)}</b>
            <ul>{plainLines(c).map((h, i) => <li key={i}><i className="d2-dot" style={{background: heatColor(h.util)}} />{h.text}</li>)}
              {!c.hotspots.length && <li>Everything is strong enough.</li>}</ul>
          </div>
        )}

        {showing && <div className="d2-card d2-versions">
          <h3>Version</h3>
          <div className="d2-seg" role="group" aria-label="Original or strengthened">
            {(['before', 'after'] as const).map(v => <button key={v} type="button" aria-pressed={showing === v} disabled={asking}
              onClick={() => { const snap = d.strengthened![v]; update(d.id, () => ({inputs: snap.inputs, layout: snap.layout})); setDelta(null); }}>{v === 'before' ? 'Original' : 'Strengthened'}</button>)}
          </div>
          <p className="d2-muted d2-small">{showing === 'after' ? 'Showing the strengthened stool. The Design step and the cut files use it.' : 'Showing the stool as it was before strengthening. The Design step and the cut files use it.'}</p>
        </div>}

        <>
        <div className="d2-chat">
          <h3>Strengthen it</h3>
          <div className="d2-msgs">
            {chat.map((m, i) => <p key={i} className={'d2-msg d2-msg-' + m.role}>{m.text}</p>)}
            {asking && <p className="d2-msg d2-msg-agent d2-thinking">{progress || 'Strengthening and re-checking…'}</p>}
            {fail && <p className="d2-err">{fail}</p>}
          </div>
          {delta && <p className="d2-delta">Worst spot <b>{pct(delta.before)}</b> → <b style={{color: delta.after < delta.before ? 'var(--ok)' : 'var(--bad)'}}>{pct(delta.after)}</b></p>}
          <form className="d2-ask" onSubmit={e => { e.preventDefault(); const t = msg.trim(); if (t && !asking) { setMsg(''); void strengthen(t); } }}>
            <input type="text" value={msg} onChange={e => setMsg(e.target.value)} placeholder="e.g. keep the arch, stiffen it sideways" enterKeyHint="send" disabled={asking || !ready} />
            {asking ? <button type="button" className="d2-btn" onClick={() => stop.current?.abort()}>Stop</button> : <button type="submit" className="d2-btn d2-btn-go" disabled={!msg.trim() || !ready}>Send</button>}
          </form>
          <div className="d2-chat-foot">
            <button type="button" className="d2-btn d2-btn-big" disabled={asking || !ready} onClick={() => void strengthen('')}>Strengthen the weak spots</button>
          </div>
          {nAdds > 0 && <div className="d2-chat-foot"><span className="d2-muted">{nAdds} addition{nAdds === 1 ? '' : 's'} on the drawings (purple)</span><button type="button" className="d2-link" onClick={() => update(d.id, x => ({inputs: {...x.inputs, adds: []}}))}>Remove additions</button></div>}
        </div>

        <div className="d2-card">
          <h3>Keep as is</h3>
          <p className="d2-muted d2-small">Locked aspects are never changed when strengthening.{!asym && ' To keep part of a shape, drag over it on Parts · protect.'}</p>
          <div className="d2-toggles">{lockKeys.map(k => <button key={k} type="button" className="d2-toggle" aria-pressed={locks.has(k)} onClick={() => toggleLock(k)}>{locks.has(k) ? '✓ Keep ' : ''}{LOCK_LABEL[k]}</button>)}</div>
        </div>
        </>
        {res?.notes.slice(1).filter(note => !note.includes('cut with the grain turned across') && !note.includes('sideways push')).map((n, i) => <p key={i} className="d2-warn d2-small">{n}</p>)}
      </aside>
    </section>
  );
}
