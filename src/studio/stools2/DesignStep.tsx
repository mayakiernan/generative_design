import {zipOf} from '../zip';
/**
 * Step 4: the agent lays the stool out around the drawings; the designer adjusts it by hand or by asking. Every
 * change rebuilds the stool here and is checked; cut files are written from whatever is on screen.
 */
import {useEffect, useMemo, useRef, useState} from 'react';
import {bounds, type Region} from '../../flatpack/region';
import {build, centroid, connectorModeOf, defaultLayout, errors, findStretcherPosition, IN, material, scaleModel, sheetsOf, sheetsWords, type Build, type Inputs, type Layout, stockWords, methodOf, legFootprint, refitSeatLayout} from '../../stools2/engine';
import {cncInstructions, cutFiles, moveCutPart, nestParts, type Sheet} from '../../stools2/fab';
import {askAgent} from './agent';
import {setConnectorMode, STEPS, stepHash, update, type Design2} from './store';
import {View3D} from './View3D';
import {Next} from './Steps';

type Tab = '3d' | 'top' | 'parts' | 'sheet';

const pathOf = (r: Region, flipY = true) => r.map(l => `M${l.map(([x, y]) => `${x.toFixed(1)} ${(flipY ? -y : y).toFixed(1)}`).join('L')}Z`).join('');

function TopView({b}: {b: Build}) {
  const sb = bounds(b.seat), pad = 40;
  const box = {x: sb.lo[0] - pad, y: -sb.hi[1] - pad, w: sb.hi[0] - sb.lo[0] + 2 * pad, h: sb.hi[1] - sb.lo[1] + 2 * pad};
  const c = centroid(b.seat), t = b.t;
  return (
    <svg className="d2-2d" viewBox={`${box.x} ${box.y} ${box.w} ${box.h}`} role="img" aria-label="The stool from above">
      <path d={pathOf(material(b.parts[0]))} className="d2-top-seat" fillRule="evenodd" />
      {b.parts.slice(1).filter(p => p.role === 'key').map(p => {
        const frame = p.connectorFrame;
        const shape = frame ? p.body.map(loop => loop.map(([along, across]): [number, number] =>
          p.normal === 'x' ? [frame.u - frame.dz * across, along] : [along, frame.u - frame.dz * across])) : p.body;
        return <path key={p.id} d={pathOf(shape)} className="d2-top-key" />;
      })}
      {[...b.parts.slice(1), ...(b.crossbarPreview ? [b.crossbarPreview] : [])].filter(p => p.role !== 'key').map(p => {
        if (p.legPose) return <path key={p.id} d={pathOf(legFootprint(p, t))} className="d2-top-leg" />;
        const bb = bounds(p.body), u0 = bb.lo[0], u1 = bb.hi[0];
        if (p.connectorFrame) {
          const {u, du, dz} = p.connectorFrame;
          const extents = p.body.flatMap(loop => loop.flatMap(([, v]) => [u + du * v - dz * t / 2, u + du * v + dz * t / 2]));
          const lo = Math.min(...extents), hi = Math.max(...extents);
          const r = p.normal === 'x' ? {x: lo, y: -u1, width: hi - lo, height: u1 - u0} : {x: u0, y: -hi, width: u1 - u0, height: hi - lo};
          return <rect key={p.id} {...r} className="d2-top-str" />;
        }
        const r = p.normal === 'x' ? {x: p.offset - t / 2, y: -u1, w: t, h: u1 - u0} : {x: u0, y: -(p.offset + t / 2), w: u1 - u0, h: t};
        return <rect key={p.id} {...{x: r.x, y: r.y, width: r.w, height: r.h}} className={p.role === 'leg' ? 'd2-top-leg' : 'd2-top-str'} />;
      })}
      {b.feet.map(([p, q], i) => <line key={i} x1={p[0]} y1={-p[1]} x2={q[0]} y2={-q[1]} className="d2-top-foot" />)}
      <circle cx={c[0]} cy={-c[1]} r={6} className="d2-top-mid" />
    </svg>
  );
}

function PartsView({b, fit}: {b: Build; fit: number}) {
  return (
    <div className="d2-parts">
      {[...b.parts, ...(b.crossbarPreview ? [b.crossbarPreview] : [])].map(p => {
        const m = material(p, fit), bb = bounds(m.concat(p.drawn)), pad = 12;
        const w = bb.hi[0] - bb.lo[0], h = bb.hi[1] - bb.lo[1];
        return (
          <figure key={p.id}>
            <svg viewBox={`${bb.lo[0] - pad} ${-bb.hi[1] - pad} ${w + 2 * pad} ${h + 2 * pad}`} role="img" aria-label={p.name}>
              <path d={pathOf(m)} className="d2-part" fillRule="evenodd" />
              <path d={pathOf(p.drawn)} className="d2-part-drawn" />
              {b.issues.map((issue, i) => issue.location?.part === p.id && (
                <circle key={i} cx={issue.location.point[0]} cy={-issue.location.point[1]} r={5} className="d2-width-marker">
                  <title>{issue.text}</title>
                </circle>
              ))}
            </svg>
            <figcaption><b>{p.id + 1} {p.name}</b> <span>{(w / IN).toFixed(1)} × {(h / IN).toFixed(1)} in</span></figcaption>
          </figure>
        );
      })}
      <p className="d2-muted d2-legend"><i className="d2-key-drawn" /> your drawing &nbsp; <i className="d2-key-cut" /> what is cut</p>
    </div>
  );
}

function download(name: string, data: string | Blob, type = 'text/plain') {
  const url = URL.createObjectURL(data instanceof Blob ? data : new Blob([data], {type}));
  const a = document.createElement('a');
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function Slider({label, value, min, max, step = 0.25, onChange, unit = 'in'}: {label: string; value: number; min: number; max: number; step?: number; onChange: (v: number) => void; unit?: string}) {
  return (
    <label className="d2-slider">
      <span>{label} <b>{value.toFixed(2).replace(/\.?0+$/, '') || '0'} {unit}</b></span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={e => onChange(parseFloat(e.target.value))} />
    </label>
  );
}

function CutSheet({sheet, label, onMove}: {sheet: Sheet; label?: string; onMove: (id: number, dx: number, dy: number) => void}) {
  const svg = useRef<SVGSVGElement>(null);
  const active = useRef<{part: number; pointer: number; x: number; y: number} | null>(null);
  const [drag, setDrag] = useState<{part: number; dx: number; dy: number} | null>(null);
  const point = (e: React.PointerEvent) => {
    const matrix = svg.current?.getScreenCTM();
    return matrix && new DOMPoint(e.clientX, e.clientY).matrixTransform(matrix.inverse());
  };
  const start = (e: React.PointerEvent, part: number) => {
    if (e.button !== 0 || active.current) return;
    const p = point(e);
    if (!p) return;
    e.preventDefault();
    svg.current?.setPointerCapture(e.pointerId);
    active.current = {part, pointer: e.pointerId, x: p.x, y: p.y};
    setDrag({part, dx: 0, dy: 0});
  };
  const move = (e: React.PointerEvent) => {
    const from = active.current, p = point(e);
    if (from && from.pointer === e.pointerId && p) setDrag({part: from.part, dx: p.x - from.x, dy: p.y - from.y});
  };
  const end = (e: React.PointerEvent, commit: boolean) => {
    const from = active.current;
    if (!from || from.pointer !== e.pointerId) return;
    active.current = null;
    setDrag(null);
    if (!commit) return;
    const p = point(e);
    if (p) onMove(from.part, p.x - from.x, from.y - p.y);
  };
  return (
    <div className="d2-sheet" data-label={label}>
      <svg ref={svg} viewBox={`0 0 ${sheet.w} ${sheet.h}`} aria-label={label ?? 'Cut sheet'}
        onPointerMove={move} onPointerUp={e => end(e, true)} onPointerCancel={e => end(e, false)} onLostPointerCapture={e => end(e, false)}>
        <rect width={sheet.w} height={sheet.h} fill="#fff" stroke="#888" strokeWidth="2" vectorEffect="non-scaling-stroke" />
        {sheet.outline && <path d={pathOf([sheet.outline], false)} fill="#edf3f5" stroke="#667982" />}
        {sheet.keepOut?.map((loop, i) => <path key={i} d={pathOf([loop], false)} fill="#f8ded9" stroke="#aa3327" />)}
        {sheet.parts.map(part => (
          <g key={part.id} className="d2-sheet-part" data-dragging={drag?.part === part.id || undefined}
            transform={drag?.part === part.id ? `translate(${drag.dx} ${drag.dy})` : undefined}
            onPointerDown={e => start(e, part.id)}>
            <path d={pathOf(part.outline, false)} fillRule="evenodd" />
            {part.label && <text x={part.label.at[0]} y={part.label.at[1]} fontSize={part.label.size}
              textAnchor="middle" dominantBaseline="central" pointerEvents="none">{part.label.text}</text>}
          </g>
        ))}
      </svg>
    </div>
  );
}

export function DesignStep({d, openCutFiles}: {d: Design2; openCutFiles?: boolean}) {
  const inp = d.inputs;
  const asym = inp.structure === 'asymmetrical';
  const layout = useMemo(() => d.layout ?? defaultLayout(inp), [d.layout, inp]);
  const b = useMemo(() => build(inp, layout), [inp, layout]);
  const [tab, setTab] = useState<Tab>(openCutFiles ? 'sheet' : '3d');
  const filesPanel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (openCutFiles) filesPanel.current?.focus();
  }, [openCutFiles]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [fail, setFail] = useState<string | null>(null);
  const [stretcherMessage, setStretcherMessage] = useState<string | null>(null);
  const stop = useRef<AbortController | null>(null);
  const chatEnd = useRef<HTMLDivElement>(null);
  const isModel = d.cutScale === 'model';
  const model = useMemo(() => {
    if (!isModel) return null;
    const m = scaleModel(inp, layout, 0.25, IN / 4);
    m.inp.material = 'plywood';
    const checks = {k: 0.25, fullSizePassed: errors(b).length === 0};
    let mb = build(m.inp, m.lay, checks), keysOff = false;
    // A quarter-size stretcher is often too short for a key slot as thick as the sheet: use flush tenons then.
    if (errors(mb).length && m.lay.tusk) { const flush = build(m.inp, {...m.lay, tusk: false}, checks); if (errors(flush).length < errors(mb).length) { mb = flush; keysOff = true; } }
    return {inp: m.inp as Inputs, b: mb, keysOff};
  }, [isModel, inp, layout, b]);
  const cutB = model?.b ?? b, cutInp = model?.inp ?? inp, cutTag = isModel ? '1:4' : undefined;
  const cutErrs = errors(cutB);
  const autoFit = useMemo(() => nestParts(cutB, cutInp, {compact: true}), [cutB, cutInp]);
  const [manual, setManual] = useState<{base: typeof autoFit; fit: typeof autoFit} | null>(null);
  const fit = manual?.base === autoFit ? manual.fit : autoFit;
  const movePart = (source: number, id: number, dx: number, dy: number) => {
    setManual(current => {
      const previous = current?.base === autoFit ? current.fit : autoFit;
      const moved = moveCutPart(previous, cutB, cutInp, source, id, dx, dy);
      return moved === previous ? current : {base: autoFit, fit: moved};
    });
  };
  const files = () => cutFiles(cutB, cutInp, d.name, cutTag, fit);
  const fileName = (i: number, n: number, ext: string) => `${slug(d.name)}${isModel ? '-1to4' : ''}${n > 1 ? `-sheet${i + 1}` : ''}.${ext}`;
  const cut = useMemo(() => (tab === 'sheet' ? cutFiles(cutB, cutInp, d.name, cutTag, fit) : null), [tab, cutB, cutInp, d.name, cutTag, fit]);
  const errs = errors(b), warns = b.issues.filter(i => i.level === 'warn');
  const leftOver = fit.r.left.map(it => it.name), turned = fit.across.map(id => cutB.parts.find(p => p.id === id)?.name ?? '').filter(Boolean);
  const listWords = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);

  const setLayout = (f: (l: Layout) => Layout) => update(d.id, x => ({layout: f(x.layout ?? defaultLayout(x.inputs))}));

  const fitInitialCrossbar = (candidate: Layout) => {
    if (d.layout || inp.structure !== 'parallel' || !candidate.stretcher.on) return candidate;
    const fitted = findStretcherPosition(inp, candidate);
    return fitted ? {...candidate, stretcher: fitted} : candidate;
  };

  async function ask(text: string) {
    setBusy(true); setFail(null);
    const ac = new AbortController(); stop.current = ac;
    const history = text ? [...d.chat, {role: 'user' as const, text}] : d.chat;
    if (text) update(d.id, () => ({chat: history}));
    try {
      const a = await askAgent(inp, d.layout, d.chat, text, ac.signal);
      update(d.id, x => {
        if (x.inputs.seat !== inp.seat) return {};
        const next = fitInitialCrossbar(connectorModeOf(x.inputs) === 'custom' ? {...a.layout, tusk: x.layout?.tusk ?? false} : a.layout);
        return {layout: text || x.layout === d.layout ? next : x.layout, agentLayout: next,
          chat: [...history, {role: 'agent', text: a.reply, cost: a.cost}], cost: x.cost + a.cost};
      });
    } catch (e) {
      if (!ac.signal.aborted) setFail(e instanceof Error ? e.message : String(e));
      if (!d.layout && !ac.signal.aborted) update(d.id, x => ({layout: x.layout ?? fitInitialCrossbar(defaultLayout(x.inputs))}));
    } finally { setBusy(false); if (stop.current === ac) stop.current = null; }
  }

  // First visit: the agent lays it out. (Once per mount; leaving the step lets the answer land in the store anyway.)
  const started = useRef(false);
  useEffect(() => { if (!asym && !started.current && !d.layout) { started.current = true; void ask(''); } /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);
  useEffect(() => { chatEnd.current?.scrollIntoView({block: 'nearest'}); }, [d.chat.length, busy]);

  const send = () => { const t = msg.trim(); if (!t || busy) return; setMsg(''); void ask(t); };
  const st = layout.stretcher;
  const connectorMode = connectorModeOf(inp);
  const automaticBar = inp.structure === 'parallel' && connectorMode === 'automatic';
  const fitStretcher = () => {
    const fitted = findStretcherPosition(inp, {...layout, stretcher: {...st, on: true}});
    setStretcherMessage(fitted
      ? `Crossbar fitted at ${(fitted.top - fitted.bottom).toFixed(2)} in high.`
      : 'No solid position fits the crossbar. Try a flush tenon or adjust the leg outline.');
    if (fitted) setLayout(l => ({...l, stretcher: fitted}));
  };
  const hasBar = connectorMode === 'custom' || automaticBar && st.on;
  const sb = bounds(b.seat), span = Math.max(sb.hi[0] - sb.lo[0], sb.hi[1] - sb.lo[1]) / IN;

  const firstFailure = b.issues.find(issue => issue.level === 'error');
  const failureStep = firstFailure?.editStep ?? (!firstFailure && fit.fitFailure ? 'material' : undefined);
  const hasFailure = !!firstFailure || leftOver.length > 0;
  const fixLabel = STEPS.find(step => step.id === failureStep)?.label;
  const failureText = firstFailure && failureStep !== 'material'
    ? `Redesign ${fixLabel === 'Assemble' || !fixLabel ? 'the layout' : fixLabel.toLowerCase()} or find more material`
    : failureStep === 'material' ? 'Adjust your material settings or find more material' : 'Redesign the layout or find more material';
  const editLink = (step: Parameters<typeof stepHash>[1]) => ({
    href: stepHash(d.id, step),
    onClick: () => update(d.id, () => ({step})),
  });
  const failureHeading = <><span className="d2-failure-arrow" aria-hidden="true">↖</span><span><strong>Can't be made</strong><small>{failureText}</small></span></>;

  return (
    <section className="d2-step d2-design">
      <div className="d2-stage">
        <div className="d2-tabs" role="tablist">
          {([['3d', '3D'], ['top', 'From above'], ['parts', 'Parts'], ['sheet', 'Cut sheet']] as [Tab, string][]).map(([id, label]) => (
            <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)}>{label}</button>
          ))}
        </div>
        <div className="d2-view">
          {tab === '3d' && <View3D b={b} />}
          {tab === 'top' && <TopView b={b} />}
          {tab === 'parts' && <PartsView b={b} fit={inp.fitMm} />}
          {tab === 'sheet' && cut && (
            <div className="d2-sheets">
              {cut.unplaced.length > 0 && <p className="d2-warn d2-fit-warn">{cut.fitFailure ?? `The placement search left these parts unplaced: ${listWords(cut.unplaced)}. They may still fit in a different layout.`}</p>}
              {cut.sheets.map(s => <CutSheet key={s.source} sheet={s}
                label={sheetsOf(cutInp).length > 1 ? `Sheet ${s.source + 1} · ${(s.w / IN).toFixed(0)} × ${(s.h / IN).toFixed(0)} in` : undefined}
                onMove={(id, dx, dy) => movePart(s.source, id, dx, dy)} />)}
              {isModel && <p className="d2-muted">1:4 model on your sheets ({sheetsWords(cutInp)}).</p>}
              {cut.sheets.length > 1 && <p className="d2-muted">Uses {cut.sheets.length} of your {sheetsOf(inp).length} sheets: {cut.sheets.map(s => `sheet ${s.source + 1} (${sheetsOf(inp)[s.source].w} × ${sheetsOf(inp)[s.source].h} in)`).join(', ')}.</p>}
            </div>
          )}
          {busy && !d.layout && <div className="d2-veil">Laying out your stool…</div>}
        </div>
      </div>

      <aside className="d2-panel">
        <Next d={d} to="strength" label="Check strength" complete={leftOver.length === 0} disabled={errs.length > 0} />
        <div className={'d2-status' + (errs.length ? ' is-bad' : warns.length || leftOver.length ? ' is-warn' : ' is-ok') + (hasFailure ? ' has-failure-banner' : '')}>
          {hasFailure
            ? failureStep
              ? <a className="d2-failure-heading" {...editLink(failureStep)}>{failureHeading}</a>
              : <button type="button" className="d2-failure-heading" onClick={() => setTab(firstFailure ? 'parts' : 'sheet')}>{failureHeading}</button>
            : <b>{warns.length ? 'Buildable, with notes' : 'Buildable'}</b>}
          <ul>
            {leftOver.length > 0 ? <li>{fit.fitFailure ?? `Unplaced: ${listWords(leftOver)}. Try another layout.`}</li>
              : <li className="d2-muted">Fits on {fit.r.out.length > 1 ? `${fit.r.out.length} of your sheets` : `your ${sheetsWords({sheetW: sheetsOf(cutInp)[fit.r.out[0]?.source ?? 0].w, sheetH: sheetsOf(cutInp)[fit.r.out[0]?.source ?? 0].h})} sheet`}{isModel ? ' at 1:4' : ''}.</li>}
            {turned.length > 0 && <li>{listWords(turned)} only {turned.length === 1 ? 'fits' : 'fit'} turned across the grain, which makes {turned.length === 1 ? 'it' : 'them'} weaker.</li>}
            {b.issues.map((i, k) => <li key={k} className={i.level === 'error' ? 'd2-err' : ''}>{i.editStep ? <a className="d2-issue-link" {...editLink(i.editStep)}>{i.text}</a> : i.text}</li>)}
          </ul>
          {b.issues.some(issue => issue.location) && <button type="button" className="d2-link" onClick={() => setTab('parts')}>Show narrow areas on parts</button>}
        </div>


        {asym && <a className="d2-link" href={stepHash(d.id, 'placement')}>Edit leg placement</a>}
        {!asym && <div className="d2-chat">
          {d.chat.length === 0 && !busy ? <details className="d2-chat-help">
            <summary>Ask for changes</summary>
            !busy && <p className="d2-muted">The agent lays out the base around your drawings. Ask it for changes, like “move the legs further apart” or “put the shelf higher”.</p>
          </details> : <h3>Ask for changes</h3>}
          <div className="d2-msgs">
            {d.chat.map((c, i) => <p key={i} className={'d2-msg d2-msg-' + c.role}>{c.text}</p>)}
            {busy && <p className="d2-msg d2-msg-agent d2-thinking">Thinking…</p>}
            {fail && <p className="d2-err">{fail}</p>}
            <div ref={chatEnd} />
          </div>
          <form className="d2-ask" onSubmit={e => { e.preventDefault(); send(); }}>
            <input type="text" value={msg} onChange={e => setMsg(e.target.value)} placeholder="Tell the agent what to change" enterKeyHint="send" disabled={busy} />
            {busy ? <button type="button" className="d2-btn" onClick={() => stop.current?.abort()}>Stop</button> : <button type="submit" className="d2-btn d2-btn-go" disabled={!msg.trim()}>Send</button>}
          </form>
          <div className="d2-chat-foot">
            <button type="button" className="d2-link" disabled={busy} onClick={() => void ask('Lay it out again from scratch.')}>Start the layout over</button>
            {d.cost > 0 && <span className="d2-muted">${d.cost.toFixed(3)} so far</span>}
          </div>
        </div>}

        {inp.structure === 'parallel' && <section className="d2-card" aria-labelledby="crossbar-heading">
          <h3 id="crossbar-heading">{connectorMode === 'custom' ? 'Custom crossbar' : hasBar ? 'Automatic crossbar' : 'No crossbar'}</h3>
          {automaticBar && hasBar && <p className="d2-small">Auto-fit finds solid wood on both legs and moves or shortens the automatic bar to fit.</p>}
          {connectorMode === 'custom' && <p className="d2-small">A key wedges the joint tight when the crossbar end has enough wood.</p>}
          {hasBar && <div className="d2-toggles" role="group" aria-label="Crossbar attachment">
            <button type="button" className="d2-toggle" aria-pressed={!layout.tusk} onClick={() => setLayout(l => ({...l, tusk: false}))}>Flush tenons</button>
            <button type="button" className="d2-toggle" aria-pressed={layout.tusk} onClick={() => setLayout(l => ({...l, tusk: true}))}>Keyed tusk tenons</button>
          </div>}
          {hasBar && <div className="d2-toggles">
            {automaticBar && <button type="button" className="d2-btn" onClick={fitStretcher}>Auto-fit crossbar</button>}
            <button type="button" className="d2-btn" onClick={() => setConnectorMode(d.id, 'none')}>Remove crossbar</button>
          </div>}
          {b.crossbarPreview && <p className="d2-warn">The blue crossbar shows your sketch while the attachment needs adjustment.</p>}
          {automaticBar && stretcherMessage && <p role="status">{stretcherMessage}</p>}
        </section>}

        <details className="d2-card d2-adjust" open>
          <summary>Adjust by hand</summary>
          {!asym && layout.arrangement !== 'cross' && <Slider label="Between legs" value={layout.spread} min={1} max={Math.ceil(span)} onChange={v => setLayout(l => ({...l, spread: v}))} />}
          {!asym && <Slider label={layout.arrangement === 'cross' ? 'Where they cross' : 'Slide along'} value={layout.slide} min={-Math.ceil(span / 2)} max={Math.ceil(span / 2)} onChange={v => setLayout(l => ({...l, slide: v}))} />}
          <Slider label="Seat size" value={layout.seatScale * 100} min={50} max={150} step={1} unit="%" onChange={v => setLayout(l =>
            refitSeatLayout(inp, {...l, seatScale: v / 100}, inp.seat, l.seatScale))} />
          <div className="d2-toggles">
            <span className="d2-muted">Max tabs per edge</span>
            {([1, 2, 3] as const).map(n => <button key={n} type="button" className="d2-toggle" aria-pressed={layout.tabs === n} onClick={() => setLayout(l => ({...l, tabs: n}))}>{n}</button>)}
          </div>
          {d.agentLayout && d.agentLayout !== d.layout && <button type="button" className="d2-link" onClick={() => update(d.id, x => ({layout: x.agentLayout}))}>Back to the agent's layout</button>}
        </details>

        <div ref={filesPanel} tabIndex={-1} className="d2-card d2-files">
          <h3>Cut files</h3>
          <div className="d2-seg" role="group" aria-label="Scale">
            <button type="button" aria-pressed={!isModel} onClick={() => update(d.id, () => ({cutScale: 'full'}))}>Full size</button>
            <button type="button" aria-pressed={isModel} onClick={() => update(d.id, () => ({cutScale: 'model'}))}>1:4 model</button>
          </div>
          {isModel ? <>
            <p className="d2-muted">Quarter-scale outlines for 1/4 in plywood ({cutInp.tMm.toFixed(2)} mm). Slots {(cutInp.tMm + cutInp.fitMm).toFixed(2)} mm wide.{model?.keysOff ? ' The stretcher is too short at 1:4 for key slots, so the model uses flush tenons.' : ''}</p>
          </> : methodOf(inp) === 'laser' && <p className="d2-muted">{stockWords(inp)}, measured {inp.tMm} mm. Slots {(inp.tMm + inp.fitMm).toFixed(2)} mm wide. Kerf compensation {inp.kerfMm} mm; cut lines 0.1 pt.</p>}
          {isModel && cutErrs.length > 0 && <ul className="d2-err d2-model-errs">{cutErrs.map((e, i) => <li key={i}>At 1:4: {e.text}</li>)}</ul>}
          <div className="d2-file-btns">
            {methodOf(cutInp) === 'cnc' ? <>
              <button type="button" className="d2-btn d2-btn-go" disabled={cutErrs.length > 0 || leftOver.length > 0} onClick={() => {
                const c = files(), base = `${slug(d.name)}${isModel ? '-1to4' : ''}`;
                const vectors = c.sheets.flatMap(s => {
                  const sheet = `${base}-sheet${s.index + 1}`;
                  return [
                    {name: `${sheet}-inside.svg`, text: s.inside!},
                    {name: `${sheet}-outside.svg`, text: s.outside!},
                    {name: `${sheet}.dxf`, text: s.dxf},
                  ];
                });
                const instructions = {name: `${base}-cnc-instructions.txt`, text: cncInstructions(c, cutInp, d.name, base)};
                download(`${base}-carbide-create.zip`, zipOf([...vectors, instructions]));
              }}>Download for Carbide Create</button>
            </> : <>
            <button type="button" className="d2-btn d2-btn-go" disabled={cutErrs.length > 0 || leftOver.length > 0} onClick={() => { const c = files(); c.sheets.forEach((s, i) => download(fileName(i, c.sheets.length, 'svg'), s.svg, 'image/svg+xml')); }}>Download SVG</button>
            <button type="button" className="d2-btn" disabled={cutErrs.length > 0 || leftOver.length > 0} onClick={() => { const c = files(); c.sheets.forEach((s, i) => download(fileName(i, c.sheets.length, 'dxf'), s.dxf, 'application/dxf')); }}>Download DXF</button>
            </>}
          </div>
          {cutErrs.length > 0 && <p className="d2-muted">Fix the problems for this scale to download.</p>}
          {methodOf(cutInp) === 'cnc' && cutErrs.length === 0 && leftOver.length === 0 && <details className="d2-more">
            <summary>CNC instructions</summary>
            <pre className="d2-cnc-steps">{cncInstructions(files(), cutInp, d.name, `${slug(d.name)}${isModel ? '-1to4' : ''}`)}</pre>
          </details>}
        </div>
      </aside>
    </section>
  );
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'stool';
