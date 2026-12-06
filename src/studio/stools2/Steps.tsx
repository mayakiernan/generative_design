/** Sketch setup: material and form, then the seat and the leg piece, each drawn in real inches. */
import {useMemo, useState} from 'react';
import {estimatePanel, MIN_CONTACT_IN, MIN_SLOT_WOOD_IN, MIN_WOOD_IN, HEIGHT_MAX, HEIGHT_MIN, IN, maxRadius, seatShapePoints, type Inputs, type SeatShape, type SeatShapeKind, sheetsOf, THICKNESS, DEFAULT_FIT, bitOf, materialOf, methodOf, nearestThickness, asymmetricalLegs, materialSheets, rectangularSheet, type MaterialSheet} from '../../stools2/engine';
import {speciesOf, WOOD_IDS, WOODS, type WoodId} from '../../stools2/materials';
import {BITS} from '../../stools2/cnc';
import {CncGate, CncSpots, useCnc, useLegsCnc} from './CncGate';
import {SheetPhotoCapture} from '../stools/ui/SheetPhotos';
import {DrawPad} from './DrawPad';
import {LegVerify, legsVerified, VerifyMarks} from './LegVerify';
import type {VerifyResult} from '../../stools2/verify';
import {StructureIllustration} from './StructureIllustration';
import {go, setInputs, stepHash, update, type Design2} from './store';

/**
 * A number field you can type into freely: what you type is kept as you type it (empty, or below the minimum on the way
 * to a bigger number), used as soon as it is a number in range, and only held to the range when you leave the field
 * or press Enter. Escape puts back the last good value.
 */
function Num({label, value, onChange, step, min, max, unit, hint}: {label: string; value: number; onChange: (v: number) => void; step: number; min: number; max: number; unit: string; hint?: string}) {
  const [draft, setDraft] = useState<string | null>(null);
  const parsed = draft === null ? value : Number(draft.trim());
  const ok = draft === null || (/\d/.test(draft) && Number.isFinite(parsed) && parsed >= min && parsed <= max);
  const commit = () => {
    if (draft === null) return;
    const v = Number(draft.trim());
    if (/\d/.test(draft) && Number.isFinite(v)) onChange(Math.min(max, Math.max(min, v)));
    setDraft(null);
  };
  const nudge = (d: number) => { setDraft(null); onChange(Math.min(max, Math.max(min, +(value + d).toFixed(3)))); };
  return (
    <label className="d2-field">
      <span>{label}</span>
      <span className="d2-num">
        <button type="button" aria-label={`Less ${label}`} onClick={() => nudge(-step)}>−</button>
        <input type="text" inputMode="decimal" autoComplete="off" aria-invalid={!ok} value={draft ?? String(value)}
          onChange={e => {
            const s = e.target.value.replace(',', '.');
            if (!(min < 0 ? /^-?\d*\.?\d*$/ : /^\d*\.?\d*$/).test(s)) return;
            setDraft(s);
            const v = Number(s);
            if (/\d/.test(s) && Number.isFinite(v) && v >= min && v <= max) onChange(v);
          }}
          onBlur={commit}
          onKeyDown={e => {
            if (e.key === 'Enter') { commit(); e.currentTarget.blur(); }
            else if (e.key === 'Escape') { setDraft(null); e.currentTarget.blur(); }
            else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); nudge(e.key === 'ArrowUp' ? step : -step); }
          }} />
        <button type="button" aria-label={`More ${label}`} onClick={() => nudge(step)}>+</button>
        <em>{unit}</em>
      </span>
      {hint && <small>{hint}</small>}
    </label>
  );
}

export function MaterialStep({d}: {d: Design2}) {
  const i = d.inputs, set = (p: Partial<Inputs>) => setInputs(d.id, p);
  const [capture, setCapture] = useState(false);
  const sheets = materialSheets(i);
  // One list of sheets (sizes, or measured from photos); sheetW/sheetH mirror the first. Older extraSheets fold in.
  const saveSheets = (edit: (sheets: MaterialSheet[]) => MaterialSheet[]) => update(d.id, current => {
    const next = edit(materialSheets(current.inputs));
    const [sheetW, sheetH] = next[0].sheetIn;
    return {inputs: {...current.inputs, sheetW, sheetH, sheets: next, extraSheets: undefined}};
  });
  const mat = materialOf(i), method = methodOf(i);
  return (
    <section className="d2-step d2-material">
      <div className="d2-card">
        <h2>{sheets.length > 1 ? `Sheets (${sheets.length})` : 'Sheet'}</h2>
        {sheets.map((sheet, index) => (
          <div className="d2-sheet-row d2-material-sheet" key={sheet.photoId ?? index}>
            {sheets.length > 1 && <span className="d2-sheet-n" aria-label={`Sheet ${index + 1}`}>{index + 1}</span>}
            {sheet.photoId ? <p className="d2-muted">
              <b>{sheet.sheetIn.join(' × ')} in</b> · Measured photo
              {sheet.sheetKeepOut?.length ? ` · ${sheet.sheetKeepOut.length} kept clear` : ''}
            </p> : (['Width', 'Length'] as const).map((label, axis) => (
              <Num key={label} label={label} value={sheet.sheetIn[axis]} step={1} min={4} max={96} unit="in" onChange={v => saveSheets(current =>
                current.map((item, n) => n === index
                  ? rectangularSheet(axis === 0 ? v : item.sheetIn[0], axis === 1 ? v : item.sheetIn[1]) : item))} />
            ))}
            {sheets.length > 1 && <button type="button" className="d2-sheet-del" aria-label={`Remove sheet ${index + 1}`}
              onClick={() => saveSheets(current => current.filter((_, n) => n !== index))}>×</button>}
          </div>
        ))}
        <div className="d2-row">
          <button type="button" className="d2-btn d2-add-sheet" disabled={sheets.length >= 10} onClick={() => saveSheets(current => { const last = current[current.length - 1]; return [...current, rectangularSheet(last.sheetIn[0], last.sheetIn[1])]; })}>+ Add a sheet</button>
          <button type="button" className="d2-btn" aria-expanded={capture} onClick={() => setCapture(!capture)}>Capture material</button>
        </div>
        {capture && <div className="fp d2-material-capture">
          <SheetPhotoCapture materialCapture storageId={`stools2:${d.id}`} photos={d.materialPhotos ?? []}
            onPhotos={change => update(d.id, current => ({materialPhotos: change(current.materialPhotos ?? [])}))}
            isInUse={(use, photoId) => {
              const sheet = sheets.find(item => item.photoId === photoId);
              return !!sheet && JSON.stringify(sheet) === JSON.stringify({...use, photoId});
            }}
            onUse={(use, photoId) => saveSheets(current => {
              const captured = {...use, photoId};
              return current.some(sheet => sheet.photoId === photoId)
                ? current.map(sheet => sheet.photoId === photoId ? captured : sheet)
                : [...current, captured];
            })} />
        </div>}
        {sheets.length > 1 && <p className="d2-muted d2-small">Parts are laid out on sheet 1 first, then the others in order. Offcuts work too: add them at their size, or measure them from a photo.</p>}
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
    {structure: 'asymmetrical', label: 'Design an asymmetrical stool', detail: 'Place each leg at the angle of your choosing.'},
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
      <Next d={d} to="legs" label={i.structure === 'asymmetrical' ? 'Draw the legs' : 'Draw the leg pane'} disabled={!i.seat || !!d.seatDraft?.length || (!!cnc && !cnc.ok)} note={d.seatDraft?.length ? 'Close the seat outline to continue.' : cnc && !cnc.ok ? 'Make the seat CNC-able to continue.' : undefined} />
    </section>
  );
}

export const DEFAULT_ASYMMETRICAL = {count: 3, identical: true, profiles: [], lines: []};

export function LegStep({d}: {d: Design2}) {
  const i = d.inputs, under = i.heightIn - i.tMm / IN;
  const asym = i.structure === 'asymmetrical';
  const setup = i.asymmetrical ?? DEFAULT_ASYMMETRICAL;
  const legs = asymmetricalLegs(i);
  const [selected, setSelected] = useState(0);
  const active = asym && !setup.identical ? Math.min(selected, legs.length - 1) : 0;
  const profile = asym ? legs[active].profile : {outline: i.leg, holes: i.legHoles};
  const draft = active ? d.uniqueLegDrafts?.[active - 1] : d.legDraft;
  const symmetric = active ? d.uniqueLegSymmetry?.[active - 1] ?? true : d.legSymmetric;
  const info = useMemo(() => estimatePanel(profile.outline, profile.holes), [profile.outline, profile.holes]);
  const format = (width: number) => Number.isFinite(width) ? `${(width / IN).toFixed(1)} in` : '—';
  const allDrawn = asym
    ? legs.every(({profile}, n) => !!profile.outline && !(n && !setup.identical ? d.uniqueLegDrafts?.[n - 1] : d.legDraft)?.length)
    : !!info && !draft?.length;
  const legsCnc = useLegsCnc(d);
  const verified = legsVerified(d);
  const [lastVerify, setLastVerify] = useState<(VerifyResult | null)[] | null>(null);
  return (
    <section className="d2-step d2-draw">
      {asym && <>
        <div className="d2-leg-settings">
          <label>Number of legs <select value={legs.length} onChange={e => {
            setInputs(d.id, {asymmetrical: {...setup, count: Number(e.target.value)}});
            setSelected(0);
          }}>
            {[2, 3, 4].map(count => <option key={count}>{count}</option>)}
          </select></label>
          <button type="button" className="d2-identical-toggle" aria-pressed={setup.identical} onClick={() => {
            setInputs(d.id, {asymmetrical: {...setup, identical: !setup.identical}});
            setSelected(0);
          }}><span aria-hidden="true" />Keep identical</button>
        </div>
      </>}
      <div className="d2-leg-drawing">
        {asym && !setup.identical && <LegSelectors count={legs.length} active={active} onSelect={setSelected} />}
        <DrawPad key={active} toolsBelow under={<><VerifyMarks last={lastVerify?.[active] ?? null} /><CncSpots d={d} t="leg" legIndex={active} /></>} value={profile.outline} draft={draft} holes={profile.holes} onChange={(leg, legDraft, legHoles) => update(d.id, x => {
          if (!active) return {legDraft, inputs: {...x.inputs, leg, legHoles}};
          const current = x.inputs.asymmetrical ?? DEFAULT_ASYMMETRICAL;
          const profiles = Array.from({length: Math.max(active, current.profiles.length)}, (_, n) =>
            n === active - 1 ? {outline: leg, holes: legHoles} : current.profiles[n] ?? {outline: null});
          const uniqueLegDrafts = [...x.uniqueLegDrafts ?? []];
          uniqueLegDrafts[active - 1] = legDraft;
          return {uniqueLegDrafts, inputs: {...x.inputs, asymmetrical: {...current, profiles}}};
        })} frame={{x0: -12, x1: 12, y0: -0.75, y1: under + 0.75}} symmetric={symmetric} onSymmetric={value => update(d.id, x => {
          if (!active) return {legSymmetric: value};
          const uniqueLegSymmetry = [...x.uniqueLegSymmetry ?? []];
          uniqueLegSymmetry[active - 1] = value;
          return {uniqueLegSymmetry};
        })}
          guides={[{y: 0, label: 'floor', kind: 'floor'}, {y: under, label: 'Top of legs', kind: 'seat'}]}
          emptyHint={symmetric ? 'Draw half the piece, from the centre line round to the centre line.' : 'Draw one or more strokes, then choose Close outline.'} />
      </div>
      {i.fullSize && info && <ul className="d2-contact" aria-label="Estimated sketch widths">
        <li>Near feet <b>{format(info.floor)}</b> · {MIN_CONTACT_IN} in target</li>
        <li>Near top <b>{format(info.top)}</b> · {MIN_CONTACT_IN} in target</li>
        <li>Narrowest wood <b>{format(info.wood)}</b> · {MIN_WOOD_IN} in target</li>
        {!asym && <li>{i.structure === 'crossed' ? 'Wood beyond cross-slot tip' : 'Wood around crossbar slots'} <b>{MIN_SLOT_WOOD_IN} in minimum</b></li>}
      </ul>}
      <CncGate d={d} t="leg" legIndex={active} symmetric={symmetric} />
      <LegVerify d={d} under={under} onResult={setLastVerify} />
      <Next d={d} to={asym ? 'placement' : i.structure === 'parallel' ? 'crossbar' : 'design'}
        label={asym ? 'Place the legs' : i.structure === 'parallel' ? 'Choose the crossbar' : 'Design the stool'}
        disabled={!allDrawn || !i.seat || !legsCnc || !verified} note={!i.seat ? 'Draw the seat first.' : !allDrawn ? 'Close each leg outline to continue.' : !legsCnc ? 'Make every leg CNC-able to continue.' : !verified ? 'Verify and confirm the legs to continue.' : undefined} />
    </section>
  );
}

export function LegSelectors({count, active, onSelect}: {count: number; active: number; onSelect: (index: number) => void}) {
  return <div className="d2-seg d2-leg-selectors" role="group" aria-label="Leg selection">
    {Array.from({length: count}, (_, index) => <button type="button" key={index} aria-pressed={active === index}
      onClick={() => onSelect(index)}>Leg {index + 1} <span aria-hidden="true">↗</span></button>)}
  </div>;
}
