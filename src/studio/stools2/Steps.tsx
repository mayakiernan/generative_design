/** Sketch setup: material and form, then the seat and the leg piece, each drawn in real inches. */
import {useMemo} from 'react';
import {estimatePanel, MIN_CONTACT_IN, MIN_SLOT_WOOD_IN, MIN_WOOD_IN, STOOL_STOCK, HEIGHT_MAX, HEIGHT_MIN, IN, maxRadius, seatShapePoints, type Inputs, type SeatShape, type SeatShapeKind, sheetsOf, THICKNESS, DEFAULT_FIT, bitOf, materialOf, methodOf, nearestThickness} from '../../stools2/engine';
import {speciesOf, WOOD_IDS, WOODS, type WoodId} from '../../stools2/materials';
import {BITS} from '../../stools2/cnc';
import {CncGate, CncSpots, useCnc} from './CncGate';
import {DrawPad} from './DrawPad';
import {StructureIllustration} from './StructureIllustration';
import {go, setInputs, stepHash, update, type Design2} from './store';

function Num({label, value, onChange, step, min, max, unit, hint}: {label: string; value: number; onChange: (v: number) => void; step: number; min: number; max: number; unit: string; hint?: string}) {
  return (
    <label className="d2-field">
      <span>{label}</span>
      <span className="d2-num">
        <button type="button" aria-label={`Less ${label}`} onClick={() => onChange(Math.max(min, +(value - step).toFixed(3)))}>−</button>
        <input type="number" inputMode="decimal" value={value} step={step} min={min} max={max} onChange={e => { const v = parseFloat(e.target.value); if (Number.isFinite(v)) onChange(Math.min(max, Math.max(min, v))); }} />
        <button type="button" aria-label={`More ${label}`} onClick={() => onChange(Math.min(max, +(value + step).toFixed(3)))}>+</button>
        <em>{unit}</em>
      </span>
      {hint && <small>{hint}</small>}
    </label>
  );
}

export function MaterialStep({d}: {d: Design2}) {
  const i = d.inputs, set = (p: Partial<Inputs>) => setInputs(d.id, p);
  const extra = i.extraSheets ?? [];
  const setExtra = (k: number, p: Partial<{w: number; h: number}>) => set({extraSheets: extra.map((x, j) => (j === k ? {...x, ...p} : x))});
  const mat = materialOf(i), method = methodOf(i);
  return (
    <section className="d2-step d2-material">
      <div className="d2-card">
        <h2>{extra.length ? `Sheets (${extra.length + 1})` : 'Sheet'}</h2>
        <div className="d2-sheet-row">
          {extra.length > 0 && <span className="d2-sheet-n">1</span>}
          <Num label="Width" value={i.sheetW} onChange={v => set({sheetW: v})} step={1} min={8} max={96} unit="in" />
          <Num label="Length" value={i.sheetH} onChange={v => set({sheetH: v})} step={1} min={8} max={96} unit="in" />
        </div>
        {extra.map((x, k) => (
          <div key={k} className="d2-sheet-row">
            <span className="d2-sheet-n">{k + 2}</span>
            <Num label="Width" value={x.w} onChange={v => setExtra(k, {w: v})} step={1} min={4} max={96} unit="in" />
            <Num label="Length" value={x.h} onChange={v => setExtra(k, {h: v})} step={1} min={4} max={96} unit="in" />
            <button type="button" className="d2-sheet-del" aria-label={`Remove sheet ${k + 2}`} onClick={() => set({extraSheets: extra.filter((_, j) => j !== k)})}>×</button>
          </div>
        ))}
        <button type="button" className="d2-btn d2-add-sheet" disabled={extra.length >= 9} onClick={() => { const last = extra[extra.length - 1] ?? {w: i.sheetW, h: i.sheetH}; set({extraSheets: [...extra, {...last}]}); }}>+ Add a sheet</button>
        {extra.length > 0 && <p className="d2-muted d2-small">Parts are laid out on sheet 1 first, then the others in order. Offcuts work too: add them at their size.</p>}
      </div>
      <div className="d2-card">
        <h2>Material</h2>
        <div className="d2-field">
          <span>Type</span>
          <div className="d2-seg" role="group" aria-label="Material type">
            {(['plywood', 'hardwood'] as const).map(m => <button key={m} type="button" aria-pressed={mat === m} onClick={() => { const t = THICKNESS[m][1]; set({material: m, tMm: t.mm, fullSize: true}); }}>{m === 'plywood' ? 'Plywood' : 'Hardwood'}</button>)}
          </div>
        </div>
        {mat === 'hardwood' && <label className="d2-field d2-species">
          <span>Species</span>
          <select value={speciesOf(i)} onChange={e => set({species: e.target.value as WoodId})}>
            {WOOD_IDS.map(id => <option key={id} value={id}>{WOODS[id].label[0].toUpperCase() + WOODS[id].label.slice(1)}</option>)}
          </select>
          <small>The strength check uses its figures. Solid wood is weak across the grain, so the seat spans between the legs with its grain.</small>
        </label>}
        <div className="d2-field">
          <span>Thickness</span>
          <div className="d2-seg" role="group" aria-label="Thickness">
            {THICKNESS[mat].map(t => <button key={t.label} type="button" aria-pressed={nearestThickness(i)?.label === t.label} onClick={() => set({tMm: t.mm, fullSize: true})}>{t.label}</button>)}
          </div>
        </div>
        <Num label="Measured thickness" value={+i.tMm.toFixed(2)} onChange={v => set({tMm: v, fullSize: true})} step={0.05} min={3} max={32} unit={`mm (${(i.tMm / IN).toFixed(3)} in)`} hint={mat === 'plywood' ? 'Plywood is thinner than its name (3/4 in is usually about 18 mm). Measure it with calipers: the slots are cut to this.' : 'Measure the boards after planing: the slots are cut to this.'} />
      </div>
      <div className="d2-card">
        <h2>Fabrication</h2>
        <div className="d2-seg" role="group" aria-label="Fabrication">
          {(['laser', 'cnc'] as const).map(m => <button key={m} type="button" aria-pressed={method === m} onClick={() => set({method: m, fitMm: DEFAULT_FIT[m]})}>{m === 'laser' ? 'Laser cut' : 'CNC router'}</button>)}
        </div>
        {method === 'laser' && i.tMm > 9.6 && <p className="d2-warn">Most lasers cut up to about 3/8 in ({(9.5).toFixed(1)} mm). {(i.tMm / IN).toFixed(2)} in stock is usually cut on a CNC router.</p>}
        {method === 'cnc' && <>
          <div className="d2-field">
            <span>Bit</span>
            <div className="d2-seg" role="group" aria-label="End mill">
              {BITS.map(b => <button key={b.label} type="button" aria-pressed={Math.abs(bitOf(i) - b.mm) < 0.01} onClick={() => set({bitMm: b.mm})}>{b.label} end mill</button>)}
            </div>
            <small>Slots must be wider than the bit. {i.tMm + i.fitMm < bitOf(i) + 0.1 ? <b className="d2-err">This stock's slots ({(i.tMm + i.fitMm).toFixed(1)} mm) are narrower than the bit: choose 1/8 in.</b> : 'Inside corners of every joint get dogbones for it.'}</small>
          </div>
          <p className="d2-muted d2-small">Files are drawn for Carbide Create: part size, dogboned joints, inside and outside cuts as separate files, and step-by-step instructions.</p>
        </>}
        <details className="d2-more">
          <summary>{method === 'laser' ? 'Laser settings' : 'Fit'}</summary>
          {method === 'laser' && <Num label="Kerf" value={i.kerfMm} onChange={v => set({kerfMm: v})} step={0.05} min={0} max={0.6} unit="mm" hint="Width the beam burns away. Outlines are grown by half of it." />}
          <Num label="Fit" value={i.fitMm} onChange={v => set({fitMm: v})} step={0.05} min={-0.2} max={0.6} unit="mm" hint={method === 'laser' ? "Added to each slot's width. 0 is a tight press fit; cut the fit test strip on the Design step to tune it." : "Added to each slot's width. About 0.2 mm suits most router cuts; cut the fit test strip to tune it."} />
        </details>
      </div>
      <Next d={d} to="form" label="Choose the form" />
    </section>
  );
}

export function FormStep({d}: {d: Design2}) {
  const i = d.inputs, set = (p: Partial<Inputs>) => setInputs(d.id, p);
  const choices = [
    {structure: 'crossed', label: 'Design a crossed stool', detail: 'Two leg panels diagonally fit together.'},
    {structure: 'parallel', label: 'Design a parallel-leg stool', detail: 'Two panels stand side by side, parallel. A connecting bar is used if needed.'},
  ] as const;
  return (
    <section className="d2-step d2-form">
      <label className="d2-field">
        <span>Seat height <b>{i.heightIn.toFixed(2).replace(/\.?0+$/, '')} in</b></span>
        <input type="range" min={HEIGHT_MIN} max={HEIGHT_MAX} step={0.25} value={i.heightIn} onChange={e => set({heightIn: parseFloat(e.target.value)})} />
        <span className="d2-range-ends"><small>{HEIGHT_MIN} in</small><small>{HEIGHT_MAX} in</small></span>
      </label>
      <div className="d2-field">
        <span>Structure</span>
        <div className="d2-choice" role="group" aria-label="Structure">
          {choices.map(({structure, label, detail}) => (
            <article className="d2-assembly-card" key={structure}>
              <div className="d2-assembly-layout">
                <StructureIllustration structure={structure} />
                <p><span aria-hidden="true">←</span>{detail}</p>
              </div>
              <button type="button" className="d2-btn d2-next-button" onClick={() => {
                set({structure});
                update(d.id, () => ({step: 'seat'}));
                go(stepHash(d.id, 'seat'));
              }}>{label} <span aria-hidden="true">↗</span></button>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}

export function Next({d, to, label, disabled, note}: {d: Design2; to: Design2['step']; label: string; disabled?: boolean; note?: string}) {
  return (
    <div className="d2-next">
      {note && <span className="d2-muted">{note}</span>}
      <button type="button" className="d2-btn d2-next-button" disabled={disabled} onClick={() => { update(d.id, () => ({step: to})); go(stepHash(d.id, to)); }}>{label} <span aria-hidden="true">↗</span></button>
    </div>
  );
}

const SHAPES: {kind: SeatShapeKind; label: string; icon: string}[] = [
  {kind: 'circle', label: 'Circle', icon: 'M12 3a9 9 0 1 0 0.01 0Z'},
  {kind: 'square', label: 'Square', icon: 'M4 4h16v16H4Z'},
  {kind: 'rectangle', label: 'Rectangle', icon: 'M2 6h20v12H2Z'},
  {kind: 'triangle', label: 'Triangle', icon: 'M12 3 21.5 20h-19Z'},
];

export function ShapePresets({shape: sh, onChange, label, maxSize, maxDepth = maxSize, initialSize = 13, minSize = 6}: {
  shape?: SeatShape | null; onChange: (shape: SeatShape) => void; label: string;
  maxSize: number; maxDepth?: number; initialSize?: number; minSize?: number;
}) {
  const radiusLimit = (shape: SeatShape) =>
    Math.floor(maxRadius(shape.kind, shape.size, shape.kind === 'rectangle' ? shape.depth : undefined) * 4) / 4;
  const put = (next: SeatShape) => {
    const seatShape = {...next, radius: Math.min(next.radius, radiusLimit(next))};
    onChange(seatShape);
  };
  const pick = (kind: SeatShapeKind) => {
    const size = Math.min(sh?.size ?? initialSize, maxSize);
    const radius = kind === 'circle' ? 0 : sh && sh.kind !== 'circle' ? sh.radius : 1;
    if (kind === 'rectangle') {
      const depth = sh?.kind === 'rectangle' ? sh.depth : Math.max(minSize, size - 3);
      put({kind, size, depth: Math.min(depth, maxDepth), radius});
    } else {
      put({kind, size, radius});
    }
  };
  const rMax = sh ? radiusLimit(sh) : 0;
  return (
    <div className="d2-shapes">
      <span className="d2-shapes-label">Start from a shape</span>
      <div className="d2-seg" role="group" aria-label={label}>
        {SHAPES.map(s => (
          <button key={s.kind} type="button" aria-pressed={sh?.kind === s.kind} onClick={() => pick(s.kind)}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d={s.icon} /></svg>{s.label}
          </button>
        ))}
      </div>
      {sh && <>
        <label className="d2-slider d2-shape-slider">
          <span>{sh.kind === 'circle' ? 'Diameter' : 'Width'} <b>{sh.size} in</b></span>
          <input type="range" min={minSize} max={maxSize} step={0.25} value={sh.size} onChange={e => put({...sh, size: e.currentTarget.valueAsNumber})} />
        </label>
        {sh.kind === 'rectangle' && (
          <label className="d2-slider d2-shape-slider">
            <span>Depth <b>{sh.depth} in</b></span>
            <input type="range" min={minSize} max={maxDepth} step={0.25} value={sh.depth} onChange={e => put({...sh, depth: e.currentTarget.valueAsNumber})} />
          </label>
        )}
        {sh.kind !== 'circle' && (
          <label className="d2-slider d2-shape-slider">
            <span>Corner radius <b>{sh.radius.toFixed(2).replace(/\.?0+$/, '') || '0'} in</b></span>
            <input type="range" min={0} max={rMax} step={0.25} value={Math.min(sh.radius, rMax)} onChange={e => put({...sh, radius: parseFloat(e.target.value)})} />
          </label>
        )}
      </>}
    </div>
  );
}

export function SeatStep({d}: {d: Design2}) {
  const i = d.inputs, half = Math.min(12, Math.max(8, Math.max(...sheetsOf(i).map(s => Math.min(s.w, s.h))) / 2));
  const cnc = useCnc(d, 'seat');
  return (
    <section className="d2-step d2-draw">
      <ShapePresets shape={d.seatShape} label="Seat shape" maxSize={Math.floor(half * 2 - 1)}
        onChange={seatShape => update(d.id, x => ({seatShape, seatDraft: [], inputs: {...x.inputs, seat: seatShapePoints(seatShape), seatHoles: []}}))} />
      <DrawPad under={<CncSpots d={d} t="seat" />} gridTitle="Draw the seat from above" value={i.seat} draft={d.seatDraft} holes={i.seatHoles} onChange={(seat, seatDraft, seatHoles) => update(d.id, x => ({seatDraft, seatShape: seat === x.inputs.seat ? x.seatShape : null, inputs: {...x.inputs, seat, seatHoles}}))} frame={{x0: -half, x1: half, y0: -half, y1: half}} symmetric={d.seatSymmetric} onSymmetric={s => update(d.id, () => ({seatSymmetric: s}))} emptyHint={d.seatSymmetric ? 'Draw half the seat; the other half is mirrored.' : 'Draw the seat outline with one or more strokes, then choose Close outline.'} />
      <CncGate d={d} t="seat" symmetric={d.seatSymmetric} />
      <Next d={d} to="legs" label="Draw the leg pane" disabled={!i.seat || !!d.seatDraft?.length || (!!cnc && !cnc.ok)} note={d.seatDraft?.length ? 'Close the seat outline to continue.' : cnc && !cnc.ok ? 'Make the seat CNC-able to continue.' : undefined} />
    </section>
  );
}

export function LegStep({d}: {d: Design2}) {
  const i = d.inputs, under = i.heightIn - i.tMm / IN;
  const info = useMemo(() => estimatePanel(i.leg, i.legHoles), [i.leg, i.legHoles]);
  const format = (width: number) => Number.isFinite(width) ? `${(width / IN).toFixed(1)} in` : '—';
  const half = 12;
  const cnc = useCnc(d, 'leg');
  return (
    <section className="d2-step d2-draw">
      <div className="d2-draw-head">
        <h2>Draw the leg pane, seen from the side</h2>
        <p className="d2-muted">Sketch the leg silhouette. The guides show the intended height. {i.structure === 'parallel' ? 'This pane and its mirror stand side by side under the seat.' : 'Two of this pane slot together into a cross under the seat.'}</p>
      </div>
      <DrawPad under={<CncSpots d={d} t="leg" />} value={i.leg} draft={d.legDraft} holes={i.legHoles} onChange={(leg, legDraft, legHoles) => update(d.id, x => ({legDraft, inputs: {...x.inputs, leg, legHoles}}))} frame={{x0: -half, x1: half, y0: -0.75, y1: under + 0.75}} symmetric={d.legSymmetric} onSymmetric={s => update(d.id, () => ({legSymmetric: s}))}
        guides={[{y: 0, label: 'floor', kind: 'floor'}, {y: under, label: 'Top of legs', kind: 'seat'}]}
        emptyHint={d.legSymmetric ? 'Draw half the piece, from the centre line round to the centre line.' : 'Draw one or more strokes, then choose Close outline.'} />
      {i.fullSize && info && <ul className="d2-contact" aria-label="Estimated sketch widths">
        <li>Near feet <b>{format(info.floor)}</b> · {MIN_CONTACT_IN} in target</li>
        <li>Near top <b>{format(info.top)}</b> · {MIN_CONTACT_IN} in target</li>
        <li>Narrowest wood <b>{format(info.wood)}</b> · {MIN_WOOD_IN} in target</li>
        <li>{i.structure === 'crossed' ? 'Wood beyond cross-slot tip' : 'Wood around crossbar slots'} <b>{MIN_SLOT_WOOD_IN} in minimum</b></li>
      </ul>}
      <CncGate d={d} t="leg" symmetric={d.legSymmetric} />
      <Next d={d} to={i.structure === 'parallel' ? 'crossbar' : 'design'} label={i.structure === 'parallel' ? 'Choose the crossbar' : 'Design the stool'} disabled={!info || !i.seat || !!d.legDraft?.length || (!!cnc && !cnc.ok)} note={d.legDraft?.length ? 'Close the leg outline to continue.' : cnc && !cnc.ok ? 'Make the leg pane CNC-able to continue.' : !i.seat ? 'Draw the seat first.' : undefined} />
    </section>
  );
}
