import {connectorModeOf, seatShapePoints, selfCrosses, type Connector, type Pt, type SeatShape} from '../../stools2/engine';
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
        <div className="d2-connector-box d2-placement-box">
          <h2>Crossbar placement</h2>
          <p>Draw a line on the leg. Its midpoint and angle position the crossbar on both panels.</p>
          <PlacementPad outline={d.inputs.leg!} holes={d.inputs.legHoles} line={connector.line}
            label="Leg panel placement drawing" onChange={line => change({line})} />
        </div>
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
