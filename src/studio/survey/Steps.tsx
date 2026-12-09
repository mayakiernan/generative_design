/** Sketch setup: material and form, then the seat and the leg piece, each drawn in real inches. */
import {useMemo, useState} from 'react';
import {materialSheets, rectangularSheet, type MaterialSheet, estimatePanel, STOOL_STOCK, HEIGHT_MAX, HEIGHT_MIN, IN, maxRadius, seatShapePoints, type Inputs, type SeatShape, type SeatShapeKind, sheetsOf, THICKNESS, DEFAULT_FIT, bitOf, materialOf, methodOf, nearestThickness, asymmetricalLegs} from '../../stools2/engine';
import {speciesOf, WOOD_IDS, WOODS, type WoodId} from '../../stools2/materials';
import {BITS} from '../../stools2/cnc';
import {CncGate, CncSpots, useCnc, useLegsCnc} from './CncGate';
import {SheetPhotoCapture, SheetPhotoPreview} from '../stools/ui/SheetPhotos';
import {DrawPad} from './DrawPad';
import {LegVerify, legsVerified, VerifyMarks} from './LegVerify';
import type {VerifyResult} from '../../stools2/verify';
import {StructureIllustration} from './StructureIllustration';
import {completeStep, go, setInputs, stepHash, update, useRoute, type Design2} from './store';

function Num({label, value, onChange, step, min, max, unit, hint, onDraft, inline = false}: {label: string; value: number; onChange: (v: number) => void; step: number; min: number; max: number; unit: string; hint?: string; onDraft?: (value: number | null) => void; inline?: boolean}) {
  const [draft, setDraft] = useState<string | null>(null);
  const parse = (text: string) => {
    const trimmed = text.trim();
    if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(trimmed)) return null;
    const number = Number(trimmed);
    return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : null;
  };
  const commit = (text: string) => {
    setDraft(null);
    onDraft?.(null);
    const number = parse(text);
    if (number !== null) onChange(number);
  };

  return (
    <label className={inline ? "d2-field d2-sheet-dimension" : "d2-field"}>
      <span>{label}</span>
      <span className="d2-num">
        {!inline && <button type="button" aria-label={`Less ${label}`} onClick={() => onChange(Math.max(min, +(value - step).toFixed(3)))}>−</button>}
        <input type="text" inputMode="decimal" value={draft ?? String(value)}
          onChange={e => { setDraft(e.target.value); onDraft?.(parse(e.target.value)); }}
          onBlur={e => { if (draft !== null) commit(e.currentTarget.value); }}
          onKeyDown={e => {
            if (e.key === 'Enter') {
              e.preventDefault();
              e.currentTarget.blur();
            } else if (e.key === 'Escape') {
              setDraft(null);
              onDraft?.(null);
            }
          }} />
        {!inline && <button type="button" aria-label={`More ${label}`} onClick={() => onChange(Math.min(max, +(value + step).toFixed(3)))}>+</button>}
        <em>{unit}</em>
      </span>
      {hint && <small>{hint}</small>}
    </label>
  );
}

function SheetDimensions({width, length}: {width: number; length: number}) {
  const pixelsPerInch = 3;
  const w = width * pixelsPerInch, h = length * pixelsPerInch;
  const x = (380 - w) / 2;
  return (
    <svg className="d2-sheet-diagram" viewBox={`0 0 380 ${h + 50}`}
      role="img" aria-label={`Sheet width ${width} inches, length ${length} inches`}>
      <g transform={`translate(${x} 10)`}>
        <rect width={w} height={h} />
        <path d={`M0 ${h + 12}h${w}m-5 -4 5 4-5 4M5 ${h + 8}l-5 4 5 4 M${w + 12} 0v${h}m-4 -5 4 5 4-5M${w + 8} 5l4 -5 4 5`} />
        <text x={w / 2} y={h + 30} textAnchor="middle">{width} in</text>
        <text x={w + 19} y={h / 2} dominantBaseline="middle">{length} in</text>
      </g>
    </svg>
  );
}

export function MaterialStep({d}: {d: Design2}) {
  const [i, setPracticeInputs] = useState(d.inputs);
  const set = (patch: Partial<Inputs>) => setPracticeInputs(current => ({...current, ...patch}));
  const [capture, setCapture] = useState(false);
  const sheets = materialSheets(i);
  const [dimensionDraft, setDimensionDraft] = useState<{index: number; axis: number; value: number} | null>(null);
  const dimensions = sheets.map((sheet, index) => sheet.sheetIn.map((value, axis) =>
    dimensionDraft?.index === index && dimensionDraft.axis === axis ? dimensionDraft.value : value));
  const saveSheets = (edit: (sheets: MaterialSheet[]) => MaterialSheet[]) => setPracticeInputs(current => {
    const next = edit(materialSheets(current));
    const [sheetW, sheetH] = next[0].sheetIn;
    return {...current, sheetW, sheetH, sheets: next, extraSheets: next.slice(1).map(({sheetIn: [w, h]}) => ({w, h}))};
  });
  const mat = materialOf(i), method = methodOf(i);
  return (
    <section className="d2-step d2-material">
      <section className="d2-material-section d2-found-wood">
        <header>
          <h2>Found Wood</h2>
          <button type="button" className="d2-btn" aria-expanded={capture} onClick={() => setCapture(!capture)}>
            Measure wood via photo <span aria-hidden="true">↗</span>
          </button>
        </header>
        {capture && <div className="fp d2-material-capture">
          <SheetPhotoCapture materialCapture storageId={`stools-survey:${d.id}`} photos={d.materialPhotos ?? []}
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
        {sheets.map((sheet, index) => {
          const photo = d.materialPhotos?.find(item => item.id === sheet.photoId);
          return (
            <div key={sheet.photoId ?? index} className="d2-found-sheet">
              <div className="d2-found-sheet-row">
                <span aria-label={`Sheet ${index + 1}`}>{index + 1}.</span>
                {(['Width', 'Length'] as const).map((label, axis) => sheet.photoId
                  ? <div key={label} className="d2-sheet-dimension">{label} <span>{sheet.sheetIn[axis]} in</span></div>
                  : <Num key={label} inline onDraft={value => setDimensionDraft(value === null ? null : {index, axis, value})} label={label} value={sheet.sheetIn[axis]} step={1} min={8} max={96} unit="in" onChange={v => saveSheets(current =>
                      current.map((item, n) => n === index
                        ? rectangularSheet(axis === 0 ? v : item.sheetIn[0], axis === 1 ? v : item.sheetIn[1]) : item))} />)}
                {sheets.length > 1 && <button type="button" className="d2-btn" aria-label={`Remove sheet ${index + 1}`}
                  onClick={() => saveSheets(current => current.filter((_, n) => n !== index))}>×</button>}
              </div>
              <div className="d2-found-sheet-preview">
                {photo ? <SheetPhotoPreview storageId={`stools-survey:${d.id}`} photo={photo} /> : !sheet.photoId &&
                  <SheetDimensions width={dimensions[index][0]} length={dimensions[index][1]} />}
              </div>
            </div>
          );
        })}
        <button type="button" className="d2-btn d2-found-add" onClick={() => saveSheets(current => [...current, rectangularSheet(24, 48)])}>+ Add a sheet</button>
      </section>
      <section className="d2-material-section">
        <h2>Wood Variety</h2>
        <div className="d2-card d2-wood-fields">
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
          </label>}
          <div className="d2-field">
            <span>Thickness</span>
            <div className="d2-seg" role="group" aria-label="Thickness">
              {THICKNESS[mat].map(t => <button key={t.label} type="button" aria-pressed={nearestThickness(i)?.label === t.label} onClick={() => set({tMm: t.mm, fullSize: true})}>{t.label}</button>)}
            </div>
          </div>
          <Num label="Measured thickness" value={+i.tMm.toFixed(2)} onChange={v => set({tMm: v, fullSize: true})} step={0.05} min={3} max={32} unit={`mm (${(i.tMm / IN).toFixed(3)} in)`} />
        </div>
      </section>
      <section className="d2-material-section">
        <h2>Fabrication</h2>
        <div className="d2-card">
          <div className="d2-seg" role="group" aria-label="Fabrication">
            {(['laser', 'cnc'] as const).map(m => <button key={m} type="button" aria-pressed={method === m} onClick={() => set({method: m, fitMm: DEFAULT_FIT[m]})}>{m === 'laser' ? 'Laser cut' : 'CNC router'}</button>)}
          </div>
          {method === 'cnc' && <div className="d2-field">
              <span>Bit</span>
              <div className="d2-seg" role="group" aria-label="End mill">
                {BITS.map(b => <button key={b.label} type="button" aria-pressed={Math.abs(bitOf(i) - b.mm) < 0.01} onClick={() => set({bitMm: b.mm})}>{b.label} end mill</button>)}
              </div>
              {i.tMm + i.fitMm < bitOf(i) + 0.1 && <small className="d2-err">This stock's slots ({(i.tMm + i.fitMm).toFixed(1)} mm) are narrower than the bit. Choose a smaller bit.</small>}
            </div>}
          <details className="d2-more">
            <summary>{method === 'laser' ? 'Laser settings' : 'Fit'}</summary>
            {method === 'laser' && <Num label="Kerf" value={i.kerfMm} onChange={v => set({kerfMm: v})} step={0.05} min={0} max={0.6} unit="mm" hint="Width the beam burns away. Outlines are grown by half of it." />}
            <Num label="Fit" value={i.fitMm} onChange={v => set({fitMm: v})} step={0.05} min={-0.2} max={0.6} unit="mm" hint={method === 'laser' ? "Added to each slot's width. 0 is a tight press fit; cut the fit test strip on the Design step to tune it." : "Added to each slot's width. About 0.2 mm suits most router cuts; cut the fit test strip to tune it."} />
          </details>
        </div>
      </section>
      <Next d={d} to="form" label="Choose the style" />
    </section>
  );
}

export function FormStep({d}: {d: Design2}) {
  const i = d.inputs, set = (p: Partial<Inputs>) => setInputs(d.id, p);
  const choices = [
    {structure: 'crossed', label: 'Crossed stool', detail: 'Two leg panels diagonally fit together.'},
    {structure: 'parallel', label: 'Parallel-leg stool', detail: 'Two parallel panels, side by side. Add\u00a0a connecting bar if needed.'},
    {structure: 'asymmetrical', label: 'Asymmetrical stool', detail: 'Place each leg at the angle of your choosing.'},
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
                completeStep(d.id, 'form', 'seat');
              }}>{label} <span aria-hidden="true">↗</span></button>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}

export function Next({d, to, label, disabled, note, complete = true}: {d: Design2; to: Design2['step']; label: string; disabled?: boolean; note?: string; complete?: boolean}) {
  const route = useRoute();
  return (
    <div className="d2-next">
      {note && <span className="d2-muted">{note}</span>}
      <button type="button" className="d2-btn d2-next-button" disabled={disabled} onClick={() => {
        if (complete) completeStep(d.id, route.page === 'design' ? route.step : d.step, to);
        else { update(d.id, () => ({step: to})); go(stepHash(d.id, to)); }
      }}>{label} <span aria-hidden="true">↗</span></button>
    </div>
  );
}

const SHAPES: {kind: SeatShapeKind; label: string; icon: string}[] = [
  {kind: 'circle', label: 'Circle', icon: 'M12 3a9 9 0 1 0 0.01 0Z'},
  {kind: 'square', label: 'Square', icon: 'M4 4h16v16H4Z'},
  {kind: 'rectangle', label: 'Rectangle', icon: 'M2 6h20v12H2Z'},
  {kind: 'triangle', label: 'Triangle', icon: 'M12 3 21.5 20h-19Z'},
];

export function ShapePresets({shape: sh, onChange, label, maxSize, maxDepth = maxSize, initialSize = 13, minSize = 6, stamp = null, onStamp, iconsOnly = false}: {
  shape?: SeatShape | null; onChange: (shape: SeatShape) => void; label: string;
  maxSize: number; maxDepth?: number; initialSize?: number; minSize?: number;
  iconsOnly?: boolean; stamp?: SeatShapeKind | 'free' | null; onStamp?: (kind: SeatShapeKind | 'free') => void;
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
    <div className={iconsOnly ? "d2-shapes d2-shapes-icons" : "d2-shapes"}>
      <span className="d2-shapes-label">{iconsOnly ? "Choose a seat shape" : "Start from a shape"}</span>
      <div className="d2-seg" role="group" aria-label={label}>
        {SHAPES.map(s => (
          <button key={s.kind} type="button" aria-label={iconsOnly ? s.label : undefined} aria-pressed={(stamp ?? sh?.kind) === s.kind} onClick={() => stamp !== null ? onStamp?.(s.kind) : pick(s.kind)}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d={s.icon} /></svg>{!iconsOnly && s.label}
          </button>
        ))}
        {stamp !== null && <button type="button" aria-pressed={stamp === 'free'} onClick={() => onStamp?.('free')}>Freehand loop</button>}
      </div>
      {stamp === null && sh && <>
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

export function SeatStep({d, showDemo = false}: {d: Design2; showDemo?: boolean}) {
  const i = d.inputs, half = Math.min(12, Math.max(8, Math.max(...sheetsOf(i).map(s => Math.min(s.w, s.h))) / 2));
  const cnc = useCnc(d, 'seat');
  return (
    <section className="d2-step d2-draw">
      <div className="d2-seat-picker-row" data-seat-tip="preset">
        <ShapePresets iconsOnly shape={d.seatShape} label="Seat shape" maxSize={Math.floor(half * 2 - 1)}
          onChange={seatShape => update(d.id, x => ({seatShape, seatDraft: [], inputs: {...x.inputs, seat: seatShapePoints(seatShape), seatHoles: []}}))} />
        <Next d={d} to="legs" label="Design the Legs" disabled={!i.seat || !!d.seatDraft?.length || (!!cnc && !cnc.ok)} note={d.seatDraft?.length ? 'Close the seat outline to continue.' : cnc && !cnc.ok ? 'Make the seat CNC-able to continue.' : undefined} />
      </div>
      <div className="d2-seat-shape-heading">Or design your own</div>
      <DrawPad hideZoom under={showDemo ? <g aria-hidden="true">
        <path className="d2-shape" fillRule="evenodd" d="M0 -6.4 C-4 -9.5 -9 -4 -5.2 -.3 C-7 1.1 -6.8 3 -5.8 4.5 C-7.5 8.4 -3.3 11 0 9.1 C3.3 11 7.5 8.4 5.8 4.5 C6.8 3 7 1.1 5.2 -.3 C9 -4 4 -9.5 0 -6.4 Z M0 -.12 L.38 .12 0 .63 -.38 .12 Z" />
        {[[-5.2, -.3], [5.2, -.3], [0, 9.1], [-5.8, 4.5], [5.8, 4.5]].map(([x, y]) =>
          <circle key={x + ',' + y} cx={x} cy={y} r=".17" className="d2-corner d2-handle" />)}
      </g> : <CncSpots d={d} t="seat" />} gridTitle="Draw the seat from above" value={i.seat} draft={d.seatDraft} holes={i.seatHoles} onChange={(seat, seatDraft, seatHoles) => update(d.id, x => ({seatDraft, seatShape: seat === x.inputs.seat ? x.seatShape : null, inputs: {...x.inputs, seat, seatHoles}}))} frame={{x0: -half, x1: half, y0: -half, y1: half}} symmetric={d.seatSymmetric} onSymmetric={s => update(d.id, () => ({seatSymmetric: s}))} emptyHint={d.seatSymmetric ? 'Draw half the seat; the other half is mirrored.' : 'Draw the seat outline with one or more strokes, then choose Close outline.'} />
      <CncGate d={d} t="seat" symmetric={d.seatSymmetric} />
    </section>
  );
}

export const DEFAULT_ASYMMETRICAL = {count: 3, identical: true, profiles: [], lines: []};

function LegDemoOutline({height, asymmetrical}: {height: number; asymmetrical: boolean}) {
  if (asymmetrical) return (
    <g transform={`scale(1 ${height / 16})`} aria-hidden="true">
      <path className="d2-shape" d="M-9 -13 Q-9 -14.9 -8.4 -15.1 Q-5.3 -16 0 -16 Q5.3 -16 8.4 -15.1 Q9 -14.9 9 -13 L2.2 -7.6 4.9 -6.4 7.8 -2.4 Q8.6 -1.5 7.6 0 H5.8 L1.8 -.5 Q.8 -.6 .18 -3.7 H-.18 Q-.8 -.6 -1.8 -.5 L-5.8 0 H-7.6 Q-8.6 -1.5 -7.8 -2.4 L-4.9 -6.4 -2.2 -7.6 Z" />
      <g className="d2-cnc-spots"><circle cx="-2.45" cy="-7.8" r=".38" /><circle cx="2.45" cy="-7.8" r=".38" /></g>
    </g>
  );
  const marks = [[-6.7, -10.3], [-5.7, -9.1], [-8, -3.2], [-6.8, -3.2],
    [6.7, -10.3], [5.7, -9.1], [8, -3.2], [6.8, -3.2]];
  return (
    <g transform={`scale(1 ${height / 16})`} aria-hidden="true">
      <path className="d2-shape" d="M0 -14.4
        C-1.9 -16 -4.3 -15.3 -4.3 -12.3 C-5.6 -12.6 -6.8 -11.6 -6.7 -10.3
        C-9.5 -11.5 -10.4 -8.1 -8.4 -7 C-8.8 -6.4 -8.7 -5.8 -8.3 -5.5
        C-9.1 -4.6 -9 -3.7 -8 -3.2 C-10 -1.5 -8.1 .1 -6.7 -.7
        C-5.3 -1.3 -5.8 -2.8 -6.8 -3.2 C-5.8 -4 -6 -5 -6.5 -5.5
        C-6.1 -5.9 -6 -6.6 -6.4 -7 C-5.5 -7.6 -5.3 -8.4 -5.7 -9.1
        C-4.6 -8.6 -3.5 -9.1 -3.2 -10.1 C-2.2 -9.4 -1 -9.4 0 -10.1
        C1 -9.4 2.2 -9.4 3.2 -10.1 C3.5 -9.1 4.6 -8.6 5.7 -9.1
        C5.3 -8.4 5.5 -7.6 6.4 -7 C6 -6.6 6.1 -5.9 6.5 -5.5
        C6 -5 5.8 -4 6.8 -3.2 C5.8 -2.8 5.3 -1.3 6.7 -.7
        C8.1 .1 10 -1.5 8 -3.2 C9 -3.7 9.1 -4.6 8.3 -5.5
        C8.7 -5.8 8.8 -6.4 8.4 -7 C10.4 -8.1 9.5 -11.5 6.7 -10.3
        C6.8 -11.6 5.6 -12.6 4.3 -12.3 C4.3 -15.3 1.9 -16 0 -14.4 Z" />
      <g className="d2-cnc-spots">{marks.map(([x, y]) => <circle key={`${x},${y}`} cx={x} cy={y} r=".38" />)}</g>
    </g>
  );
}

export function LegStep({d, showDemo = false}: {d: Design2; showDemo?: boolean}) {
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
  const allDrawn = asym
    ? legs.every(({profile}, n) => !!profile.outline && !(n && !setup.identical ? d.uniqueLegDrafts?.[n - 1] : d.legDraft)?.length)
    : !!info && !draft?.length;
  const legsCnc = useLegsCnc(d);
  const verified = legsVerified(d);
  const [lastVerify, setLastVerify] = useState<(VerifyResult | null)[] | null>(null);
  const goesToAssemble = !asym && i.structure !== 'parallel';
  const next = (
      <Next d={d} to={asym ? 'placement' : i.structure === 'parallel' ? 'crossbar' : 'design'}
        label={asym ? 'Place the legs' : i.structure === 'parallel' ? 'Choose the crossbar' : 'Assemble your Design'}
        disabled={!allDrawn || !i.seat || !legsCnc || !verified} note={!i.seat ? 'Draw the seat first.' : !allDrawn ? 'Close each leg outline to continue.' : !legsCnc ? 'Make every leg CNC-able to continue.' : !verified ? 'Verify and confirm the legs to continue.' : undefined} />
  );
  return (
    <section className="d2-step d2-draw">
      {goesToAssemble && next}
      <h2 className="d2-draw-section-heading">Design your stools legs</h2>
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
        <DrawPad key={active} hideZoom toolsBelow recoverOutline under={showDemo ? <LegDemoOutline height={under} asymmetrical={asym} /> : <><VerifyMarks last={lastVerify?.[active] ?? null} /><CncSpots d={d} t="leg" legIndex={active} /></>} value={profile.outline} draft={draft} holes={profile.holes} onChange={(leg, legDraft, legHoles) => {
          setLastVerify(null);
          update(d.id, x => {
            if (!active) return {legDraft, inputs: {...x.inputs, leg, legHoles}};
            const current = x.inputs.asymmetrical ?? DEFAULT_ASYMMETRICAL;
            const profiles = Array.from({length: Math.max(active, current.profiles.length)}, (_, n) =>
              n === active - 1 ? {outline: leg, holes: legHoles} : current.profiles[n] ?? {outline: null});
            const uniqueLegDrafts = [...x.uniqueLegDrafts ?? []];
            uniqueLegDrafts[active - 1] = legDraft;
            return {uniqueLegDrafts, inputs: {...x.inputs, asymmetrical: {...current, profiles}}};
          });
        }} frame={{x0: -12, x1: 12, y0: -0.75, y1: under + 0.75}} symmetric={symmetric} onSymmetric={value => update(d.id, x => {
          if (!active) return {legSymmetric: value};
          const uniqueLegSymmetry = [...x.uniqueLegSymmetry ?? []];
          uniqueLegSymmetry[active - 1] = value;
          return {uniqueLegSymmetry};
        })}
          guides={[{y: 0, label: 'floor', kind: 'floor'}, {y: under, label: 'Top of legs', kind: 'seat'}]}
          emptyHint={symmetric ? 'Draw half the piece, from the centre line round to the centre line.' : 'Draw one or more strokes, then choose Close outline.'} />
      </div>
      {showDemo ? <div className="d2-cnc d2-cnc-bad">
        <b>Not CNC-able yet, circled spots are too narrow.</b>
        <button className="d2-btn d2-btn-go" type="button" disabled>Make CNC-able</button>
      </div> : <CncGate d={d} t="leg" legIndex={active} symmetric={symmetric} />}
      <LegVerify d={d} under={under} onResult={setLastVerify} />
      {!goesToAssemble && next}
    </section>
  );
}

export function LegSelectors({count, active, onSelect}: {count: number; active: number; onSelect: (index: number) => void}) {
  return <div className="d2-seg d2-leg-selectors" role="group" aria-label="Leg selection">
    {Array.from({length: count}, (_, index) => <button type="button" key={index} aria-pressed={active === index}
      onClick={() => onSelect(index)}>Leg {index + 1} <span aria-hidden="true">↗</span></button>)}
  </div>;
}
