import {useRef, useState, type PointerEvent} from 'react';
import {connectorModeOf, seatShapePoints, selfCrosses, type Connector, type Pt, type SeatShape} from '../../stools2/engine';
import {mirroredIndices} from '../../stools2/outline';
import {CncGate, CncSpots, useCnc} from './CncGate';
import {DrawPad} from './DrawPad';
import {Next, ShapePresets} from './Steps';
import {setConnectorMode, update, type Design2} from './store';

const length = (a: Pt, b: Pt) => Math.hypot(b[0] - a[0], b[1] - a[1]);

// Preserve the right-hand edge when converting an older, asymmetric sketch.
function mirrorRightSide(outline: Pt[]): Pt[] | null {
  const rightmost = outline.reduce((index, point, i) => point[0] > outline[index][0] ? i : index, 0);
  if (outline[rightmost][0] <= 0 || !outline.some(([x]) => x < 0)) return null;
  const n = outline.length;
  const half = [outline[rightmost]];
  for (const direction of [-1, 1]) {
    for (let i = rightmost; ; i = (i + direction + n) % n) {
      const [x, y] = outline[i], [nextX, nextY] = outline[(i + direction + n) % n];
      const point: Pt = nextX > 0 ? [nextX, nextY] : [0, y + (nextY - y) * x / (x - nextX)];
      if (direction < 0) half.unshift(point); else half.push(point);
      if (nextX <= 0) break;
    }
  }
  const mirrored: Pt[] = [...half, ...half.slice(1, -1).reverse().map(([x, y]): Pt => [-x, y])];
  return mirrored.length >= 3 && !selfCrosses(mirrored) ? mirrored : null;
}

function Placement({leg, holes = [], line, onChange}: {leg: Pt[]; holes?: Pt[][]; line?: [Pt, Pt]; onChange: (line?: [Pt, Pt]) => void}) {
  const anchor = useRef<{point: Pt; pointer: number} | null>(null);
  const [first, setFirst] = useState<Pt | null>(null);
  const [live, setLive] = useState<[Pt, Pt] | null>(null);
  const xs = leg.map(([x]) => x), ys = leg.map(([, y]) => y);
  const minX = Math.min(...xs) - 0.6, maxX = Math.max(...xs) + 0.6;
  const minY = Math.min(...ys) - 0.6, maxY = Math.max(...ys) + 0.6;
  const toPoint = (event: PointerEvent<SVGSVGElement>): Pt => {
    const inverse = event.currentTarget.getScreenCTM()?.inverse();
    const p = new DOMPoint(event.clientX, event.clientY).matrixTransform(inverse);
    return [Math.max(minX, Math.min(maxX, p.x)), Math.max(minY, Math.min(maxY, -p.y))];
  };
  const shown = live ?? line;
  return (
    <div className="d2-connector-box d2-placement-box">
      <h2>Crossbar placement</h2>
      <p>Draw a line on the leg. Its midpoint and angle position the crossbar on both panels.</p>
      <svg viewBox={`${minX} ${-maxY} ${maxX - minX} ${maxY - minY}`} aria-label="Leg panel placement drawing"
        onPointerDown={e => {
          if (!e.isPrimary || e.button !== 0) return;
          const next = toPoint(e);
          if (first) {
            if (length(first, next) >= 0.25) { onChange([first, next]); setFirst(null); }
            return;
          }
          anchor.current = {point: next, pointer: e.pointerId};
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={e => { if (anchor.current?.pointer === e.pointerId) setLive([anchor.current.point, toPoint(e)]); }}
        onPointerUp={e => {
          if (anchor.current?.pointer !== e.pointerId) return;
          const start = anchor.current.point, finish = toPoint(e);
          if (length(start, finish) >= 0.25) onChange([start, finish]); else setFirst(start);
          anchor.current = null;
          setLive(null);
        }}
        onPointerCancel={() => { anchor.current = null; setLive(null); }}>
        <path className="d2-connector-leg" fillRule="evenodd" d={[leg, ...holes].map(loop => `M${loop.map(([x, y]) => `${x} ${-y}`).join('L')}Z`).join(' ')} />
        {shown && <line className="d2-connector-mark" x1={shown[0][0]} y1={-shown[0][1]} x2={shown[1][0]} y2={-shown[1][1]} />}
        {first && <circle className="d2-connector-point" cx={first[0]} cy={-first[1]} r={0.18} />}
      </svg>
      <button type="button" className="d2-link" disabled={!line && !first} onClick={() => { onChange(undefined); setFirst(null); }}>Clear placement line</button>
    </div>
  );
}

export function CrossbarStep({d}: {d: Design2}) {
  const connector = d.inputs.connector ?? {mode: 'automatic' as const};
  const modeSelected = connectorModeOf(d.inputs);
  const cnc = useCnc(d, 'crossbar');
  const customReady = !!connector.line && !!connector.outline && !d.connectorDraft?.length;
  const change = (patch: Partial<Connector>, connectorDraft = d.connectorDraft, shape?: SeatShape | null) => update(d.id, current => ({
    connectorDraft,
    connectorShape: shape === undefined ? current.connectorShape : shape,
    inputs: {...current.inputs, connector: {...current.inputs.connector ?? {mode: 'automatic'}, ...patch}},

  }));
  const customSelected = modeSelected === 'custom';
  const legacyOutline = connector.outline && !mirroredIndices(connector.outline);
  const mirroredOutline = customSelected && legacyOutline && !connector.holes?.length && connector.outline ? mirrorRightSide(connector.outline) : null;
  const halfWidth = Math.max(5, (d.layout?.spread ?? 9) / 2 + 1);
  return (
    <section className="d2-step d2-connector-step">
      <div className="d2-connector-grid" inert={!customSelected}>
        <Placement leg={d.inputs.leg!} holes={d.inputs.legHoles} line={connector.line} onChange={line => change({line})} />
        <div className="d2-connector-box">
          <h2>Crossbar outline</h2>
          <p>Draw the face of the bar, Its width adjusts to span the legs. The ends need room for the tenons.</p>
          <ShapePresets shape={d.connectorShape} label="Crossbar shape" maxSize={9} maxDepth={9} initialSize={5} minSize={1.5}
            onChange={shape => change({outline: seatShapePoints(shape), holes: []}, [], shape)} />
          {mirroredOutline && !d.connectorDraft?.length && <button type="button" className="d2-btn" onClick={() => change({outline: mirroredOutline}, [])}>Mirror the right side</button>}
          <DrawPad under={<CncSpots d={d} t="crossbar" />} value={connector.outline ?? null} draft={d.connectorDraft} holes={connector.holes}
            onChange={(outline, draft, holes) => change({outline: outline ?? undefined, holes}, draft, outline === connector.outline ? undefined : null)}
            frame={{x0: -halfWidth, x1: halfWidth, y0: -5, y1: 5}} symmetric
            emptyHint="Sketch one half of the crossbar, then choose Close outline." />
          {modeSelected === 'custom' && <CncGate d={d} t="crossbar" symmetric />}
        </div>
      </div>
      <div className="d2-toggles" role="group" aria-label="Crossbar type">
        {([
          ['automatic', 'Automatic crossbar'], ['none', 'No crossbar'], ['custom', 'Use my design'],
        ] as const).map(([mode, label]) => (
          <button type="button" key={mode} className="d2-toggle" aria-pressed={modeSelected === mode}
            onClick={() => setConnectorMode(d.id, mode)}>{label}</button>
        ))}
      </div>
      {modeSelected === 'custom' && customReady && <p className="d2-ok" role="status">Design will use your crossbar outline and placement line.</p>}
      <Next d={d} to="design" label="Design the stool"
        disabled={!d.inputs.seat || (modeSelected === 'custom' && (!customReady || (!!cnc && !cnc.ok)))}
        note={modeSelected === 'custom' && !customReady ? 'Mark the placement line and close the crossbar outline.' : modeSelected === 'custom' && cnc && !cnc.ok ? 'Make the crossbar CNC-able to continue.' : undefined} />
    </section>
  );
}
