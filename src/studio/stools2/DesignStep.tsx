/**
 * Step 4: the agent lays the stool out around the drawings; the designer adjusts it by hand or by asking. Every
 * change rebuilds the stool here and is checked; cut files are written from whatever is on screen.
 */
import {useEffect, useMemo, useRef, useState} from 'react';
import {bounds, type Region} from '../../flatpack/region';
import {build, centroid, defaultLayout, errors, findStretcherPosition, IN, material, scaleModel, type Build, type Inputs, type Layout} from '../../stools2/engine';
import {cutFiles, fitStrip} from '../../stools2/fab';
import {askAgent} from './agent';
import {update, type Design2} from './store';
import {View3D} from './View3D';
import {DEFAULT_WEIGHT_LB, LB, runStrength} from './fortify';
import type {StrengthResult} from '../../stools2/solver';

type Tab = '3d' | 'top' | 'parts' | 'sheet';

const pathOf = (r: Region, flipY = true) => r.map(l => `M${l.map(([x, y]) => `${x.toFixed(1)} ${(flipY ? -y : y).toFixed(1)}`).join('L')}Z`).join('');

function TopView({b}: {b: Build}) {
  const sb = bounds(b.seat), pad = 40;
  const box = {x: sb.lo[0] - pad, y: -sb.hi[1] - pad, w: sb.hi[0] - sb.lo[0] + 2 * pad, h: sb.hi[1] - sb.lo[1] + 2 * pad};
  const c = centroid(b.seat), t = b.t;
  return (
    <svg className="d2-2d" viewBox={`${box.x} ${box.y} ${box.w} ${box.h}`} role="img" aria-label="The stool from above">
      <path d={pathOf(material(b.parts[0]))} className="d2-top-seat" fillRule="evenodd" />
      {b.parts.slice(1).filter(p => p.role === 'key').map(p => <path key={p.id} d={pathOf(p.body)} className="d2-top-key" />)}
      {b.parts.slice(1).filter(p => p.role !== 'key').map(p => {
        const bb = bounds(p.body), u0 = bb.lo[0], u1 = bb.hi[0];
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
      {b.parts.map(p => {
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

function download(name: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], {type}));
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

export function DesignStep({d}: {d: Design2}) {
  const inp = d.inputs;
  const layout = useMemo(() => d.layout ?? defaultLayout(inp), [d.layout, inp]);
  const b = useMemo(() => build(inp, layout), [inp, layout]);
  const [tab, setTab] = useState<Tab>('3d');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [fail, setFail] = useState<string | null>(null);
  const [checkingStretcher, setCheckingStretcher] = useState(false);
  const [comparison, setComparison] = useState<{
    input: Inputs; layout: Layout; weight: number; withBar?: StrengthResult; withoutBar?: StrengthResult; error?: string;
  } | null>(null);
  const [stretcherMessage, setStretcherMessage] = useState<string | null>(null);
  const stop = useRef<AbortController | null>(null);
  const chatEnd = useRef<HTMLDivElement>(null);
  // What the cut files are for: the stool itself, or its 1:4 model cut from a thinner sheet.
  const isModel = d.cutScale === 'model', modelT = d.modelTMm ?? (inp.fullSize ? inp.tMm / 4 : 1.6);
  const model = useMemo(() => {
    if (!isModel) return null;
    const m = scaleModel(inp, layout, 0.25, modelT);
    let mb = build(m.inp, m.lay, {k: 0.25}), keysOff = false;
    // A quarter-size stretcher is often too short for a key slot as thick as the sheet: use flush tenons then.
    if (errors(mb).length && m.lay.tusk) { const flush = build(m.inp, {...m.lay, tusk: false}, {k: 0.25}); if (errors(flush).length < errors(mb).length) { mb = flush; keysOff = true; } }
    return {inp: m.inp as Inputs, b: mb, keysOff};
  }, [isModel, inp, layout, modelT]);
  const cutB = model?.b ?? b, cutInp = model?.inp ?? inp, cutTag = isModel ? '1:4' : undefined;
  const cutErrs = errors(cutB);
  const files = () => cutFiles(cutB, cutInp, d.name, cutTag);
  const fileName = (i: number, n: number, ext: string) => `${slug(d.name)}${isModel ? '-1to4' : ''}${n > 1 ? `-sheet${i + 1}` : ''}.${ext}`;
  const cut = useMemo(() => (tab === 'sheet' ? cutFiles(cutB, cutInp, d.name, cutTag) : null), [tab, cutB, cutInp, d.name, cutTag]);
  const errs = errors(b), warns = b.issues.filter(i => i.level === 'warn');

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
      const next = fitInitialCrossbar(a.layout);
      update(d.id, x => ({layout: next, agentLayout: next, chat: [...history, {role: 'agent', text: a.reply, cost: a.cost}], cost: x.cost + a.cost}));
    } catch (e) {
      if (!ac.signal.aborted) setFail(e instanceof Error ? e.message : String(e));
      if (!d.layout && !ac.signal.aborted) update(d.id, x => ({layout: x.layout ?? fitInitialCrossbar(defaultLayout(x.inputs))}));
    } finally { setBusy(false); if (stop.current === ac) stop.current = null; }
  }

  // First visit: the agent lays it out. (Once per mount; leaving the step lets the answer land in the store anyway.)
  const started = useRef(false);
  useEffect(() => { if (!started.current && !d.layout) { started.current = true; void ask(''); } /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);
  useEffect(() => { chatEnd.current?.scrollIntoView({block: 'nearest'}); }, [d.chat.length, busy]);

  const send = () => { const t = msg.trim(); if (!t || busy) return; setMsg(''); void ask(t); };
  const st = layout.stretcher, H = inp.heightIn;
  const fitStretcher = () => {
    const fitted = findStretcherPosition(inp, {...layout, stretcher: {...st, on: true}});
    setStretcherMessage(fitted
      ? `Stretcher fitted at ${(fitted.top - fitted.bottom).toFixed(2)} in high.`
      : 'No solid position fits the stretcher. Try a flush tenon or adjust the leg outline.');
    if (fitted) setLayout(l => ({...l, stretcher: fitted}));
  };
  const weight = d.weightLb ?? DEFAULT_WEIGHT_LB;
  const currentComparison = comparison?.input === inp && comparison.layout === layout && comparison.weight === weight ? comparison : null;
  const optionWithout = {...layout, stretcher: {...st, on: false}};
  async function testWithoutStretcher() {
    const snapshot = {input: inp, layout, weight};
    const candidate = build(inp, optionWithout);
    const blocked = errors(candidate)[0];
    setStretcherMessage(null);
    if (blocked) {
      setComparison({...snapshot, error: blocked.text});
      return;
    }
    setCheckingStretcher(true);
    setComparison(null);
    try {
      const withoutBar = await runStrength(inp, optionWithout, weight * LB);
      const withBar = st.on && !errs.length ? await runStrength(inp, layout, weight * LB).catch(() => undefined) : undefined;
      setComparison({...snapshot, withBar, withoutBar});
    } catch (error) {
      setComparison({...snapshot, error: error instanceof Error ? error.message : String(error)});
    } finally {
      setCheckingStretcher(false);
    }
  }
  const noBar = currentComparison?.withoutBar;
  const incomplete = !!noBar && (noBar.cases.length !== 3 || noBar.cases.some(c => !c.heats.length || (!c.tips && c.notes.length > 0)));
  const estimatedPass = !!noBar && !incomplete && noBar.cases.every(c => c.worst <= 1 && !c.tips);
  const resultLabel = (result: StrengthResult) => result.cases.some(c => c.tips)
    ? 'tipping predicted' : `${Math.round(result.worst * 100)}% peak estimated material utilization`;
  const sb = bounds(b.seat), span = Math.max(sb.hi[0] - sb.lo[0], sb.hi[1] - sb.lo[1]) / IN;
  const fid = b.fidelity;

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
              {cut.sheets.map(s => <div key={s.index} className="d2-sheet" dangerouslySetInnerHTML={{__html: s.svg.replace(/^<\?xml[^>]*>\s*/, '').replace(/width="[^"]*mm" height="[^"]*mm"/, 'preserveAspectRatio="xMidYMid meet"').replace('<g id="engrave">', `<rect width="${cut.w}" height="${cut.h}" fill="#fff" stroke="#888" stroke-width="2" vector-effect="non-scaling-stroke"/><g id="engrave">`)}} />)}
              {cut.unplaced.length > 0 && <p className="d2-warn">Did not fit: {cut.unplaced.join(', ')}.</p>}
              {isModel && <p className="d2-muted">1:4 model on a {cutInp.sheetW} × {cutInp.sheetH} in sheet.</p>}
              {cut.sheets.length > 1 && <p className="d2-warn">This needs {cut.sheets.length} sheets of {inp.sheetW} × {inp.sheetH} in.</p>}
            </div>
          )}
          {busy && !d.layout && <div className="d2-veil">Laying out your stool…</div>}
        </div>
        <div className="d2-fidelity">
          <span><b>Seat</b> {fid.seatScale === 1 ? 'exactly as drawn' : `drawn shape at ${(fid.seatScale * 100).toFixed(0)}%`}</span>
          <span><b>Legs</b> {fid.legNote ?? 'exactly as drawn'}</span>
          <span><b>Stock</b> ¾ in</span>
          {b.seatContacts.length > 0 && <span><b>Seat bearing</b> {b.seatContacts.map(({panel, length}) => `${panel} ${(length / IN).toFixed(2)} in`).join(' · ')}</span>}
          <span><b>{b.feetCount}</b> feet · <b>{b.parts.length}</b> parts · <b>{H}</b> in tall</span>
        </div>
      </div>

      <aside className="d2-panel">
        <div className={'d2-status' + (errs.length ? ' is-bad' : warns.length ? ' is-warn' : ' is-ok')}>
          <b>{errs.length ? 'Not buildable yet' : warns.length ? 'Buildable, with notes' : 'Buildable'}</b>
          {b.issues.length > 0 && <ul>{b.issues.map((i, k) => <li key={k} className={i.level === 'error' ? 'd2-err' : ''}>{i.text}</li>)}</ul>}
          {b.issues.some(issue => issue.location) && <button type="button" className="d2-link" onClick={() => setTab('parts')}>Show narrow areas on parts</button>}
        </div>

        <button type="button" className="d2-btn d2-btn-big" disabled={errs.length > 0} onClick={() => { update(d.id, () => ({step: 'strength'})); location.hash = `#/d/${d.id}/strength`; }}>Check strength →</button>

        <div className="d2-chat">
          <h3>Ask for changes</h3>
          <div className="d2-msgs">
            {d.chat.length === 0 && !busy && <p className="d2-muted">The agent lays out the base around your drawings. Ask it for changes, like “move the legs further apart” or “put the shelf higher”.</p>}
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
        </div>

        {inp.structure === 'parallel' && <section className="d2-card" aria-labelledby="stretcher-heading">
          <h3 id="stretcher-heading">Crossbar</h3>
          <div className="d2-toggles">
            <button type="button" className="d2-btn" onClick={fitStretcher}>Fit crossbar</button>
            <button type="button" className="d2-btn" disabled={checkingStretcher} onClick={() => void testWithoutStretcher()}>
              {checkingStretcher ? 'Checking…' : 'Test without crossbar'}
            </button>
          </div>
          {stretcherMessage && <p role="status">{stretcherMessage}</p>}
          {currentComparison?.error && <p className="d2-warn" role="status">Without crossbar: {currentComparison.error}</p>}
          {noBar && <div className="d2-stretcher-result" role="status">
            <p><b>At {weight} lb</b> · Without crossbar: {resultLabel(noBar)}
              {currentComparison.withBar && <> · With crossbar: {resultLabel(currentComparison.withBar)}</>}.</p>
            <p>{incomplete ? 'The check could not confirm this layout.'
              : estimatedPass ? 'The design is within the estimated limits for sitting, edge loading, and a sideways push.'
                : 'Keep a crossbar or revise the design.'} The estimate assumes tight joints. Joint play and repeated loads need a physical check.</p>
            {estimatedPass && st.on && <button type="button" className="d2-btn d2-btn-go" onClick={() => setLayout(l => ({...l, stretcher: {...l.stretcher, on: false}}))}>Use without crossbar</button>}
          </div>}
        </section>}

        <details className="d2-card d2-adjust" open>
          <summary>Adjust by hand</summary>
          <div className="d2-toggles">
            <button type="button" className="d2-toggle" aria-pressed={layout.turn} onClick={() => setLayout(l => ({...l, turn: !l.turn}))}>↻ Quarter turn</button>
            <button type="button" className="d2-toggle" aria-pressed={layout.flip} onClick={() => setLayout(l => ({...l, flip: !l.flip}))}>⇋ Mirror legs</button>
            {layout.arrangement !== 'cross' && <button type="button" className="d2-toggle" aria-pressed={st.on} onClick={() => setLayout(l => ({...l, stretcher: {...l.stretcher, on: !l.stretcher.on}}))}>▭ Stretcher</button>}
            {layout.arrangement !== 'cross' && st.on && <button type="button" className="d2-toggle" aria-pressed={layout.tusk} onClick={() => setLayout(l => ({...l, tusk: !l.tusk}))}>⧉ Keyed tusk tenons</button>}
          </div>
          {layout.arrangement !== 'cross' && <Slider label="Between legs" value={layout.spread} min={1} max={Math.ceil(span)} onChange={v => setLayout(l => ({...l, spread: v}))} />}
          {<Slider label={layout.arrangement === 'cross' ? 'Where they cross' : 'Slide along'} value={layout.slide} min={-Math.ceil(span / 2)} max={Math.ceil(span / 2)} onChange={v => setLayout(l => ({...l, slide: v}))} />}
          {layout.arrangement !== 'cross' && st.on && <>
            <Slider label="Stretcher position along legs" value={st.along ?? 0} min={-Math.ceil(span)} max={Math.ceil(span)} onChange={v => { setStretcherMessage(null); setLayout(l => ({...l, stretcher: {...l.stretcher, along: v}})); }} />

            <Slider label="Stretcher bottom" value={st.bottom} min={0} max={H - 1} onChange={v => setLayout(l => ({...l, stretcher: {...l.stretcher, bottom: Math.min(v, l.stretcher.top - 0.75)}}))} />
            <Slider label="Stretcher top" value={st.top} min={1} max={H} onChange={v => setLayout(l => ({...l, stretcher: {...l.stretcher, top: Math.max(v, l.stretcher.bottom + 0.75)}}))} />
          </>}
          <Slider label="Seat size" value={layout.seatScale * 100} min={50} max={150} step={1} unit="%" onChange={v => setLayout(l => ({...l, seatScale: v / 100}))} />
          <div className="d2-toggles">
            <span className="d2-muted">Max tabs per edge</span>
            {([1, 2, 3] as const).map(n => <button key={n} type="button" className="d2-toggle" aria-pressed={layout.tabs === n} onClick={() => setLayout(l => ({...l, tabs: n}))}>{n}</button>)}
          </div>
          {d.agentLayout && d.agentLayout !== d.layout && <button type="button" className="d2-link" onClick={() => update(d.id, x => ({layout: x.agentLayout}))}>Back to the agent's layout</button>}
        </details>

        <div className="d2-card d2-files">
          <h3>Cut files</h3>
          <div className="d2-seg" role="group" aria-label="Scale">
            <button type="button" aria-pressed={!isModel} onClick={() => update(d.id, () => ({cutScale: 'full'}))}>Full size</button>
            <button type="button" aria-pressed={isModel} onClick={() => update(d.id, () => ({cutScale: 'model'}))}>1:4 model</button>
          </div>
          {isModel ? <>
            <label className="d2-slider">
              <span>Model sheet thickness <b>{modelT.toFixed(2)} mm</b> <small className="d2-muted">({(modelT / IN).toFixed(3)} in)</small></span>
              <input type="range" min={1} max={inp.tMm} step={0.05} value={modelT} onChange={e => update(d.id, () => ({modelTMm: parseFloat(e.target.value)}))} />
            </label>
            <div className="d2-seg" role="group" aria-label="Model stock">
              <button type="button" aria-pressed={modelT === inp.tMm / 4} onClick={() => update(d.id, () => ({modelTMm: inp.tMm / 4}))}>Quarter thickness</button>
              <button type="button" aria-pressed={modelT === inp.tMm} onClick={() => update(d.id, () => ({modelTMm: inp.tMm}))}>Same stock</button>
            </div>
            <p className="d2-muted">Everything at a quarter size, with slots cut to this sheet. True to scale is {(inp.tMm / 4).toFixed(2)} mm. Measure the sheet you use. Kerf {cutInp.kerfMm} mm.{model?.keysOff ? ' The model uses flush tenons to fit its stock.' : ''}</p>
          </> : <p className="d2-muted">{inp.fullSize ? '¾ in stock' : 'Measured stock'} at {inp.tMm} mm. Slots {(inp.tMm + inp.fitMm).toFixed(2)} mm wide. Kerf compensation {inp.kerfMm} mm.</p>}
          {isModel && cutErrs.length > 0 && <ul className="d2-err d2-model-errs">{cutErrs.map((e, i) => <li key={i}>At 1:4: {e.text}</li>)}</ul>}
          <div className="d2-file-btns">
            <button type="button" className="d2-btn d2-btn-go" disabled={errs.length > 0 || cutErrs.length > 0} onClick={() => { const c = files(); c.sheets.forEach((s, i) => download(fileName(i, c.sheets.length, 'svg'), s.svg, 'image/svg+xml')); }}>Download SVG</button>
            <button type="button" className="d2-btn" disabled={errs.length > 0 || cutErrs.length > 0} onClick={() => { const c = files(); c.sheets.forEach((s, i) => download(fileName(i, c.sheets.length, 'dxf'), s.dxf, 'application/dxf')); }}>Download DXF</button>
            <button type="button" className="d2-btn" onClick={() => download(`fit-test-${cutInp.tMm.toFixed(2)}mm.svg`, fitStrip(cutInp), 'image/svg+xml')}>Fit test strip</button>
          </div>
          {errs.length > 0 && <p className="d2-muted">Fix the problems above to download.</p>}
          <details className="d2-more">
            <summary>How it goes together</summary>
            <ol className="d2-steps">
              {assembly(b).map((s, i) => <li key={i}>{s}</li>)}
            </ol>
          </details>
        </div>
      </aside>
    </section>
  );
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'stool';

function assembly(b: Build): string[] {
  const out: string[] = [];
  const laps = b.joints.filter(j => j.kind === 'cross-lap'), tenons = b.joints.filter(j => j.kind === 'tenon');
  const name = (id: number) => b.parts.find(p => p.id === id)?.name ?? '';
  for (const j of laps) out.push(`Slide ${name(j.b)} down onto ${name(j.a)} so their slots lock into a cross.`);
  if (tenons.length) out.push(`Push the stretcher tenons through the legs' mortises (${tenons.map(j => j.text).join(', ')}). Ease the legs apart a little to get the second end in.`);
  const keyed = b.joints.filter(j => j.kind === 'tusk');
  if (keyed.length) out.push(`Push the stretcher's tenons through both legs so they stick out, then drive a key down through the slot in each tenon, narrow end first, until it bears on the leg and pulls the joint tight. Tap the wide end to tighten; tap the narrow end to knock it down.`);
  out.push('Turn the seat upside down, set the base on it with every tab in its slot, and press it home (a mallet and a scrap block help with a tight fit).');
  out.push('Turn it over. The tabs should sit flush with the seat top; sand them if they stand proud.');
  return out;
}
