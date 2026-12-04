/** Steps 1–3: the material, then the seat and the leg piece, each drawn in real inches. */
import {useMemo} from 'react';
import {feetOf, HEIGHT_MAX, HEIGHT_MIN, IN, prepareLeg, type Inputs} from '../../stools2/engine';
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
        <Num label="Measured thickness" value={i.tMm} onChange={v => set({tMm: v})} step={0.05} min={4.5} max={7.5} unit={`mm (${(i.tMm / IN).toFixed(3)} in)`} hint="1/4 in plywood is rarely 6.35 mm. Measure it with calipers: the slots are cut to this." />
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
          <span>Legs on the floor</span>
          <div className="d2-choice">
            <button type="button" aria-pressed={i.legCount === 2} onClick={() => set({legCount: 2})}>
              <svg viewBox="0 0 60 44" aria-hidden="true"><rect x="6" y="4" width="48" height="5" /><path d="M12 9h10v31H12zM38 9h10v31H38z" /><rect x="22" y="22" width="16" height="4" /></svg>
              <b>2 legs</b><small>Two matching pieces stand on the floor, side by side or crossed.</small>
            </button>
            <button type="button" aria-pressed={i.legCount === 4} onClick={() => set({legCount: 4})}>
              <svg viewBox="0 0 60 44" aria-hidden="true"><rect x="6" y="4" width="48" height="5" /><path d="M10 9h40v31h-8V22a12 12 0 0 0-24 0v18h-8z" /></svg>
              <b>4 legs</b><small>Four feet: usually two pieces with two feet each, slotted into a cross.</small>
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

export function SeatStep({d}: {d: Design2}) {
  const i = d.inputs, half = Math.min(12, Math.max(8, Math.min(i.sheetW, i.sheetH) / 2));
  const size = useMemo(() => {
    if (!i.seat) return null;
    const xs = i.seat.map(p => p[0]), ys = i.seat.map(p => p[1]);
    return `${(Math.max(...xs) - Math.min(...xs)).toFixed(1)} × ${(Math.max(...ys) - Math.min(...ys)).toFixed(1)} in`;
  }, [i.seat]);
  return (
    <section className="d2-step d2-draw">
      <div className="d2-draw-head">
        <h2>Draw the seat from above</h2>
        <p className="d2-muted">Draw it full size: one square is one inch. It is cut exactly as you draw it.{size && <> Now <b>{size}</b>.</>}</p>
      </div>
      <DrawPad value={i.seat} onChange={pts => setInputs(d.id, {seat: pts})} frame={{x0: -half, x1: half, y0: -half, y1: half}} symmetric={d.seatSymmetric} onSymmetric={s => update(d.id, () => ({seatSymmetric: s}))} emptyHint={d.seatSymmetric ? 'Draw half the seat; the other half is mirrored.' : 'Draw the seat outline in one stroke.'} />
      <Next d={d} to="legs" label="Draw a leg" disabled={!i.seat} />
    </section>
  );
}

export function LegStep({d}: {d: Design2}) {
  const i = d.inputs, under = i.heightIn - i.tMm / IN;
  const info = useMemo(() => {
    const p = prepareLeg(i.leg, under * IN);
    if (!p) return null;
    return {feet: feetOf(p.region).length, note: p.note};
  }, [i.leg, under]);
  const feetText = info ? (info.feet === 1 ? (i.legCount === 2 ? 'One foot: two of these make your 2 legs.' : 'One foot: four of these will stand in two pairs.') : info.feet === 2 ? (i.legCount === 4 ? 'Two feet: two of these slot into a cross for 4 legs.' : 'Two feet: two of these would make 4 legs. Pick 4 legs on Material, or redraw with one foot.') : `It touches the floor in ${info.feet} places. Draw one or two feet.`) : null;
  const ok = !!info && ((info.feet === 1) || (info.feet === 2 && i.legCount === 4));
  const half = 12;
  return (
    <section className="d2-step d2-draw">
      <div className="d2-draw-head">
        <h2>Draw a leg piece, seen from the side</h2>
        <p className="d2-muted">Draw from the floor up to the seat line, full size. {i.legCount === 2 ? 'Two of these will stand under the seat.' : 'Give it two feet to make a cross of two pieces.'} The piece is cut as drawn; anything past the floor or seat line is trimmed.</p>
      </div>
      <DrawPad value={i.leg} onChange={pts => setInputs(d.id, {leg: pts})} frame={{x0: -half, x1: half, y0: -0.75, y1: i.heightIn + 0.75}} symmetric={d.legSymmetric} onSymmetric={s => update(d.id, () => ({legSymmetric: s}))}
        guides={[{y: 0, label: 'floor', kind: 'floor'}, {y: under, label: 'underside of seat', kind: 'seat'}]} band={{y0: under, y1: i.heightIn, label: 'seat'}}
        emptyHint={d.legSymmetric ? 'Draw half the piece, from the centre line round to the centre line.' : 'Draw the piece in one stroke.'} />
      {info && <p className={ok ? 'd2-ok' : 'd2-warn'}>{feetText}{info.note ? ` ${info.note}` : ''}</p>}
      <Next d={d} to="design" label="Design the stool" disabled={!ok || !i.seat} note={!i.seat ? 'Draw the seat first.' : undefined} />
    </section>
  );
}
