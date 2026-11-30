import {useEffect, useMemo, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import * as S from './vendor/model.mjs';
import * as F from './vendor/fit.mjs';
import type {Point, PoolDesign} from './vendor/fit.mjs';
import type {Evaluation, Params, Rule, RuleState, Rulebook} from './vendor/model.mjs';
import {type Dataset, type Rec, loadDataset, paramsOf, measuresOf, describe, marketRecs, evaluateRec, fmt, plain, shortName, FAMILY} from './data';
import {featureTable, standardize, project, coords, kmeans, nearestCenter, columnWeights, axisLabels, type FeatureTable} from './space';
import {SketchPad} from './SketchPad';
import {Viewer, type Thread} from './Viewer';
import {SpaceMap, type MapPoints} from './SpaceMap';
import {Gallery, type TopGroup, type Placed} from './Gallery';
import {Silhouette} from './parts';
import {marketCostOf, money, stlOf, download, slug, vacuumTopOf} from './flow';

const PALETTE = ['#B891B6', '#EBD300', '#2B2B2B', '#7FA39C', '#D9824B', '#6E7FB8', '#A8A59C'];
const PRIMARY_FAMILIES = ['bottles, wide mouth', 'bottles, narrow mouth', 'tumblers', 'tumblers, squat'];
const FAMILY_LEGEND: Record<string, string> = {
  'bottles, wide mouth': 'Wide Mouth Bottles',
  'bottles, narrow mouth': 'Narrow Mouth Bottles',
  'bottles, wide mouth, tall': 'Wide Mouth Tall Bottles',
  'bottles, narrow mouth, mid': 'Narrow Mouth Mid Bottles',
  'bottles, narrow mouth, tall': 'Narrow Mouth Tall Bottles',
  'tumblers, squat': 'Short Tumblers',
};
const K_CLUSTERS = 7;
const ML_PER_US_FL_OZ = 29.5735295625;
const toFluidOunces = (ml: number) => Number((ml / ML_PER_US_FL_OZ).toFixed(1));
const fitCapacity = (ml: number | null | undefined) => ml == null ? '—' : `${Math.round(ml / ML_PER_US_FL_OZ)} oz`;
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


export function BottleStudio({strokes, setStrokes, screen, saved, onReview, onSendForReview, onUndo, canUndo, showConstraints, capacity, setCapacity, chosen, chosenLabel, onUse, onQA, qaDone, neckMm = 0}: {
  strokes: Point[][];
  setStrokes: (strokes: Point[][]) => void;
  screen: 'assessment' | 'space';
  saved: boolean;
  onReview: () => void;
  onSendForReview: () => void;
  /** Steps back through this page's edits (strokes, capacity, using a design), keeping QA. */
  onUndo: () => void;
  canUndo: boolean;
  showConstraints: boolean;
  capacity: number;
  setCapacity: (ml: number) => void;
  /** A closest-buildable design used in place of the sketch. */
  chosen?: Params;
  chosenLabel?: string;
  onUse: (p: Params, label: string) => void;
  onQA: () => void;
  /** Every QA test has passed for this design. */
  qaDone?: boolean;
  /** A change saved in QA: the vacuum carried this far into the neck, in mm. */
  neckMm?: number;
}) {
  const [D, setD] = useState<Dataset | null>(null);
  const [capacityEdit, setCapacityEdit] = useState<string | null>(null);
  const capacityOz = toFluidOunces(capacity);
  const commitCapacity = () => {
    const ounces = Number(capacityEdit);
    if (capacityEdit?.trim() && Number.isFinite(ounces)) {
      const ml = Math.max(100, Math.min(2500, Math.round(ounces * ML_PER_US_FL_OZ)));
      if (ml !== capacity) setCapacity(ml);
    }
    setCapacityEdit(null);
  };

  const [base, setBase] = useState<Base | null>(null);
  const [state, setState] = useState<RuleState>({__market: 'US'});
  const [publicLids, setPublicLids] = useState(true);
  const [weights, setWeights] = useState<Record<string, number>>(() => Object.fromEntries(S.GROUPS.map(g => [g.id, 1])));
  const [view, setView] = useState<'gallery' | 'map'>('map');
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
    const rec: Rec = {key: 'chosen', kind: 'fit', label: chosenLabel?.replace(/\b(\d+(?:\.\d+)?) (mL|oz)$/, (_, value: string, unit: string) => unit === 'mL' ? fitCapacity(Number(value)) : `${Math.round(Number(value))} oz`) ?? 'Chosen design', sub: describe(chosen), p: chosen, prof, m, sig: F.signature(prof)};
    return {...rec, ev: evaluateRec(rec, book, state)};
  }, [chosen, chosenLabel, book, state]);
  const blockingRule = chosenRec ? undefined : judged?.double.ev.rules.find(result => result.rule.tier === 'make' && !result.ok);
  const sketchFlag = blockingRule ? plain(blockingRule.rule, blockingRule.value) : undefined;
  const sketchOk = chosenRec ? 'Using ' + chosenRec.label + '. Dashed: your sketch' : judged?.double.ev.canMake ? 'Every forming rule passes at this size.' : undefined;
  const [fits, setFits] = useState<Rec[]>([]);
  const fitRow = useRef<HTMLDivElement>(null);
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
      // up to 20 fits for the scrolling row: more seeds per mouth family (perGroup is a fit.mjs option its types leave out)
      const opts = {pool, book, state, cap: capacity, capTol: 0.1, perGroup: 8, k: 20};
      const res = F.findDesigns(read.r, opts);
      setFits(res.picks.map((pk, k) => {
        const prof = S.buildProfile(pk.p);
        return {key: 'fit-' + k, kind: 'fit', label: '#' + (k + 1) + ' · ' + fitCapacity(pk.m.capacity_ml), sub: describe(pk.p) + ' · ' + (FAMILY[pk.family] ?? pk.family), p: pk.p, prof, m: pk.m, sig: pk.sig, g: pk.g, parent: pk.parent};
      }));
      setBusy(false);
    }, 250);
    return () => clearTimeout(t);
  }, [read, base, book, state, capacity, publicLids, evs]);

  const sketchRec: Rec | null = useMemo(() => {
    if (!judged || !read) return null;
    const j = judged.double;
    return {key: 'sketch', kind: 'sketch', label: 'Your sketch', sub: fmt(capacity, 'mL'), p: j.cfg, prof: j.prof, m: j.m, sig: read.r};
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
      const fill = r.kind === 'market' ? hex('#FFFFFF') : r.kind === 'sketch' ? hex('#f24418') : hex('#B891B6');
      col.set([...fill, 1], i * 4);
      size[i] = r.kind === 'sketch' ? 22 : r.kind === 'fit' ? 15 : 13; ring[i] = 1; keys[i] = r.key;
    });
    if (open) {
      const i = keys.indexOf(open.key);
      if (i >= 0) { size[i] = Math.max(size[i], 20); ring[i] = 1; col[i * 4 + 3] = 1; }
    }
    return {pos, col, size, ring, keys};
  }, [base, proj, clusters, extra, extraCoords, colorBy, focus, evs, open]); // eslint-disable-line react-hooks/exhaustive-deps

  const axes = useMemo<[string, string][]>(() => (base && proj ? axisLabels(base.table, proj) : []), [base, proj]);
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
  // the sidebar's market slot appears with the design space, so it is looked up after that render
  const [marketPanel, setMarketPanel] = useState<HTMLElement | null>(null);
  useEffect(() => { setMarketPanel(screen === 'space' ? document.getElementById('bp-market') : null); }, [screen]);

  // ---------- cost and the closest product on sale, for the design space ----------
  const shown = chosenRec ?? sketchRec;
  const shownEv = chosenRec?.ev ?? judged?.double.ev ?? null;
  const shelf = useMemo(() => {
    if (!shown?.sig || !market.length) return null;
    const best = F.marketMatches(shown.sig, market.map(r => r.market!), 1, String(shown.p.form))[0];
    const rec = best && market.find(r => r.market === best.p);
    return best && rec ? {rec, g: best.g} : null;
  }, [shown, market]);
  const similar = useMemo(() => {
    if (!shown?.sig || !market.length) return [];
    return F.marketMatches(shown.sig, market.map(r => r.market!), 6, String(shown.p.form))
      .map(({p, g}) => ({rec: market.find(r => r.market === p)!, g})).filter(x => x.rec);
  }, [shown, market]);
  const productName = (r: Rec) => `${r.market?.brand ?? ''} ${shortName(r.market?.name ?? '', Number(r.market?.capacity_ml ?? 0))}`.trim();
  // the unit cost comes from the bottles on the market closest to this one, scaled to it
  const cost = shown && shownEv ? marketCostOf(shown.m, shownEv, similar.map(({rec}) => ({id: rec.market?.url || rec.label, name: productName(rec), m: rec.m}))) : null;

  const legendRows = [
    PRIMARY_FAMILIES.flatMap(label => clusterInfo.filter(cluster => cluster.label === label)),
    clusterInfo.filter(cluster => !PRIMARY_FAMILIES.includes(cluster.label)),
  ];

  // ---------- render ----------
  return (
    <div className="bs">
      <main className="bs-flow-main">
        {screen === 'assessment' && (
          <div className="bs-flow-actions">
            <span className="bs-flow-next">
              <button type="button" className={qaDone ? 'bs-done' : undefined} onClick={onQA} disabled={!shownEv?.canMake} title={qaDone ? 'Every test passed' : shownEv?.canMake ? undefined : 'Make it buildable first'}>{qaDone ? 'QA passed ↗' : 'QA review ↗'}</button>
              {saved && <button type="button" className="bs-done" onClick={onReview}>Team review ↗</button>}
            </span>
          </div>
        )}
        {screen === 'assessment' && <section className="bs-left" aria-label="Manufacturability">
          <div className="bs-sketch-row">
            <SketchPad strokes={strokes} setStrokes={setStrokes} read={read} mode="assessment" flag={sketchFlag} ok={sketchOk} fit={chosenRec?.prof} onUndo={onUndo} canUndo={canUndo} />
            <div className="bs-sketch-side">
              <div className="bs-sketch-3d">
                <label className="bs-cap">
                  <span>Capacity</span>
                  <input type="number" min={3.4} max={84.5} step={0.1} value={capacityEdit ?? capacityOz}
                    aria-label="Capacity in US fluid ounces" onChange={event => setCapacityEdit(event.target.value)}
                    onBlur={commitCapacity} onKeyDown={event => {
                      if (event.key === 'Enter') event.currentTarget.blur();
                      if (event.key === 'Escape') setCapacityEdit(null);
                    }} />
                  <span>oz</span>
                </label>
                {shown && <>
                  {/* bottles' vacuum stops below the neck; a change saved in QA carries it further in */}
                  <Viewer prof={shown.prof} cfg={shown.p} section={section} cap={cap} thread={thread}
                    vacuumTop={shown.p.wall === 'double' && shown.p.form !== 'tumbler' ? vacuumTopOf(neckMm) : undefined} />
                  {neckMm > 0 && (
                    <button type="button" className="bs-pad-flag bs-pad-ok bs-change-chip" aria-pressed={section} onClick={() => setSection(true)} title="Show it in section">
                      <strong>Changed in QA</strong><span>Vacuum carried {neckMm} mm into the neck</span>
                    </button>
                  )}
                  <div className="bs-toggle">
                    <button type="button" className={section ? 'on' : ''} aria-pressed={section} onClick={() => setSection(!section)}>Section</button>
                    <button type="button" className={cap ? 'on' : ''} aria-pressed={cap} onClick={() => setCap(!cap)}>{shown.p.form === 'tumbler' ? 'Lid' : 'Cap'}</button>
                    {shown.p.form !== 'tumbler' && <button type="button" className={thread === 'inner' ? 'on' : ''} aria-pressed={thread === 'inner'} onClick={() => setThread(thread === 'inner' ? 'outer' : 'inner')}>Inner thread</button>}
                  </div>
                </>}
              </div>
            </div>
          </div>

          <div className="bs-block">
            <div className="bs-block-head">
              <h2>Closest buildable</h2>
              <label className="bs-check"><input type="checkbox" checked={publicLids} onChange={e => setPublicLids(e.target.checked)} /> Public lids only</label>
              {busy && <span className="bs-busy">Fitting</span>}
              {fits.length > 0 && (
                <span className="bs-scroll-nav">
                  <span>{fits.length} designs</span>
                  <button type="button" aria-label="Scroll left" onClick={() => fitRow.current?.scrollBy({left: -fitRow.current.clientWidth * 0.8, behavior: 'smooth'})}>←</button>
                  <button type="button" aria-label="Scroll right" onClick={() => fitRow.current?.scrollBy({left: fitRow.current.clientWidth * 0.8, behavior: 'smooth'})}>→</button>
                </span>
              )}
            </div>
            <div className="bs-row bs-scroll-row" ref={fitRow} tabIndex={0} aria-label="Closest buildable designs, scroll sideways for more">
              {fits.map((r, i) => (
                <button key={r.key} type="button" className="bs-tile" onClick={() => setOpen(r)}>
                  <Silhouette prof={r.prof} sketch={read?.r} w={110} h={140} />
                  <b>#{i + 1}</b>
                  <span>{fitCapacity(r.m.capacity_ml)} · {((r.g ?? 0) * 100).toFixed(1)}% different</span>
                </button>
              ))}
              {!fits.length && !busy && <p className="bs-empty">{!base ? 'Loading designs' : read ? 'No buildable design within 10% of this capacity.' : 'Draw an outline to see designs.'}</p>}
            </div>
          </div>

        </section>}
        {screen === 'space' && <section className="bs-right bs-space" aria-label="Design space">
          <div className="bs-space-tools">
            <div className="bs-toggle">
              {(['map', 'gallery'] as const).map(v => <button key={v} type="button" className={view === v ? 'on' : ''} aria-pressed={view === v} onClick={() => setView(v)}>{v === 'gallery' ? 'Gallery' : 'Map'}</button>)}
            </div>
            {view === 'map' && (
              <button type="button" className="bs-switch" role="switch" aria-checked={colorBy === 'make'} onClick={() => setColorBy(colorBy === 'make' ? 'cluster' : 'make')}>
                <i aria-hidden="true" />Colour by manufacturable
              </button>
            )}
            {view === 'map' && <span className="bs-space-hint">Each dot is one of {base?.recs.length.toLocaleString()} designs · drag to turn, scroll to zoom</span>}
          </div>
          {view === 'map' && (
            <div className="bs-map-wrap">
              <SpaceMap
                points={points} axes={axes}
                onHover={(k, x, y) => { const r = k ? byKey.get(k) : null; setTip(r ? {text: r.label + ' · ' + r.sub, x, y} : null); }}
                onPick={k => { const r = byKey.get(k); if (r) setOpen(r); }}
              />
              {!points && <p className="bs-loading">Mapping the space</p>}
              <div className="bs-key">
                <span><i className="m-sketch" />Your sketch</span><span><i className="m-fit" />Closest buildable</span><span><i className="m-market" />On the market</span>
              </div>
              <div className="bs-key bs-key-dots">
                {colorBy === 'make'
                  ? LEGEND.make?.map(([c, l]) => <span key={l}><i className="m-dot" style={{background: c}} />{l}</span>)
                  : legendRows.map((row, index) => row.length > 0 && (
                    <div className="bs-key-family-row" key={index}>
                      {row.map(c => <span key={c.c}><i className="m-dot" style={{background: PALETTE[c.c % PALETTE.length]}} />{FAMILY_LEGEND[c.label] ?? c.label}</span>)}
                    </div>
                  ))}
              </div>
            </div>
          )}
          {view === 'gallery' && (base && proj && top.length
            ? <Gallery recs={base.recs} table={base.table} w={proj.w} top={top} evs={evs} placed={placed} onOpen={setOpen} />
            : <p className="bs-empty">Grouping the designs</p>)}
          {cost && (
            <div className="bs-fit-details bs-space-cost">
              <details>
                <summary>Estimated cost per unit<b>{money(cost.lo)}–{money(cost.hi).slice(1)}</b><span aria-hidden="true">↓</span></summary>
                <p className="bs-cost-why">From the {cost.comps.length} closest bottles on the market, scaled to this design’s steel and forming.</p>
                <dl className="bs-cost-comps">
                  {similar.map(({rec}, i) => (
                    <div key={rec.key}>
                      <dt><button type="button" className="bs-link" onClick={() => setOpen(rec)}>{productName(rec)}</button></dt>
                      <dd>≈ {money(cost.comps[i].unit)} to make</dd>
                    </div>
                  ))}
                </dl>
                <ul>
                  <li>Tooling · {cost.tooling}</li>
                  {shelf && shelf.g < 0.05 && <li>{productName(shelf.rec)} is {(shelf.g * 100).toFixed(1)}% different; buying it skips the body die</li>}
                  <li>Rough estimates, not a quote</li>
                </ul>
              </details>
            </div>
          )}
          <div className="bs-fit-actions bs-space-review">
            <button type="button" onClick={onSendForReview} disabled={!read}>Send for Review <span aria-hidden="true">↗</span></button>
          </div>
        </section>}
      </main>
      {tip && <div className="bs-tip" style={{left: tip.x + 14, top: tip.y + 14}}>{tip.text}</div>}
      {open && book && <DesignSheet rec={open} book={book} state={state} market={market} sketch={read?.r} onClose={() => setOpen(null)} onOpen={setOpen}
        onUse={r => { onUse(r.p, r.label); setOpen(null); }} />}
      {constraintPanel && book && createPortal(<Constraints book={book} state={state} setState={setState} />, constraintPanel)}
      {marketPanel && createPortal(
        <div className="bs-market-list">
          {similar.map(({rec}) => (
            <button key={rec.key} type="button" className="bs-market-card" onClick={() => setOpen(rec)}>
              <small className="bs-market-tag">On Market</small>
              {rec.market?.image ? <img src={rec.market.image} alt="" loading="lazy" referrerPolicy="no-referrer" /> : <Silhouette prof={rec.prof} w={90} h={120} />}
              <b>{rec.market?.brand}</b>
              <span>{shortName(rec.market?.name ?? '', Number(rec.market?.capacity_ml ?? 0))}</span>
            </button>
          ))}
          {!similar.length && <p className="bs-empty">Nothing on sale is close yet</p>}
        </div>, marketPanel)}
    </div>
  );
}

function MarketProductPreview({rec}: {rec: Rec}) {
  const [imageFailed, setImageFailed] = useState(false);
  const image = rec.market?.image;
  return (
    <div className="pd-view bs-market-preview">
      {image && !imageFailed ? (
        <img src={image} alt={rec.label} referrerPolicy="no-referrer" onError={() => setImageFailed(true)} />
      ) : (
        <div className="bs-market-preview-outline" role="img" aria-label={'Outline of ' + rec.label}>
          <Silhouette prof={rec.prof} w={200} h={350} />
        </div>
      )}
    </div>
  );
}

function DesignSheet({rec, book, state, market, sketch, onClose, onOpen, onUse}: {rec: Rec; book: Rulebook; state: RuleState; market: Rec[]; sketch?: number[]; onClose: () => void; onOpen: (r: Rec) => void; onUse: (r: Rec) => void}) {
  const [section, setSection] = useState(false);
  const [cap, setCap] = useState(true);
  const [thread, setThread] = useState<Thread>('outer');
  const ev: Evaluation = useMemo(() => evaluateRec(rec, book, state), [rec, book, state]);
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
  // each tier as a boxed heading and its points, the same on every sheet
  const tierBox = (tier: 'make' | 'tooling' | 'precedent', head: [string, string]) => {
    const rows = ev.rules.filter(r => r.rule.tier === tier);
    const bad = rows.filter(r => !r.ok);
    if (tier === 'make' && !bad.length) return null;
    return (
      <section key={tier} className={'bs-tier ' + (bad.length ? (tier === 'make' ? 'bad' : 'warn') : 'ok')}>
        <h2><span className="bs-dot" />{head[bad.length ? 1 : 0]}</h2>
        <ul>
          {tier === 'tooling' ? rows.map(({rule, value, ok}) => <li key={rule.id} className={ok ? 'ok' : 'bad'}>{ok ? rule.name : plain(rule, value)}</li>) : bad.map(({rule, value}) => <li key={rule.id}>{plain(rule, value)}</li>)}
          {tier === 'tooling' && !rows.length && <li>No tooling rules apply.</li>}
          {tier === 'precedent' && !bad.length && <li>Within the range of surveyed designs.</li>}
        </ul>
      </section>
    );
  };
  const mk = rec.kind === 'market' ? rec.market : undefined;
  return (
    <div className="pd bs-sheet bs-fit-sheet" role="dialog" aria-modal="true" aria-label={rec.label} onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="pd-card" ref={box} tabIndex={-1}>
        <button type="button" className="pd-close" aria-label="Close" onClick={onClose}>×</button>
        <div>
          {mk ? (
            <MarketProductPreview key={rec.key} rec={rec} />
          ) : <div className="pd-view">
            <Viewer prof={rec.prof} cfg={p} section={section} cap={cap} thread={thread}
              vacuumTop={p.wall === 'double' && p.form !== 'tumbler' ? vacuumTopOf(0) : undefined} />
            {sketch && rec.kind !== 'sketch' && (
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
          </div>}
        </div>
        <div className="bs-fit-details">
          <div className="bs-sheet-head">
            <div>
              <h2>{mk ? `${mk.brand} ${mk.name}` : rec.label}</h2>
              <span>{mk ? 'On sale today · ' + rec.sub.charAt(0).toLowerCase() + rec.sub.slice(1) : rec.sub}</span>
            </div>
          </div>
          <details>
            <summary>Dimensions <span aria-hidden="true">↓</span></summary>
            {mk ? <MarketFacts mk={mk} /> : dimensions}
          </details>
          {mk ? (
            <section className="bs-tier ok">
              <h2><span className="bs-dot" />On the market</h2>
              <ul>
                <li>Sold today, so it can be made</li>
                <li>{mk.source === 'photo' ? 'Outline read from the product photo; sizes are approximate' : 'Sizes as listed; the outline is drawn from them'}</li>
              </ul>
            </section>
          ) : <>
            {tierBox('make', ['Can be made', 'Can’t be made'])}
            {tierBox('tooling', ['Reuse tooling', 'Needs new tooling'])}
            {tierBox('precedent', ['Like the market', 'New to market'])}
          </>}
          {similar.length > 0 && (
            <details>
              <summary>Similar on the market · {Math.min(3, similar.length)} <span aria-hidden="true">↓</span></summary>
              <div className="bs-row bs-sheet-similar">
                {similar.slice(0, 3).map(({p: mp}) => {
                  const r = market.find(x => x.market === mp)!;
                  return (
                    <button key={r.key} type="button" className="bs-tile bs-product" onClick={() => onOpen(r)}>
                      {mp.image ? <img src={mp.image} alt="" loading="lazy" referrerPolicy="no-referrer" /> : <Silhouette prof={r.prof} w={90} h={120} />}
                      <b>{mp.brand}</b><span>{shortName(mp.name, mp.capacity_ml)}</span>
                    </button>
                  );
                })}
              </div>
            </details>
          )}
          <div className="bs-fit-actions">
            <button type="button" onClick={() => download(slug(rec.label) + '.stl', stlOf(rec.prof, slug(rec.label)), 'model/stl')}>3D Print Files <span aria-hidden="true">↓</span></button>
            {mk ? <button type="button" onClick={() => window.open(mk.url, '_blank', 'noopener,noreferrer')}>Product page <span aria-hidden="true">↗</span></button>
              : rec.kind !== 'sketch' && <button type="button" onClick={() => onUse(rec)}>Use this design <span aria-hidden="true">↙</span></button>}
          </div>
        </div>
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
    </aside>
  );
}

export type {Params};
