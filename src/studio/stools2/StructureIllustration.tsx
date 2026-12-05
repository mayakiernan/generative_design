import {useMemo, useState} from 'react';
import {build, DEFAULT_INPUTS, defaultLayout, seatShapePoints, type Pt, type Structure} from '../../stools2/engine';
import {View3D} from './View3D';

const CROSSED_PANEL: Pt[] = [
  [-6, 0], [-3.8, 0], [-3.1, 10.5], [3.1, 10.5],
  [3.8, 0], [6, 0], [5, 16.25], [-5, 16.25],
];

const PARALLEL_PANEL: Pt[] = [
  [-4.75, 0], [4.75, 0], [4.75, 12.5], [4.65, 13.45], [4.35, 14.35],
  [3.95, 15.1], [3.42, 15.76], [2.75, 16.25], [-2.75, 16.25],
  [-3.42, 15.76], [-3.95, 15.1], [-4.35, 14.35], [-4.65, 13.45], [-4.75, 12.5],
];

export function StructureIllustration({structure}: {structure: Structure}) {
  const [exploded, setExploded] = useState(true);
  const model = useMemo(() => {
    const input = {
      ...DEFAULT_INPUTS, structure,
      seat: seatShapePoints({kind: 'circle', size: 15.5, radius: 0}),
      leg: structure === 'crossed' ? CROSSED_PANEL : PARALLEL_PANEL,
    };
    const layout = {...defaultLayout(input), spread: 8, tabs: (structure === 'parallel' ? 1 : 2) as 1 | 2};
    return build(input, layout);
  }, [structure]);
  return (
    <div className="d2-assembly-preview">
      <div className="d2-assembly-model">
        <View3D b={model} outline exploded={exploded} label={`3D ${structure} stool. Drag to rotate.`} />
      </div>
      <button type="button" className="d2-link" onClick={() => setExploded(!exploded)}>
        {exploded ? 'Show assembled' : 'Show exploded'}
      </button>
    </div>
  );
}
