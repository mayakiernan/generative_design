import {useEffect, useMemo, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import * as S from './vendor/model.mjs';
import * as F from './vendor/fit.mjs';
import type {Point, PoolDesign} from './vendor/fit.mjs';
import type {Evaluation, Params, Rule, RuleState, Rulebook} from './vendor/model.mjs';
import {type Dataset, type Rec, loadDataset, paramsOf, measuresOf, describe, marketRecs, evaluateRec, fmt, plain, FAMILY} from './data';
import {featureTable, standardize, project, coords, kmeans, nearestCenter, columnWeights, axisLabel, type FeatureTable} from './space';
import {SketchPad} from './SketchPad';
import {Viewer, type Thread} from './Viewer';
import {SpaceMap, type MapPoints} from './SpaceMap';
import {Gallery, type TopGroup, type Placed} from './Gallery';
import {Silhouette, Verdict} from './parts';
import {costOf, money, stlOf, download, slug} from './flow';

const PALETTE = ['#B891B6', '#EBD300', '#2B2B2B', '#7FA39C', '#D9824B', '#6E7FB8', '#A8A59C'];
const K_CLUSTERS = 7;
type ColorBy = 'cluster' | 'make' | 'form' | 'mouth' | 'capacity';
const COLOR_BY: [ColorBy, string][] = [['cluster', 'Cluster'], ['make', 'Can it be made'], ['form', 'Form'], ['mouth', 'Mouth'], ['capacity', 'Capacity']];
const LEGEND: Partial<Record<ColorBy, [string, string][]>> = {
  make: [['#2B2B2B', 'Can be made'], ['#EBD300', 'Fails a test'], ['#D9824B', "Can't be made"]],
  form: [['#2B2B2B', 'Bottle'], ['#B891B6', 'Tumbler']],
  mouth: [['#B891B6', 'Narrow'], ['#EBD300', 'Wide'], ['#D9824B', 'Non-standard'], ['#7FA39C', 'Tumbler rim']],
  capacity: [['#E3E1D9', 'Small'], ['#2B2B2B', 'Large']],
};
const hex = (h: string): [number, number, number] => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16) / 255) as [number, number, number];

interface Base { recs: Rec[]; raw: [string, string, number][][]; sig: number[][]; table: FeatureTable }

export function BottleStudio({strokes, setStrokes, screen, onBack, onSpace, onSave, saved, showConstraints, capacity, setCapacity, chosen, chosenLabel, onUse, onUnuse, onQA}: {
  strokes: Point[][];
  setStrokes: (strokes: Point[][]) => void;
  screen: 'assessment' | 'space';
  onBack: () => void;
  onSpace: () => void;
  onSave: () => void;
  saved: boolean;
  showConstraints: boolean;
  capacity: number;
  setCapacity: (ml: number) => void;
  /** A closest-buildable design used in place of the sketch. */
  chosen?: Params;
  chosenLabel?: string;
  onUse: (p: Params, label: string) => void;
  onUnuse: () => void;
  onQA: () => void;
}) {
  const [D, setD] = useState<Dataset | null>(null);
  const [base, setBase] = useState<Base | null>(null);
  const [state, setState] = useState<RuleState>({__market: 'US'});
  const [publicLids, setPublicLids] = useState(true);
  const [weights, setWeights] = useState<Record<string, number>>(() => Object.fromEntries(S.GROUPS.map(g => [g.id, 1])));
  const [view, setView] = useState<'gallery' | 'map'>('gallery');
  const [colorBy, setColorBy] = useState<ColorBy>('cluster');
  const [focus, setFocus] = useState<number | null>(null);
  const [open, setOpen] = useState<Rec | null>(null);
  const [tip, setTip] = useState<{text: string; x: number; y: number} | null>(null);
  const [section, setSection] = useState(false);
  const [cap, setCap] = useState(false);
  const [thread, setThread] = useState<Thread>('outer');

  useEffect(() => { loadDataset().then(setD); }, []);
  const book: Rulebook | null = D?.rulebook ?? null;

  // Profiles, outlines and map features for every design, once.
  useEffect(() => {
    if (!D) return;
    const t = setTimeout(() => {
      const recs: Rec[] = [], raw: [string, string, number][][] = [], sig: number[][] = [];
      for (let i = 0; i < D.designs.id.length; i++) {
        const p = paramsOf(D, i);
        if (p.wall !== 'double') continue;
        const prof = S.buildProfile(p), m = measuresOf(D, i);
        recs.push({key: D.designs.id[i], kind: 'design', label: D.designs.id[i], sub: describe(p), p, prof, m, index: i});
        raw.push(S.features(prof, p, m));
        sig.push(F.signature(prof));
      }
      setBase({recs, raw, sig, table: featureTable(raw)});
    }, 30);
    return () => clearTimeout(t);
  }, [D]);

  const evs = useMemo(() => (base && book ? base.recs.map(r => evaluateRec(r, book, state)) : []), [base, book, state]);
  const proj = useMemo(() => (base ? project(base.table, weights) : null), [base, weights]);
  const clusters = useMemo(() => (base && proj ? kmeans(base.table, proj.w, K_CLUSTERS) : null), [base, proj]);
  const market = useMemo(() => (book ? marketRecs(book).filter(r => r.p.wall === 'double') : []), [book]);

  // ---------- the sketch ----------
  const read = useMemo(() => F.silhouette(strokes), [strokes]);
  const judged = useMemo(() => (read && book ? F.judgeSketch(read.r, {capacity, book, state}) : null), [read, book, capacity, state]);
  const chosenRec: Rec | null = useMemo(() => {
    if (!chosen || !book) return null;
    const prof = S.buildProfile(chosen), m = S.measure(prof, chosen, F.procOf(book));
    const rec: Rec = {key: 'chosen', kind: 'fit', label: chosenLabel ?? 'Chosen design', sub: describe(chosen), p: chosen, prof, m, sig: F.signature(prof)};
    return {...rec, ev: evaluateRec(rec, book, state)};
  }, [chosen, chosenLabel, book, state]);
  const blockingRule = chosenRec ? undefined : judged?.double.ev.rules.find(result => result.rule.tier === 'make' && !result.ok);
  const sketchFlag = blockingRule ? plain(blockingRule.rule, blockingRule.value) : undefined;
  const sketchOk = chosenRec ? 'Using ' + chosenRec.label + '. Dashed: your sketch' : judged?.double.ev.canMake ? 'Every forming rule passes at this size.' : undefined;
  const [fits, setFits] = useState<Rec[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!read || !base || !book) { setFits([]); return; }
    setBusy(true);
    const t = setTimeout(() => {
      const pool: PoolDesign[] = [];
      base.recs.forEach((r, i) => {
        if (!evs[i]?.feasible) return;
        if (publicLids && !['narrow', 'wide', 'rim'].includes(r.m.mouth_family)) return;
        pool.push({id: r.key, p: r.p, m: r.m, family: r.m.mouth_family, sig: base.sig[i]});
      });
      const res = F.findDesigns(read.r, {pool, book, state, cap: capacity, capTol: 0.1});
      setFits(res.picks.map((pk, k) => {
        const prof = S.buildProfile(pk.p);
        return {key: 'fit-' + k, kind: 'fit', label: '#' + (k + 1) + ' · ' + fmt(Math.round(Number(pk.m.capacity_ml)), 'mL'), sub: describe(pk.p) + ' · ' + (FAMILY[pk.family] ?? pk.family), p: pk.p, prof, m: pk.m, sig: pk.sig, g: pk.g, parent: pk.parent};
      }));
      setBusy(false);
    }, 250);
    return () => clearTimeout(t);
  }, [read, base, book, state, capacity, publicLids, evs]);

  const sketchRec: Rec | null = useMemo(() => {
    if (!judged || !read) return null;
    const j = judged.double;
    return {key: 'sketch', kind: 'sketch', label: 'Your sketch', sub: capacity + ' mL', p: j.cfg, prof: j.prof, m: j.m, sig: read.r};
  }, [judged, read, capacity]);

  // ---------- the map ----------
  const extra = useMemo(() => [...market, ...fits, ...(sketchRec ? [sketchRec] : [])], [market, fits, sketchRec]);
  const extraCoords = useMemo(() => {
    if (!base || !proj || !clusters) return [];
    return extra.map(r => {
      const z = standardize(base.table, S.features(r.prof, r.p, r.m));
      return {z, xyz: coords(proj, z), cluster: nearestCenter(clusters.centers, z, proj.w)};
    });
  }, [extra, base, proj, clusters]);

  const clusterInfo = useMemo(() => {
    if (!base || !clusters) return [];
    const info = Array.from({length: K_CLUSTERS}, (_, c) => ({c, n: 0, make: 0, members: [] as number[]}));
    clusters.assign.forEach((c, i) => { info[c].n++; info[c].members.push(i); if (evs[i]?.canMake) info[c].make++; });
    const used = new Set<string>();
    return info.map(x => {
      const ms = x.members.map(i => base.recs[i]);
      const maj = (f: (r: Rec) => string) => { const cnt: Record<string, number> = {}; ms.forEach(r => { const k = f(r); cnt[k] = (cnt[k] ?? 0) + 1; }); return Object.entries(cnt).sort((a, b) => b[1] - a[1])[0]?.[0] ?? ''; };
      const med = (f: (r: Rec) => number) => { const v = ms.map(f).sort((a, b) => a - b); return v[v.length >> 1] ?? 0; };
      const form = maj(r => String(r.p.form)), fam = maj(r => r.m.mouth_family);
      const cap = med(r => Number(r.m.capacity_ml)), hd = med(r => Number(r.m.h_over_d));
      let label = (form === 'tumbler' ? 'tumblers' : 'bottles') + (form === 'bottle' ? ', ' + (FAMILY[fam] ?? fam).toLowerCase() : '');
      if (used.has(label)) label += hd > 3 ? ', tall' : hd < 2.2 ? ', squat' : ', mid';
      used.add(label);
      return {...x, label, cap, hd};
    });
  }, [base, clusters, evs]);

  const colorOf = (r: Rec, i: number, cluster: number): [number, number, number] => {
    if (colorBy === 'cluster') return hex(PALETTE[cluster % PALETTE.length]);
    if (colorBy === 'make') { const e = i >= 0 ? evs[i] : (r.ev ?? (book ? evaluateRec(r, book, state) : undefined)); return hex(!e ? '#A8A59C' : !e.canMake ? '#D9824B' : !e.feasible ? '#EBD300' : '#2B2B2B'); }
    if (colorBy === 'form') return hex(r.p.form === 'tumbler' ? '#B891B6' : '#2B2B2B');
    if (colorBy === 'mouth') return hex(({narrow: '#B891B6', wide: '#EBD300', off: '#D9824B', rim: '#7FA39C', 'rim-off': '#A8A59C'} as Record<string, string>)[r.m.mouth_family] ?? '#A8A59C');
    const t = Math.min(1, Math.max(0, (Math.log(Number(r.m.capacity_ml) || 100) - Math.log(150)) / (Math.log(2500) - Math.log(150))));
    return [0.92 - 0.75 * t, 0.9 - 0.73 * t, 0.86 - 0.69 * t];
  };

  const points: MapPoints | null = useMemo(() => {
    if (!base || !proj || !clusters) return null;
    const n = base.recs.length, total = n + extra.length;
    const pos = new Float32Array(total * 3), col = new Float32Array(total * 4), size = new Float32Array(total), ring = new Float32Array(total);
    const keys: string[] = new Array(total);
    base.recs.forEach((r, i) => {
      const [x, y, z] = coords(proj, base.table.rows[i]);
      pos.set([x, y, z], i * 3);
      const c = colorOf(r, i, clusters.assign[i]);
      const dim = focus !== null && clusters.assign[i] !== focus;
      col.set([...c, dim ? 0.05 : colorBy === 'make' && evs[i]?.feasible ? 0.5 : 0.62], i * 4);
      size[i] = 4.2; keys[i] = r.key;
    });
    extra.forEach((r, j) => {
      const i = n + j, ec = extraCoords[j];
      if (!ec) return;
      pos.set(ec.xyz, i * 3);
      const fill = r.kind === 'market' ? hex('#FFFFFF') : r.kind === 'sketch' ? hex('#EBD300') : hex('#B891B6');
      col.set([...fill, 1], i * 4);
      size[i] = r.kind === 'sketch' ? 22 : r.kind === 'fit' ? 15 : 13; ring[i] = 1; keys[i] = r.key;
    });
    if (open) {
      const i = keys.indexOf(open.key);
      if (i >= 0) { size[i] = Math.max(size[i], 20); ring[i] = 1; col[i * 4 + 3] = 1; }
    }
    return {pos, col, size, ring, keys};
  }, [base, proj, clusters, extra, extraCoords, colorBy, focus, evs, open]); // eslint-disable-line react-hooks/exhaustive-deps

  const axes = useMemo<[string, string][]>(() => (base && proj ? [0, 1, 2].map(i => axisLabel(base.table, proj, i)) : []), [base, proj]);
  const byKey = useMemo(() => {
    const m = new Map<string, Rec>();
    base?.recs.forEach(r => m.set(r.key, r));
    extra.forEach(r => m.set(r.key, r));
    return m;
  }, [base, extra]);

  const top = useMemo<TopGroup[]>(() => (clusters ? clusterInfo.map(c => ({members: c.members, center: clusters.centers[c.c], label: c.label, color: PALETTE[c.c % PALETTE.length]})) : []), [clusterInfo, clusters]);
  const placed = useMemo<Placed[]>(() => extra.flatMap((rec, j) => (extraCoords[j] ? [{rec, z: extraCoords[j].z}] : [])), [extra, extraCoords]);

  const marketInCluster = (c: number) => extra.map((r, j) => ({r, c: extraCoords[j]?.cluster})).filter(x => x.r.kind === 'market' && x.c === c).map(x => x.r);

  const constraintPanel = showConstraints ? document.getElementById('bp-constraints') : null;

  // ---------- cost and the closest product on sale, for the design space ----------
  const shown = chosenRec ?? sketchRec;
  const shownEv = chosenRec?.ev ?? judged?.double.ev ?? null;
  const cost = shown && shownEv ? costOf(shown.m, shownEv) : null;
  const shelf = useMemo(() => {
    if (!shown?.sig || !market.length) return null;
    const best = F.marketMatches(shown.sig, market.map(r => r.market!), 1, String(shown.p.form))[0];
    const rec = best && market.find(r => r.market === best.p);
    return best && rec ? {rec, g: best.g} : null;
  }, [shown, market]);

  // ---------- render ----------
  return (
    <div className="bs">
      <main className="bs-flow-main">
        <div className="bs-flow-actions">
          <button type="button" onClick={onBack}>← {screen === 'space' ? 'Back to assessment' : 'Back to designing'}</button>
          {screen === 'assessment' && <button type="button" onClick={onSpace}>Design space →</button>}
        </div>
        {screen === 'assessment' && <section className="bs-left" aria-label="Manufacturability">
          <div className="bs-sketch-row">
            <SketchPad strokes={strokes} setStrokes={setStrokes} read={read} mode="assessment" flag={sketchFlag} ok={sketchOk} fit={chosenRec?.prof} onUndo={chosenRec ? onUnuse : undefined} />
            <div className="bs-sketch-side">
              <label className="bs-cap">
                <span>Capacity</span>
                <input type="number" min={100} max={2500} step={10} value={capacity} onChange={e => setCapacity(Math.max(100, Math.min(2500, Number(e.target.value) || 500)))} />
                <span>mL</span>
              </label>
              {shown && (
                <div className="bs-sketch-3d">
                  <Viewer prof={shown.prof} cfg={shown.p} section={section} cap={cap} thread={thread} />
                  <div className="bs-toggle">
                    <button type="button" className={section ? 'on' : ''} aria-pressed={section} onClick={() => setSection(!section)}>Section</button>
                    <button type="button" className={cap ? 'on' : ''} aria-pressed={cap} onClick={() => setCap(!cap)}>{shown.p.form === 'tumbler' ? 'Lid' : 'Cap'}</button>
                    {shown.p.form !== 'tumbler' && <button type="button" className={thread === 'inner' ? 'on' : ''} aria-pressed={thread === 'inner'} onClick={() => setThread(thread === 'inner' ? 'outer' : 'inner')}>Inner thread</button>}
                  </div>
                </div>
              )}
            </div>
          </div>

          <div className="bs-block">
            <div className="bs-block-head">
              <h2>Closest buildable</h2>
              <label className="bs-check"><input type="checkbox" checked={publicLids} onChange={e => setPublicLids(e.target.checked)} /> Public lids only</label>
              {busy && <span className="bs-busy">Fitting</span>}
            </div>
            <div className="bs-row">
              {fits.map((r, i) => (
                <button key={r.key} type="button" className="bs-tile" onClick={() => setOpen(r)}>
                  <Silhouette prof={r.prof} sketch={read?.r} w={110} h={140} />
                  <b>#{i + 1} · {fmt(r.m.capacity_ml, 'mL')}</b>
                  <span>{FAMILY[r.m.mouth_family]} · {((r.g ?? 0) * 100).toFixed(1)}% different</span>
                </button>
              ))}
              {!fits.length && !busy && <p className="bs-empty">{!base ? 'Loading designs' : read ? 'No buildable design within 10% of this capacity.' : 'Draw an outline to see designs.'}</p>}
            </div>
          </div>

          <div className="bs-flow-end">
            <button type="button" className="bs-workflow-button" onClick={onQA} disabled={!shownEv?.canMake} title={shownEv?.canMake ? undefined : 'Make it buildable first'}>QA review <span aria-hidden="true">↗</span></button>
            <button type="button" className="bs-workflow-button bs-review" onClick={onSave} disabled={!read || saved}>{saved ? 'Saved for review' : 'Save for review'}</button>
          </div>
        </section>}
        {screen === 'space' && <section className="bs-right" aria-label="Design space">
          <div className="bs-map-tools">
            <div className="bs-view">
              <div className="bs-toggle">
                {(['gallery', 'map'] as const).map(v => <button key={v} type="button" className={view === v ? 'on' : ''} onClick={() => setView(v)}>{v === 'gallery' ? 'Gallery' : 'Map'}</button>)}
              </div>
              {view === 'map' && <label>Colour <select value={colorBy} onChange={e => { setColorBy(e.target.value as ColorBy); setFocus(null); }}>{COLOR_BY.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>}
            </div>
            <div className="bs-weights">
              {S.GROUPS.map(g => (
                <label key={g.id}>
                  <span>{g.label}</span>
                  <input type="range" min={0} max={3} step={0.25} value={weights[g.id]} onChange={e => { setWeights({...weights, [g.id]: Number(e.target.value)}); setFocus(null); }} />
                </label>
              ))}
            </div>
          </div>
          {cost && (
            <section className="bs-cost" aria-label="Cost and off the shelf">
              <div><span>Cost, a unit</span><b>{money(cost.lo)}–{money(cost.hi).slice(1)}</b></div>
              <div><span>New tooling</span><b className="bs-cost-small">{cost.tooling}</b></div>
              {shelf ? (
                <button type="button" onClick={() => setOpen(shelf.rec)}>
                  <span>Off the shelf <span aria-hidden="true">↗</span></span>
                  <b className="bs-cost-small">{shelf.rec.market?.brand} {shelf.rec.market?.name} is {(shelf.g * 100).toFixed(1)}% different{shelf.g < 0.05 ? ' and skips the body die' : ''}</b>
                </button>
              ) : <div><span>Off the shelf</span><b className="bs-cost-small">Nothing on sale is close</b></div>}
              <p>Rough placeholders, not a quote.</p>
            </section>
          )}
          {view === 'gallery' && (base && proj && top.length
            ? <Gallery recs={base.recs} table={base.table} w={proj.w} top={top} evs={evs} placed={placed} onOpen={setOpen} />
            : <p className="bs-empty">Grouping the designs</p>)}
          {view === 'map' && <>
          <div className="bs-map-wrap">
            <SpaceMap
              points={points} axes={axes}
              onHover={(k, x, y) => { const r = k ? byKey.get(k) : null; setTip(r ? {text: r.label + ' · ' + r.sub, x, y} : null); }}
              onPick={k => { const r = byKey.get(k); if (r) setOpen(r); }}
            />
            {!points && <p className="bs-loading">Mapping the space</p>}
            <div className="bs-key">
              <span><i className="m-sketch" />Your sketch</span><span><i className="m-fit" />Closest buildable</span><span><i className="m-market" />On the market</span>
              {LEGEND[colorBy]?.map(([c, l]) => <span key={l}><i className="m-dot" style={{background: c}} />{l}</span>)}
            </div>
          </div>
          <ul className="bs-clusters">
            {clusterInfo.map(c => (
              <li key={c.c}>
                <button type="button" className={focus === c.c ? 'on' : ''} onClick={() => { setFocus(focus === c.c ? null : c.c); setColorBy('cluster'); }}>
                  <i style={{background: PALETTE[c.c % PALETTE.length]}} />
                  <b>{c.label}</b>
                  <span>{c.n.toLocaleString()} · {Math.round((100 * c.make) / Math.max(c.n, 1))}% can be made · {fmt(c.cap, 'mL')}</span>
                </button>
              </li>
            ))}
          </ul>
          {focus !== null && clusterInfo[focus] && base && (
            <div className="bs-block">
              <div className="bs-block-head"><h2>{clusterInfo[focus].label}</h2></div>
              <div className="bs-row">
                {clusterInfo[focus].members.filter(i => evs[i]?.canMake).slice(0, 4).map(i => (
                  <button key={i} type="button" className="bs-tile" onClick={() => setOpen(base.recs[i])}>
                    <Silhouette prof={base.recs[i].prof} w={90} h={120} />
                    <b>{fmt(base.recs[i].m.capacity_ml, 'mL')}</b><span>{base.recs[i].key}</span>
                  </button>
                ))}
                {marketInCluster(focus).map(r => (
                  <button key={r.key} type="button" className="bs-tile bs-product" onClick={() => setOpen(r)}>
                    {r.market?.image ? <img src={r.market.image} alt="" loading="lazy" referrerPolicy="no-referrer" /> : <Silhouette prof={r.prof} w={90} h={120} />}
                    <b>{r.market?.brand}</b><span>{r.market?.name}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
          </>}
        </section>}
      </main>
      {tip && <div className="bs-tip" style={{left: tip.x + 14, top: tip.y + 14}}>{tip.text}</div>}
      {open && book && <DesignSheet rec={open} book={book} state={state} market={market} sketch={read?.r} onClose={() => setOpen(null)} onOpen={setOpen}
        onUse={r => { onUse(r.p, r.label); setOpen(null); }} onQA={r => { onUse(r.p, r.label); setOpen(null); onQA(); }} />}
      {constraintPanel && book && createPortal(<Constraints book={book} state={state} setState={setState} />, constraintPanel)}
    </div>
  );
}

function DesignSheet({rec, book, state, market, sketch, onClose, onOpen, onUse, onQA}: {rec: Rec; book: Rulebook; state: RuleState; market: Rec[]; sketch?: number[]; onClose: () => void; onOpen: (r: Rec) => void; onUse: (r: Rec) => void; onQA: (r: Rec) => void}) {
  const [section, setSection] = useState(false);
  const [cap, setCap] = useState(true);
  const [thread, setThread] = useState<Thread>('outer');
  const ev: Evaluation = useMemo(() => evaluateRec(rec, book, state), [rec, book, state]);
  const isFit = rec.kind === 'fit';
  const similar = useMemo(() => {
    if (rec.kind === 'fit') return [];
    const sig = rec.sig ?? F.signature(rec.prof);
    return F.marketMatches(sig, market.map(r => r.market!), 4, String(rec.p.form)).filter(x => x.p !== rec.market);
  }, [market, rec]);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', k);
    box.current?.focus();
    return () => document.removeEventListener('keydown', k);
  }, [onClose]);
  const p = rec.p, m = rec.m;
  const dimensions = (
    <dl className="pd-facts">
      <dt>Capacity</dt><dd>{fmt(m.capacity_ml, 'mL')}</dd>
      <dt>Height</dt><dd>{fmt(m.height_mm, 'mm')} (body; cap not included)</dd>
      <dt>Diameter</dt><dd>{fmt(m.max_d_mm, 'mm')}</dd>
      <dt>Mouth</dt><dd>{fmt(m.mouth_id_mm, 'mm')} · {FAMILY[m.mouth_family] ?? m.mouth_family}</dd>
      <dt>Walls</dt><dd>{p.wall === 'double' ? `${fmt(Number(p.t_outer_mm), 'mm')} outer, ${fmt(Number(p.t_inner_mm), 'mm')} inner, ${fmt(Number(p.gap_mm), 'mm')} gap` : fmt(Number(p.t_mm), 'mm')}</dd>
      <dt>Steel + lid</dt><dd>{fmt(m.mass_g, 'g')}</dd>
      <dt>Spin passes</dt><dd>{fmt(m.spin_passes)}</dd>
      <dt>Bulge</dt><dd>{Math.round(Number(m.bulge_expansion) * 100)}%</dd>
      {m.heat_6h_c !== null && <><dt>After 6 h</dt><dd>{fmt(m.heat_6h_c, '°C')}, rough estimate</dd></>}
    </dl>
  );
  return (
    <div className={'pd bs-sheet' + (isFit ? ' bs-fit-sheet' : '')} role="dialog" aria-modal="true" aria-label={rec.label} onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="pd-card" ref={box} tabIndex={-1}>
        <button type="button" className="pd-close" aria-label="Close" onClick={onClose}>×</button>
        <div>
          <div className="pd-view">
            <Viewer prof={rec.prof} cfg={p} section={section} cap={cap} thread={thread} />
            {isFit && sketch && (
              <figure className="bs-fit-comparison">
                <Silhouette prof={rec.prof} sketch={sketch} w={100} h={120} />
                <figcaption>Dashed: your sketch</figcaption>
              </figure>
            )}
            <div className="pd-toggle">
              <button type="button" className={!section ? 'on' : ''} onClick={() => setSection(false)}>3D</button>
              <button type="button" className={section ? 'on' : ''} onClick={() => setSection(true)}>Section</button>
              <button type="button" className={'bs-cap-btn' + (cap ? ' on' : '')} aria-pressed={cap} onClick={() => setCap(!cap)}>{p.form === 'tumbler' ? 'Lid' : 'Cap'}</button>
              {p.form !== 'tumbler' && <button type="button" className={thread === 'inner' ? 'on' : ''} aria-pressed={thread === 'inner'} onClick={() => setThread(thread === 'inner' ? 'outer' : 'inner')}>Inner thread</button>}
            </div>
          </div>
          {rec.kind === 'market' && rec.market && (
            <div className={'bs-sheet-product' + (rec.market.image ? '' : ' no-img')}>
              {rec.market.image && <img src={rec.market.image} alt={rec.label} referrerPolicy="no-referrer" />}
              <p>{rec.market.source === 'photo' ? 'Outline read from the product photo, so its sizes are approximate.' : 'Sizes as listed; the outline is drawn from them.'} <a href={rec.market.url} target="_blank" rel="noreferrer">Product page</a></p>
            </div>
          )}
          {!isFit && sketch && rec.kind !== 'sketch' && <div className="bs-sheet-overlay"><Silhouette prof={rec.prof} sketch={!isFit && sketch} w={150} h={190} /><span>Dashed: your sketch</span></div>}
        </div>
        {isFit ? <div className="bs-fit-details">
          <details>
            <summary>Dimensions <span aria-hidden="true">↓</span></summary>
            {dimensions}
          </details>
          <section className={'bs-tier ' + (ev.fails.tooling.length ? 'warn' : 'ok')}>
            <h2><span className="bs-dot" />Reuse Tooling</h2>
            <ul>
              {ev.rules.filter(result => result.rule.tier === 'tooling').map(({rule, value, ok}) => (
                <li key={rule.id} className={ok ? 'ok' : 'bad'}>{ok ? rule.name : plain(rule, value)}</li>
              ))}
              {!ev.rules.some(result => result.rule.tier === 'tooling') && <li>No tooling rules apply.</li>}
            </ul>
          </section>
          <section className={'bs-tier ' + (ev.fails.precedent.length ? 'warn' : 'ok')}>
            <h2><span className="bs-dot" />New to Market</h2>
            <ul>
              {ev.rules.filter(result => result.rule.tier === 'precedent' && !result.ok).map(({rule, value}) => (
                <li key={rule.id}>{plain(rule, value)}</li>
              ))}
              {!ev.fails.precedent.length && <li>Within the range of surveyed designs.</li>}
            </ul>
          </section>
          <div className="bs-fit-actions">
            <button type="button" onClick={() => onUse(rec)}>Use this design <span aria-hidden="true">↙</span></button>
            <button type="button" onClick={() => download(slug(rec.label) + '.stl', stlOf(rec.prof, slug(rec.label)), 'model/stl')}>3D Print Files <span aria-hidden="true">↓</span></button>
            <button type="button" onClick={() => onQA(rec)}>QA Review <span aria-hidden="true">↗</span></button>
          </div>
        </div> : <div>
          <h2 className="pd-title">{rec.label}</h2>
          <p className="pd-label">{rec.sub}{rec.parent ? ' · fitted from ' + rec.parent : ''}</p>
          {rec.market ? <MarketFacts mk={rec.market} /> : <>
          {dimensions}
          <Verdict ev={ev} />
          </>}
          {similar.length > 0 && (
            <>
              <h3 className="pd-title">Similar on the market</h3>
              <div className="bs-row">
                {similar.slice(0, 3).map(({p: mp}) => {
                  const r = market.find(x => x.market === mp)!;
                  return (
                    <button key={r.key} type="button" className="bs-tile bs-product" onClick={() => onOpen(r)}>
                      {mp.image ? <img src={mp.image} alt="" loading="lazy" referrerPolicy="no-referrer" /> : <Silhouette prof={r.prof} w={90} h={120} />}
                      <b>{mp.brand}</b><span>{mp.name}</span>
                    </button>
                  );
                })}
              </div>
            </>
          )}
        </div>}
      </div>
    </div>
  );
}

/**
 * A product on sale: its listed facts, not a verdict. It is already made, and the rules judge new
 * designs; checking a remodelled copy of it only reports where the model differs from the real bottle.
 */
function MarketFacts({mk}: {mk: F.MarketRecord}) {
  const m = mk.m, listed = mk.source === 'dimensions';
  const about = (v: number | null) => (v === null ? '—' : 'about ' + Math.round(v) + ' mm');
  return (
    <>
      <dl className="pd-facts">
        <dt>Capacity</dt><dd>{fmt(mk.capacity_ml, 'mL')}</dd>
        <dt>Height</dt><dd>{listed && mk.height_mm ? fmt(mk.height_mm, 'mm') + ' with cap' : about(m.height_mm) + ' without cap'}</dd>
        <dt>Diameter</dt><dd>{listed && mk.diameter_mm ? fmt(mk.diameter_mm, 'mm') : about(m.max_d_mm)}</dd>
        {listed && mk.mouth_mm ? <><dt>Mouth</dt><dd>{fmt(mk.mouth_mm, 'mm')} · {FAMILY[m.mouth_family] ?? m.mouth_family}</dd></> : null}
        <dt>Walls</dt><dd>{mk.wall === 'double' ? 'Double wall, vacuum' : 'Single wall'}</dd>
        {mk.mass_g ? <><dt>Weight</dt><dd>{fmt(mk.mass_g, 'g')}</dd></> : null}
      </dl>
      <div className="bs-verdict">
        <div className="bs-tier ok">
          <div className="bs-tier-head"><span className="bs-dot" />On the market</div>
          <ul><li className="ok"><span>Sold today, so it can be made. The rules judge new designs.</span></li></ul>
        </div>
      </div>
    </>
  );
}

function limitOf(r: Rule, state: RuleState): number | [number, number] {
  const st = state[r.id];
  if (st && typeof st === 'object' && st.limit !== undefined) return st.limit;
  return r.by_form ? r.by_form.bottle : r.limit;
}
function isOn(r: Rule, state: RuleState): boolean {
  const st = state[r.id];
  if (st && typeof st === 'object' && st.on !== undefined) return st.on;
  if (r.market) return state.__market === r.market;
  return r.default_on !== false;
}

const ruleCopy: Record<string, {name: string; note: string}> = {
  M1: {name: 'Body expansion', note: 'How much wider the body can get during forming.'},
  M2: {name: 'Minimum wall thickness', note: 'A thicker wall helps prevent dents, buckling, and weld damage.'},
  M3: {name: 'Necking passes', note: 'Narrower necks take more passes and may need heat treatment.'},
  M4: {name: 'Draw stages', note: 'Deeper shapes usually take more forming stages.'},
  M5: {name: 'Vacuum gap', note: 'The space between the inner and outer walls.'},
  M6: {name: 'Outer wall thickness', note: 'Set how much thicker the outer wall must be than the inner wall.'},
};

function Constraints({book, state, setState}: {book: Rulebook; state: RuleState; setState: (s: RuleState) => void}) {
  const set = (id: string, patch: {on?: boolean; limit?: number | [number, number]}) => {
    const cur = state[id];
    setState({...state, [id]: {...(typeof cur === 'object' ? cur : {}), ...patch}});
  };
  const step = (r: Rule) => (r.scale >= 10 ? 1 : r.scale >= 1 ? 0.1 : 0.01);
  return (
    <aside className="bs-drawer bs-inline-constraints" aria-label="Constraints">
        <p className="bs-fine">Common rules for stainless steel bottles &amp; tumblers. Forming rules are estimates for double-wall construction.</p>
        {(['make', 'tooling'] as const).map(tier => (
          <section key={tier}>
            <h3>{book.tiers[tier]}</h3>
            {book.rules.filter(r => r.tier === tier && r.id !== 'M7' && (!r.market || r.market === 'US')).map(r => {
              const lim = limitOf(r, state), on = isOn(r, state);
              return (
                <div key={r.id} className={'bs-rule' + (on ? '' : ' off')}>
                  <label className="bs-rule-name"><input type="checkbox" checked={on} onChange={e => set(r.id, {on: e.target.checked})} /> {ruleCopy[r.id]?.name ?? r.name}</label>
                  <div className="bs-rule-limit">
                    {r.op === 'between' && Array.isArray(lim) ? (
                      <>
                        <input type="number" step={step(r)} value={lim[0]} onChange={e => set(r.id, {limit: [Number(e.target.value), lim[1]]})} />
                        <span>to</span>
                        <input type="number" step={step(r)} value={lim[1]} onChange={e => set(r.id, {limit: [lim[0], Number(e.target.value)]})} />
                      </>
                    ) : (
                      <><span>{r.op === '<=' ? 'at most' : 'at least'}</span><input type="number" step={step(r)} value={lim as number} onChange={e => set(r.id, {limit: Number(e.target.value)})} /></>
                    )}
                    <span>{r.unit}</span>
                  </div>
                  <p>{ruleCopy[r.id]?.note ?? r.note}{r.source.startsWith('http') && <> <a href={r.source} target="_blank" rel="noreferrer">Source</a></>}</p>
                </div>
              );
            })}
          </section>
        ))}
        <button type="button" className="bs-reset" onClick={() => setState({__market: 'US'})}>Reset to rulebook {book.version}</button>
    </aside>
  );
}

export type {Params};
