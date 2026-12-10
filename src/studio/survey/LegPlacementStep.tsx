import {useState} from 'react';
import {asymmetricalLegs} from '../../stools2/engine';
import {PlacementPad} from './PlacementPad';
import {CanvasAdvance, DEFAULT_ASYMMETRICAL, LegSelectors, Next} from './Steps';
import {setInputs, type Design2} from './store';

export function LegPlacementStep({d}: {d: Design2}) {
  const [selected, select] = useState(0);
  const legs = asymmetricalLegs(d.inputs);
  const active = Math.min(selected, legs.length - 1);
  if (!d.inputs.seat || legs.some(leg => !leg.profile.outline)) {
    return <p className="d2-warn">Finish the seat and each leg outline before placing the legs.</p>;
  }
  const unplaced = legs.findIndex((leg, index) => index > active && !leg.line);
  const nextLeg = unplaced < 0 ? legs.findIndex(leg => !leg.line) : unplaced;
  const setup = d.inputs.asymmetrical ?? DEFAULT_ASYMMETRICAL;
  return (
    <section className="d2-step d2-draw">
      <div className="d2-leg-drawing">
        <LegSelectors count={legs.length} active={active} completed={legs.map(leg => !!leg.line)} onSelect={select} />
        <div className="d2-connector-box d2-placement-box">
          <p>Draw a line on the seat for Leg {active + 1}. Its midpoint sets the position and its direction sets the angle.</p>
          <div className="d2-placement-canvas">
            <PlacementPad key={active} outline={d.inputs.seat} holes={d.inputs.seatHoles} label="Leg placement on the seat, seen from above"
              line={legs[active].line ?? undefined} onChange={line => {
                const lines = Array.from({length: Math.max(setup.lines.length, legs.length)}, (_, index) =>
                  index === active ? line ?? null : setup.lines[index] ?? null);
                setInputs(d.id, {asymmetrical: {...setup, lines}});
              }}>
              {legs.map(({line}, index) => line && index !== active && (
                <line key={index} className="d2-connector-mark d2-other-leg-mark" x1={line[0][0]} y1={-line[0][1]}
                  x2={line[1][0]} y2={-line[1][1]}><title>{`Leg ${index + 1}`}</title></line>
              ))}
            </PlacementPad>
            {legs[active].line && (nextLeg >= 0
              ? <CanvasAdvance label="Place the next leg" onClick={() => select(nextLeg)} />
              : <Next d={d} to="design" canvasLabel="Assemble stool" />)}
          </div>
        </div>
      </div>
    </section>
  );
}
