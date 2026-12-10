import {useMemo, useState} from 'react';
import {build, DEFAULT_INPUTS, defaultLayout, seatShapePoints, type Inputs, type Pt, type Structure} from '../../stools2/engine';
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

export const ASYMMETRICAL_EXAMPLE: Inputs = {
  ...DEFAULT_INPUTS,
  structure: 'asymmetrical',
  seat: seatShapePoints({kind: 'rectangle', size: 12, depth: 10, radius: 2.5})
    .map(([x, y]): Pt => [x - 3, y]),
  leg: [
    [-3.4, 0], [3.94, 0], [3.94, 16.25], [-1.95, 16.25],
    [-2.65, 16.1], [-3.24, 15.72], [-3.7, 15.06], [-4.02, 14.1],
    [-4.21, 12.7], [-4.27, 10.9], [-4.22, 8.8], [-4.1, 6.6],
    [-3.97, 4.4], [-3.92, 2.6], [-3.87, 1.3], [-3.72, 0.48],
  ],
  asymmetrical: {
    count: 2, identical: false,
    profiles: [{outline: [
      [-5.5, 0], [-3.55, 0], [-3.23, 0.28], [-2.96, 0.85], [-2.66, 1.72],
      [-2.35, 2.81], [-1.94, 3.91], [-1.44, 4.79], [-0.89, 5.36], [-0.31, 5.62],
      [0.3, 5.59], [0.94, 5.29], [1.57, 4.68], [2.15, 3.79], [2.64, 2.68],
      [3.06, 1.55], [3.39, 0.65], [3.76, 0.16], [4.12, 0], [6, 0],
      [6.18, 0.78], [6.16, 2.25], [5.91, 4.37], [5.56, 7.09], [5.2, 9.85],
      [4.84, 12.2], [4.39, 14.12], [3.96, 15.29], [3.43, 15.98], [2.93, 16.25],
      [-3.45, 16.25], [-4.03, 16.03], [-4.49, 15.53], [-4.85, 14.63],
      [-5.07, 13.14], [-5.17, 11.05], [-5.22, 8.5], [-5.4, 5.65], [-5.68, 2.55], [-5.72, 0.9],
    ]}],
    lines: [[[-5.6, 0], [-1.6, 0]], [[0, -2], [0, 2]]],
  },
};

export function StructureIllustration({structure, detail}: {structure: Structure; detail: string}) {
  const [exploded, setExploded] = useState(true);
  const model = useMemo(() => {
    const input: Inputs = structure === 'asymmetrical' ? ASYMMETRICAL_EXAMPLE : {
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
      <details className="d2-style-info">
        <summary>More info</summary>
        <p>{detail}</p>
        <button type="button" className="d2-link" onClick={() => setExploded(!exploded)}>
          {exploded ? 'Show assembled' : 'Show exploded'}
        </button>
      </details>
    </div>
  );
}
