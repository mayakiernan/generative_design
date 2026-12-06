/**
 * Step 4: the agent lays the stool out around the drawings; the designer adjusts it by hand or by asking. Every
 * change rebuilds the stool here and is checked; cut files are written from whatever is on screen.
 */
import {useEffect, useMemo, useRef, useState} from 'react';
import {bounds, type Region} from '../../flatpack/region';
import {build, centroid, connectorModeOf, defaultLayout, errors, findStretcherPosition, IN, material, scaleModel, sheetsOf, sheetsWords, type Build, type Inputs, type Layout, stockWords, methodOf, legFootprint} from '../../stools2/engine';
import {cncInstructions, cutFiles, fitStrip, nestParts} from '../../stools2/fab';
import {askAgent} from './agent';
import {setConnectorMode, stepHash, update, type Design2} from './store';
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
      {b.parts.slice(1).filter(p => p.role !== 'key').map(p => {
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

export function download(name: string, text: string, type: string) {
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

/** "Parts use 24 × 21.3 in of the 24 × 48 in sheet; a 24 × 26.4 in piece is left." */
function sheetUse(s: {w: number; h: number; source: number; extent?: {x0: number; y0: number; x1: number; y1: number}}, many: boolean) {
  const e = s.extent!, f = (mm: number) => (mm / IN).toFixed(1).replace(/\.0$/, ''), tall = s.h >= s.w;
  const usedW = tall ? s.w : e.x1, usedH = tall ? e.y1 : s.h, left = tall ? s.h - e.y1 : s.w - e.x1;
  const which = many ? `sheet ${s.source + 1} (${f(s.w)} × ${f(s.h)} in)` : `the ${f(s.w)} × ${f(s.h)} in sheet`;
  return `Parts are packed into ${f(usedW)} × ${f(usedH)} in of ${which}` + (left > 25 ? `; a ${tall ? `${f(s.w)} × ${f(left)}` : `${f(left)} × ${f(s.h)}`} in piece is left.` : '.');
}

export function DesignStep({d}: {d: Design2}) {
  const inp = d.inputs;
  const asym = inp.structure === 'asymmetrical';
  const layout = useMemo(() => d.layout ?? defaultLayout(inp), [d.layout, inp]);
  const b = useMemo(() => build(inp, layout), [inp, layout]);
  const [tab, setTab] = useState<Tab>('3d');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [fail, setFail] = useState<string | null>(null);
  const [stretcherMessage, setStretcherMessage] = useState<string | null>(null);
  const stop = useRef<AbortController | null>(null);
  const chatEnd = useRef<HTMLDivElement>(null);
  // The 1:4 model is cut from the same sheet as the stool: same size, same thickness. Only the outlines shrink.
  const isModel = d.cutScale === 'model', modelT = inp.tMm;
  const model = useMemo(() => {
    if (!isModel) return null;
    const m = scaleModel(inp, layout, 0.25, modelT);
    const checks = {k: 0.25, fullSizePassed: errors(b).length === 0};
    let mb = build(m.inp, m.lay, checks), keysOff = false;
    // A quarter-size stretcher is often too short for a key slot as thick as the sheet: use flush tenons then.
    if (errors(mb).length && m.lay.tusk) { const flush = build(m.inp, {...m.lay, tusk: false}, checks); if (errors(flush).length < errors(mb).length) { mb = flush; keysOff = true; } }
    return {inp: m.inp as Inputs, b: mb, keysOff};
  }, [isModel, inp, layout, modelT, b]);
  const cutB = model?.b ?? b, cutInp = model?.inp ?? inp, cutTag = isModel ? '1:4' : undefined;
  // A 1:4 model keeps the full-size stock thickness, so its joints are chunky and some rules cannot hold at that
  // scale (a cross slot can take a leg's whole top edge). Its files wait only on the full-size stool passing; the
  // model's own problems are listed as notes.
  const cutErrs = isModel ? errors(b) : errors(cutB);
  const files = () => cutFiles(cutB, cutInp, d.name, cutTag);
  const fileName = (i: number, n: number, ext: string) => `${slug(d.name)}${isModel ? '-1to4' : ''}${n > 1 ? `-sheet${i + 1}` : ''}.${ext}`;
  const cut = useMemo(() => (tab === 'sheet' ? cutFiles(cutB, cutInp, d.name, cutTag) : null), [tab, cutB, cutInp, d.name, cutTag]);
  const errs = errors(b), warns = b.issues.filter(i => i.level === 'warn');
  // Does it fit the designer's sheets? A quick nest on every change (the cut sheet itself packs tighter).
  const fit = useMemo(() => nestParts(cutB, cutInp), [cutB, cutInp]);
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
              {cut.unplaced.length > 0 && <p className="d2-warn d2-fit-warn"><b>Does not fit:</b> {listWords(cut.unplaced)} {cut.unplaced.length === 1 ? 'is' : 'are'} left over. Add a sheet, or a bigger one, on the Material step; the files download once everything fits.</p>}
              {cut.sheets.map(s => <div key={s.index} className="d2-sheet" data-label={sheetsOf(cutInp).length > 1 ? `Sheet ${s.source + 1} · ${(s.w / IN).toFixed(0)} × ${(s.h / IN).toFixed(0)} in` : undefined} dangerouslySetInnerHTML={{__html: s.svg.replace(/^<\?xml[^>]*>\s*/, '').replace(/width="[^"]*mm" height="[^"]*mm"/, 'preserveAspectRatio="xMidYMid meet"').replace('<g id="engrave">', `<rect width="${s.w}" height="${s.h}" fill="#fff" stroke="#888" stroke-width="2" vector-effect="non-scaling-stroke"/>${s.outline ? `<path d="${pathOf([s.outline], false)}" fill="#edf3f5" stroke="#667982"/>` : ''}${s.keepOut.map(loop => `<path d="${pathOf([loop], false)}" fill="#f8ded9" stroke="#aa3327"/>`).join('')}<g id="engrave">`)}} />)}
              {isModel && <p className="d2-muted">1:4 model on your sheets ({sheetsWords(cutInp)}).</p>}
              {cut.sheets.length > 1 && <p className="d2-muted">Uses {cut.sheets.length} of your {sheetsOf(inp).length} sheets: {cut.sheets.map(s => `sheet ${s.source + 1} (${sheetsOf(inp)[s.source].w} × ${sheetsOf(inp)[s.source].h} in)`).join(', ')}.</p>}
              {cut.sheets.map(s => s.extent && <p key={'u' + s.index} className="d2-muted">{sheetUse(s, cut.sheets.length > 1)}</p>)}
            </div>
          )}
          {busy && !d.layout && <div className="d2-veil">Laying out your stool…</div>}
        </div>
        <div className="d2-fidelity">
          <span><b>Seat</b> {fid.seatScale === 1 ? 'exactly as drawn' : `drawn shape at ${(fid.seatScale * 100).toFixed(0)}%`}</span>
          <span><b>Legs</b> {fid.legNote ?? 'exactly as drawn'}</span>
          <span><b>Stock</b> {stockWords(inp)}</span>
          {b.seatContacts.length > 0 && <span><b>Seat contact</b> <small className="d2-muted">(tabs included)</small> {b.seatContacts.map(({panel, length}) => `${panel} ${(length / IN).toFixed(2)} in`).join(' · ')}</span>}
          <span><b>{b.feetCount}</b> feet · <b>{b.parts.length}</b> parts · <b>{inp.heightIn}</b> in tall</span>
        </div>
      </div>

      <aside className="d2-panel">
        <div className={'d2-status' + (errs.length ? ' is-bad' : warns.length || leftOver.length ? ' is-warn' : ' is-ok')}>
          <b>{errs.length ? 'Not buildable yet' : leftOver.length ? 'Buildable, but it does not fit your sheet' + (sheetsOf(cutInp).length > 1 ? 's' : '') : warns.length ? 'Buildable, with notes' : 'Buildable'}</b>
          <ul>
            {leftOver.length > 0 ? <li className="d2-err">{listWords(leftOver)} {leftOver.length === 1 ? 'does' : 'do'} not fit on your {sheetsWords(cutInp)} {sheetsOf(cutInp).length > 1 ? 'sheets' : 'sheet'}{isModel ? ' at 1:4' : ''}. Add a sheet, or use a bigger one, on the Material step.</li>
              : <li className="d2-muted">Fits on {fit.r.out.length > 1 ? `${fit.r.out.length} of your sheets` : `your ${sheetsWords({sheetW: sheetsOf(cutInp)[fit.r.out[0]?.source ?? 0].w, sheetH: sheetsOf(cutInp)[fit.r.out[0]?.source ?? 0].h})} sheet`}{isModel ? ' at 1:4' : ''}.</li>}
            {turned.length > 0 && <li>{listWords(turned)} only {turned.length === 1 ? 'fits' : 'fit'} turned across the grain, which makes {turned.length === 1 ? 'it' : 'them'} weaker.</li>}
            {b.issues.map((i, k) => <li key={k} className={i.level === 'error' ? 'd2-err' : ''}>{i.text}</li>)}
          </ul>
          {b.issues.some(issue => issue.location) && <button type="button" className="d2-link" onClick={() => setTab('parts')}>Show narrow areas on parts</button>}
        </div>


        {asym && <a className="d2-link" href={stepHash(d.id, 'placement')}>Edit leg placement</a>}
        {!asym && <div className="d2-chat">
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
        </div>}

        {inp.structure === 'parallel' && <section className="d2-card" aria-labelledby="crossbar-heading">
          <h3 id="crossbar-heading">{connectorMode === 'custom' ? 'Custom crossbar' : hasBar ? 'Automatic crossbar' : 'No crossbar'}</h3>
          <a className="d2-link" href={stepHash(d.id, 'crossbar')}>Edit crossbar</a>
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
            <p className="d2-muted">Every outline at a quarter size, cut from the same {stockWords(inp)} sheet: slots stay {(inp.tMm + inp.fitMm).toFixed(2)} mm wide, so the joints are chunkier than true scale.{model?.keysOff ? ' The stretcher is too short at 1:4 for key slots, so the model uses flush tenons.' : ''}</p>
          </> : <p className="d2-muted">{stockWords(inp)}, measured {inp.tMm} mm. Slots {(inp.tMm + inp.fitMm).toFixed(2)} mm wide. {methodOf(inp) === 'cnc' ? `Drawn at part size with dogboned joints for the bit; separate inside and outside cut files for Carbide Create.` : `Kerf compensation ${inp.kerfMm} mm; cut lines 0.1 pt.`}</p>}
          {isModel && cutB.issues.length > 0 && <div className="d2-model-errs">
            <p className="d2-muted d2-small">At 1:4 with full-thickness slots these rules do not quite hold. The model files still download; check these spots when you cut it:</p>
            <ul>{cutB.issues.map((issue, i) => <li key={i} className={issue.level === 'error' ? 'd2-warn' : 'd2-muted'}>{issue.text}</li>)}</ul>
          </div>}
          <div className="d2-file-btns">
            {methodOf(cutInp) === 'cnc' ? <>
              <button type="button" className="d2-btn d2-btn-go" disabled={cutErrs.length > 0} onClick={() => {
                const c = files(); if (c.unplaced.length) { setTab('sheet'); return; }
                const base = `${slug(d.name)}${isModel ? '-1to4' : ''}`;
                c.sheets.forEach(s => { download(`${base}-sheet${s.index + 1}-inside.svg`, s.inside!, 'image/svg+xml'); download(`${base}-sheet${s.index + 1}-outside.svg`, s.outside!, 'image/svg+xml'); download(`${base}-sheet${s.index + 1}.dxf`, s.dxf, 'application/dxf'); });
                download(`${base}-cnc-instructions.txt`, cncInstructions(c, cutInp, d.name, base), 'text/plain');
              }}>Download for Carbide Create</button>
              <button type="button" className="d2-btn" disabled={cutErrs.length > 0} onClick={() => { const c = files(); if (c.unplaced.length) { setTab('sheet'); return; } download(`${slug(d.name)}-cnc-instructions.txt`, cncInstructions(c, cutInp, d.name, `${slug(d.name)}${isModel ? '-1to4' : ''}`), 'text/plain'); }}>Instructions only</button>
            </> : <>
            <button type="button" className="d2-btn d2-btn-go" disabled={cutErrs.length > 0} onClick={() => { const c = files(); if (c.unplaced.length) { setTab('sheet'); return; } c.sheets.forEach((s, i) => download(fileName(i, c.sheets.length, 'svg'), s.svg, 'image/svg+xml')); }}>Download SVG</button>
            <button type="button" className="d2-btn" disabled={cutErrs.length > 0} onClick={() => { const c = files(); if (c.unplaced.length) { setTab('sheet'); return; } c.sheets.forEach((s, i) => download(fileName(i, c.sheets.length, 'dxf'), s.dxf, 'application/dxf')); }}>Download DXF</button>
            </>}
            <button type="button" className="d2-btn" onClick={() => download(`fit-test-${cutInp.tMm.toFixed(2)}mm.svg`, fitStrip(cutInp), 'image/svg+xml')}>Fit test strip</button>
          </div>
          {cutErrs.length > 0 && <p className="d2-muted">{isModel ? 'Fix the full-size stool first (see above): the 1:4 model is cut from a stool that passes.' : 'Fix the problems above to download this cut file.'}</p>}
          {cutErrs.length === 0 && leftOver.length > 0 && <p className="d2-muted">Some parts do not fit your sheets yet: the buttons show the cut sheet until they do.</p>}
          {methodOf(cutInp) === 'cnc' && cutErrs.length === 0 && <details className="d2-more">
            <summary>CNC instructions</summary>
            <pre className="d2-cnc-steps">{cncInstructions(files(), cutInp, d.name, `${slug(d.name)}${isModel ? '-1to4' : ''}`)}</pre>
          </details>}
          <details className="d2-more">
            <summary>How it goes together</summary>
            <ol className="d2-steps">
              {assembly(b).map((s, i) => <li key={i}>{s}</li>)}
            </ol>
          </details>
        </div>
      </aside>
      <Next d={d} to="strength" label="Check strength" disabled={asym || errs.length > 0 || connectorMode === 'custom'} note={asym ? 'Strength checks are unavailable for asymmetrical leg layouts.' : connectorMode === 'custom' ? 'Strength checks are available with an automatic crossbar or no crossbar.' : undefined} />
    </section>
  );
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'stool';

function assembly(b: Build): string[] {
  const out: string[] = [];
  const laps = b.joints.filter(j => j.kind === 'cross-lap'), tenons = b.joints.filter(j => j.kind === 'tenon');
  const name = (id: number) => b.parts.find(p => p.id === id)?.name ?? '';
  const angled = laps.some(joint => b.parts.find(part => part.id === joint.a)?.legPose);
  if (angled) out.push('Assemble the slotted legs from highest leg number to lowest. Slide each lower-numbered leg down onto the legs it crosses.');
  else for (const j of laps) out.push(`Slide ${name(j.a)} down onto ${name(j.b)} so their slots lock into a cross.`);
  const legTenons = tenons.filter(j => b.parts.find(p => p.id === j.a)?.legPose);
  for (const j of legTenons) out.push(`Slide the end tab on ${name(j.a)} into the enclosed slot on ${name(j.b)}.`);
  const crossbarTenons = tenons.filter(j => !legTenons.includes(j));
  if (crossbarTenons.length) out.push(`Push the crossbar tenons through the legs' mortises (${crossbarTenons.map(j => j.text).join(', ')}). Ease the legs apart a little to get the second end in.`);
  const keyed = b.joints.filter(j => j.kind === 'tusk');
  if (keyed.length) out.push(`Push the stretcher's tenons through both legs so they stick out, then drive a key down through the slot in each tenon, narrow end first, until it bears on the leg and pulls the joint tight. Tap the wide end to tighten; tap the narrow end to knock it down.`);
  out.push('Turn the seat upside down, set the base on it with every tab in its slot, and press it home (a mallet and a scrap block help with a tight fit).');
  out.push('Turn it over. The tabs should sit flush with the seat top; sand them if they stand proud.');
  return out;
}
