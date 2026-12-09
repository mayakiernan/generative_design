import {useState} from 'react';
import {connectorModeOf, defaultLayout, IN, seatShapePoints, selfCrosses, type Connector, type Pt, type SeatShape} from '../../stools2/engine';
import {mirroredIndices} from '../../stools2/outline';
import {CncGate, CncSpots, useCnc} from './CncGate';
import {DrawPad} from './DrawPad';
import {Next, ShapePresets} from './Steps';
import {setConnectorMode, update, type Design2} from './store';

import {PlacementPad} from './PlacementPad';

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

export function CrossbarStep({d}: {d: Design2}) {
  const layout = d.layout ?? defaultLayout(d.inputs);
  const connector = d.inputs.connector ?? {mode: 'automatic' as const};
  const modeSelected = connectorModeOf(d.inputs);
  const cnc = useCnc(d, 'crossbar');
  const [pendingCombination, setPendingCombination] = useState(false);
  const customReady = !!connector.line && !!connector.outline && !d.connectorDraft?.length;
  const change = (patch: Partial<Connector>, connectorDraft = d.connectorDraft, shape?: SeatShape | null) => update(d.id, current => ({
    connectorDraft,
    connectorShape: shape === undefined ? current.connectorShape : shape,
    inputs: {...current.inputs, connector: {...current.inputs.connector ?? {mode: 'automatic'}, ...patch}},
  }));
  const customSelected = modeSelected === 'custom';
  const legacyOutline = connector.outline && !mirroredIndices(connector.outline);
  const mirroredOutline = customSelected && legacyOutline && !connector.holes?.length && connector.outline ? mirrorRightSide(connector.outline) : null;
  const dimension = (outline: Pt[], axis: 0 | 1) => {
    const coords = outline.map(point => point[axis]);
    return coords.length ? Math.max(...coords) - Math.min(...coords) : 0;
  };
  const seat = d.inputs.seat ?? [];
  const seatSpan = dimension(seat, layout.turn ? 1 : 0) * layout.seatScale;
  const seatDepth = dimension(seat, layout.turn ? 0 : 1) * layout.seatScale;
  const stock = d.inputs.tMm / IN;
  const outline = connector.outline;
  const depth = dimension(outline ?? [], 1);
  const resize = (nextDepth: number, span?: number) => {
    if (!outline || depth <= 0 || nextDepth <= 0) return;
    const resizeLoop = (loop: Pt[]): Pt[] => loop.map(([x, y]) => [x, y * nextDepth / depth]);
    update(d.id, current => ({
      ...(nextDepth === depth ? {} : {
        connectorShape: null,
        inputs: {...current.inputs, connector: {...connector, outline: resizeLoop(outline), holes: connector.holes?.map(resizeLoop)}},
      }),
      ...(span === undefined ? {} : {layout: {...layout, spread: span - stock}}),
    }));
  };
  const maxSize = Math.max(9, Math.ceil(seatSpan), Math.ceil(seatDepth), Math.ceil(depth));
  const halfWidth = Math.max(5, maxSize / 2 + 1, ...(outline ?? []).map(([x]) => Math.abs(x) + 1));
  const halfDepth = Math.max(5, maxSize / 2 + 1, ...(outline ?? []).map(([, y]) => Math.abs(y) + 1));
  return (
    <section className="d2-step d2-connector-step">
      <div className="d2-toggles" role="group" aria-label="Crossbar type">
        {([
          ['automatic', 'Automatic crossbar'], ['none', 'No crossbar'], ['custom', 'Use my design'],
        ] as const).map(([mode, label]) => (
          <button type="button" key={mode} className="d2-toggle" aria-pressed={modeSelected === mode}
            onClick={() => setConnectorMode(d.id, mode)}>{label}</button>
        ))}
      </div>
      <div className="d2-connector-grid" inert={!customSelected}>
        <div className="d2-connector-box d2-placement-box">
          <h2>Crossbar placement</h2>
          <p>Draw a line on the leg. The line sets the angle and starting position. The tenons center on the legs when there’s room.</p>
          <PlacementPad outline={d.inputs.leg!} holes={d.inputs.legHoles} line={connector.line}
            label="Leg panel placement drawing" onChange={line => change({line})} />
        </div>
        <div className="d2-connector-box">
          <h2>Crossbar outline</h2>
          <p>Draw the face of the bar. Its span follows the leg spacing.</p>
          {mirroredOutline && !d.connectorDraft?.length && <button type="button" className="d2-btn" onClick={() => change({outline: mirroredOutline}, [])}>Mirror the right side</button>}
          <DrawPad under={<CncSpots d={d} t="crossbar" />} value={connector.outline ?? null} draft={d.connectorDraft} holes={connector.holes}
            onChange={(outline, draft, holes) => change({outline: outline ?? undefined, holes}, draft, outline === connector.outline ? undefined : null)}
            sideLabels={["Leg A side", "Leg B side"]}
            onPendingCombination={setPendingCombination}
            shapeTools={(stamp, onStamp) => <ShapePresets shape={d.connectorShape} label="Crossbar shape" maxSize={maxSize} initialSize={5} minSize={1.5}
              stamp={stamp} onStamp={onStamp} onChange={shape => change({outline: seatShapePoints(shape), holes: []}, [], shape)} />}
            frame={{x0: -halfWidth, x1: halfWidth, y0: -halfDepth, y1: halfDepth}} symmetric
            emptyHint="Sketch one half of the crossbar, then choose Close outline." />
          {customReady && !pendingCombination && depth > 0 && <>
            <label className="d2-slider">
              <span>Crossbar depth <b>{+depth.toFixed(2)} in</b></span>
              <input type="range" min={Math.min(1.5, depth)} max={maxSize} step="any" value={depth} onChange={e => resize(e.currentTarget.valueAsNumber)} />
            </label>
            <label className="d2-slider">
              <span>Crossbar span <b>{+(layout.spread + stock).toFixed(2)} in</b></span>
              <input type="range" min={Math.min(layout.spread + stock, 3 + stock)} max={Math.max(maxSize, layout.spread + stock)} step="any"
                value={layout.spread + stock} onChange={e => resize(depth, e.currentTarget.valueAsNumber)} />
            </label>
            <button type="button" className="d2-btn" disabled={seatSpan <= 2 * stock || seatDepth <= 0}
              onClick={() => resize(seatDepth, seatSpan)}>Match seat size</button>
          </>}
          {modeSelected === 'custom' && <CncGate d={d} t="crossbar" symmetric />}
        </div>
      </div>
      {modeSelected === 'custom' && customReady && !pendingCombination && <p className="d2-ok" role="status">Design will use your crossbar outline and placement line.</p>}
      <Next d={d} to="design" label="Assemble your Design"
        disabled={!d.inputs.seat || (modeSelected === 'custom' && (!customReady || pendingCombination || (!!cnc && !cnc.ok)))}
        note={modeSelected === 'custom' && pendingCombination ? 'Choose Connect to save the combined outline.' : modeSelected === 'custom' && !customReady ? 'Mark the placement line and close the crossbar outline.' : modeSelected === 'custom' && cnc && !cnc.ok ? 'Make the crossbar CNC-able to continue.' : undefined} />
    </section>
  );
}
