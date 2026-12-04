/** Steps 1–3: the material, then the seat and the leg piece, each drawn in real inches. */
import {useMemo} from 'react';
import {estimatePanel, MIN_CONTACT_IN, MIN_SLOT_WOOD_IN, MIN_WOOD_IN, STOOL_STOCK, HEIGHT_MAX, HEIGHT_MIN, IN, maxRadius, seatShapePoints, type Inputs, type SeatShape, type SeatShapeKind} from '../../stools2/engine';
import {DrawPad} from './DrawPad';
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
  return (
    <section className="d2-step d2-material">
      <div className="d2-card">
        <h2>Sheet</h2>
        <div className="d2-row">
          <Num label="Width" value={i.sheetW} onChange={v => set({sheetW: v})} step={1} min={8} max={96} unit="in" />
          <Num label="Length" value={i.sheetH} onChange={v => set({sheetH: v})} step={1} min={8} max={96} unit="in" />
        </div>
        {i.fullSize ? <p className="d2-muted">Stock thickness <b>¾ in</b></p> : <Num label="Measured thickness" value={i.tMm} onChange={v => set({tMm: v})} step={0.05} min={4.5} max={7.5} unit={`mm (${(i.tMm / IN).toFixed(3)} in)`} hint="1/4 in plywood is rarely 6.35 mm. Measure it with calipers: the slots are cut to this." />}
        {!i.fullSize && <button type="button" className="d2-btn" onClick={() => set({fullSize: true, tMm: STOOL_STOCK})}>Use ¾ in stock and panel rules</button>}
        <details className="d2-more">
          <summary>Laser settings</summary>
          <Num label="Kerf" value={i.kerfMm} onChange={v => set({kerfMm: v})} step={0.05} min={0} max={0.6} unit="mm" hint="Width the beam burns away. Outlines are grown by half of it." />
          <Num label="Fit" value={i.fitMm} onChange={v => set({fitMm: v})} step={0.05} min={-0.2} max={0.3} unit="mm" hint="Added to each slot's width. 0 is a tight press fit; cut the fit test strip on the Design step to tune it." />
        </details>
      </div>
      <div className="d2-card">
        <h2>Stool</h2>
        <label className="d2-field">
          <span>Seat height <b>{i.heightIn.toFixed(2).replace(/\.?0+$/, '')} in</b></span>
          <input type="range" min={HEIGHT_MIN} max={HEIGHT_MAX} step={0.25} value={i.heightIn} onChange={e => set({heightIn: parseFloat(e.target.value)})} />
          <span className="d2-range-ends"><small>{HEIGHT_MIN} in</small><small>{HEIGHT_MAX} in</small></span>
        </label>
        <div className="d2-field">
          <span>Structure</span>
          <div className="d2-choice">
            <button type="button" aria-pressed={i.structure === 'parallel'} onClick={() => set({structure: 'parallel'})}>
              <svg viewBox="0 0 60 44" aria-hidden="true"><rect x="6" y="4" width="48" height="5" /><path d="M12 9h10v31H12zM38 9h10v31H38z" /><rect x="22" y="22" width="16" height="5" /><rect x="7" y="23" width="5" height="3" /><rect x="48" y="23" width="5" height="3" /></svg>
              <b>Parallel</b><small>You draw one pane; it and its mirror stand side by side, joined by a stretcher.</small>
            </button>
            <button type="button" aria-pressed={i.structure === 'crossed'} onClick={() => set({structure: 'crossed'})}>
              <svg viewBox="0 0 60 44" aria-hidden="true"><rect x="6" y="4" width="48" height="5" /><path d="M10 9h40v31h-8V22a12 12 0 0 0-24 0v18h-8z" /><path d="M28 9h4v31h-4z" fill="#b9a07a" /></svg>
              <b>Crossed</b><small>You draw one pane; two of it slot together into a cross.</small>
            </button>
          </div>
        </div>
      </div>
      <Next d={d} to="seat" label="Draw the seat" />
    </section>
  );
}

function Next({d, to, label, disabled, note}: {d: Design2; to: Design2['step']; label: string; disabled?: boolean; note?: string}) {
  return (
    <div className="d2-next">
      {note && <span className="d2-muted">{note}</span>}
      <button type="button" className="d2-btn d2-btn-big" disabled={disabled} onClick={() => { update(d.id, () => ({step: to})); go(stepHash(d.id, to)); }}>{label} →</button>
    </div>
  );
}

const SHAPES: {kind: SeatShapeKind; label: string; icon: string}[] = [
  {kind: 'circle', label: 'Circle', icon: 'M12 3a9 9 0 1 0 0.01 0Z'},
  {kind: 'square', label: 'Square', icon: 'M4 4h16v16H4Z'},
  {kind: 'rectangle', label: 'Rectangle', icon: 'M2 6h20v12H2Z'},
  {kind: 'triangle', label: 'Triangle', icon: 'M12 3 21.5 20h-19Z'},
];

function SeatShapes({d, half}: {d: Design2; half: number}) {
  const sh = d.seatShape ?? null;
  const maxSize = Math.floor(half * 2 - 1);
  const radiusLimit = (shape: SeatShape) =>
    Math.floor(maxRadius(shape.kind, shape.size, shape.kind === 'rectangle' ? shape.depth : undefined) * 4) / 4;
  const put = (next: SeatShape) => {
    const seatShape = {...next, radius: Math.min(next.radius, radiusLimit(next))};
    update(d.id, x => ({seatShape, inputs: {...x.inputs, seat: seatShapePoints(seatShape)}}));
  };
  const pick = (kind: SeatShapeKind) => {
    const size = Math.min(sh?.size ?? 13, maxSize);
    const radius = kind === 'circle' ? 0 : sh && sh.kind !== 'circle' ? sh.radius : 1;
    if (kind === 'rectangle') {
      const depth = sh?.kind === 'rectangle' ? sh.depth : Math.max(6, size - 3);
      put({kind, size, depth: Math.min(depth, maxSize), radius});
    } else {
      put({kind, size, radius});
    }
  };
  const rMax = sh ? radiusLimit(sh) : 0;
  return (
    <div className="d2-shapes">
      <span className="d2-shapes-label">Start from a shape</span>
      <div className="d2-seg" role="group" aria-label="Seat shape">
        {SHAPES.map(s => (
          <button key={s.kind} type="button" aria-pressed={sh?.kind === s.kind} onClick={() => pick(s.kind)}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d={s.icon} /></svg>{s.label}
          </button>
        ))}
      </div>
      {sh && <>
        <label className="d2-slider d2-shape-slider">
          <span>{sh.kind === 'circle' ? 'Diameter' : 'Width'} <b>{sh.size} in</b></span>
          <input type="range" min={6} max={maxSize} step={0.25} value={sh.size} onChange={e => put({...sh, size: e.currentTarget.valueAsNumber})} />
        </label>
        {sh.kind === 'rectangle' && (
          <label className="d2-slider d2-shape-slider">
            <span>Depth <b>{sh.depth} in</b></span>
            <input type="range" min={6} max={maxSize} step={0.25} value={sh.depth} onChange={e => put({...sh, depth: e.currentTarget.valueAsNumber})} />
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
  const i = d.inputs, half = Math.min(12, Math.max(8, Math.min(i.sheetW, i.sheetH) / 2));
  return (
    <section className="d2-step d2-draw">
      <SeatShapes d={d} half={half} />
      <DrawPad gridTitle="Draw the seat from above" value={i.seat} draft={d.seatDraft} onChange={(seat, seatDraft) => update(d.id, x => ({seatDraft, seatShape: seat === x.inputs.seat ? x.seatShape : null, inputs: {...x.inputs, seat}}))} frame={{x0: -half, x1: half, y0: -half, y1: half}} symmetric={d.seatSymmetric} onSymmetric={s => update(d.id, () => ({seatSymmetric: s}))} emptyHint={d.seatSymmetric ? 'Draw half the seat; the other half is mirrored.' : 'Draw the seat outline with one or more strokes, then choose Close outline.'} />
      <Next d={d} to="legs" label="Draw the leg pane" disabled={!i.seat || !!d.seatDraft?.length} note={d.seatDraft?.length ? 'Close the seat outline to continue.' : undefined} />
    </section>
  );
}

export function LegStep({d}: {d: Design2}) {
  const i = d.inputs, under = i.heightIn - i.tMm / IN;
  const info = useMemo(() => estimatePanel(i.leg), [i.leg]);
  const format = (width: number) => Number.isFinite(width) ? `${(width / IN).toFixed(1)} in` : '—';
  const half = 12;
  return (
    <section className="d2-step d2-draw">
      <div className="d2-draw-head">
        <h2>Draw the leg pane, seen from the side</h2>
        <p className="d2-muted">Sketch the leg silhouette. The guides show the intended height. {i.structure === 'parallel' ? 'This pane and its mirror stand side by side under the seat.' : 'Two of this pane slot together into a cross under the seat.'}</p>
      </div>
      <DrawPad value={i.leg} draft={d.legDraft} onChange={(leg, legDraft) => update(d.id, x => ({legDraft, inputs: {...x.inputs, leg}}))} frame={{x0: -half, x1: half, y0: -0.75, y1: under + 0.75}} symmetric={d.legSymmetric} onSymmetric={s => update(d.id, () => ({legSymmetric: s}))}
        guides={[{y: 0, label: 'floor', kind: 'floor'}, {y: under, label: 'Top of legs', kind: 'seat'}]}
        emptyHint={d.legSymmetric ? 'Draw half the piece, from the centre line round to the centre line.' : 'Draw one or more strokes, then choose Close outline.'} />
      {i.fullSize && info && <ul className="d2-contact" aria-label="Estimated sketch widths">
        <li>Near feet <b>{format(info.floor)}</b> · {MIN_CONTACT_IN} in target</li>
        <li>Near top <b>{format(info.top)}</b> · {MIN_CONTACT_IN} in target</li>
        <li>Narrowest wood <b>{format(info.wood)}</b> · {MIN_WOOD_IN} in target</li>
        <li>{i.structure === 'crossed' ? 'Wood beyond cross-slot tip' : 'Wood around stretcher slots'} <b>{MIN_SLOT_WOOD_IN} in minimum</b></li>
      </ul>}
      <Next d={d} to="design" label="Design the stool" disabled={!info || !i.seat || !!d.legDraft?.length} note={d.legDraft?.length ? 'Close the leg outline to continue.' : !i.seat ? 'Draw the seat first.' : undefined} />
    </section>
  );
}
