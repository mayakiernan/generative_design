import {defaultLayout, seatShapePoints, type Inputs, type Pt, type Structure} from '../../stools2/engine';
import type {Design2} from './store';

const styles: Structure[] = ['crossed', 'parallel', 'asymmetrical'];

function roundedSeat(radius: (angle: number) => number, depth = 1): Pt[] {
  return Array.from({length: 96}, (_, index) => {
    const angle = index * Math.PI / 48;
    const r = radius(angle);
    return [r * Math.cos(angle), r * Math.sin(angle) * depth];
  });
}

const themes: {name: string; seat: Pt[]; leg: Pt[]; sideLeg: Pt[]}[] = [
  {
    name: 'Wavy',
    seat: roundedSeat(a => 8 + .65 * Math.cos(6 * a)),
    leg: [[-5.75, 0], [-3.1, 0], [-2.5, 3], [0, 4.3], [2.5, 3], [3.1, 0], [5.75, 0],
      [6.15, 2.4], [5.8, 4.3], [5.15, 6.5], [5.9, 9], [6.05, 11], [5.4, 13.2], [5.1, 16.25],
      [-5.1, 16.25], [-5.4, 13.2], [-6.05, 11], [-5.9, 9], [-5.15, 6.5], [-5.8, 4.3], [-6.15, 2.4]],
    sideLeg: [[-2.35, 0], [2.35, 0], [2.6, 3], [2.25, 6], [2.65, 9], [2.3, 12], [2.4, 16.25],
      [-2.4, 16.25], [-2.3, 12], [-2.65, 9], [-2.25, 6], [-2.6, 3]],
  },
  {
    name: 'Organic',
    seat: roundedSeat(a => 8.4 + .45 * Math.cos(3 * a + .45) + .35 * Math.sin(2 * a), .91),
    leg: [[-6.3, 0], [-3.5, 0], [-2.2, 2.9], [1.1, 4.6], [3.4, 0], [6.2, 0], [6.5, 3.3],
      [6.15, 7.9], [5.6, 12], [4.4, 16.25], [-4.9, 16.25], [-5.7, 14], [-6.2, 10], [-6.55, 5.1]],
    sideLeg: [[-2.4, 0], [2.4, 0], [2.7, 3], [2.7, 7.2], [2.2, 12], [1.8, 16.25],
      [-2.25, 16.25], [-2.5, 13], [-2.65, 8], [-2.6, 3.6]],
  },
  {
    name: 'Chunky',
    seat: seatShapePoints({kind: 'square', size: 15, radius: .35}),
    leg: [[-6, 0], [-2.5, 0], [-2.5, 4.25], [2.5, 4.25], [2.5, 0], [6, 0],
      [6, 16.25], [-6, 16.25]],
    sideLeg: [[-2.5, 0], [2.5, 0], [2.5, 16.25], [-2.5, 16.25]],
  },
];

export function surveyExamples(stock: Inputs): Design2[] {
  return styles.flatMap(structure => themes.map(({name, seat, leg, sideLeg}) => {
    const asym = structure === 'asymmetrical';
    const inputs: Inputs = {...stock, structure, seat, leg: asym ? sideLeg : leg,
      ...(structure === 'parallel' && {connector: {mode: 'automatic', modeConfirmed: true}}),
      ...(asym && {asymmetrical: {
        count: 3, identical: false,
        profiles: [{outline: sideLeg.map(([x, y]) => [x * .92, y])}, {outline: sideLeg.map(([x, y]) => [-x * 1.04, y])}],
        lines: [[[-2, -4.4], [2, -4.4]], [[-5, -.2], [-3.4, 3.5]], [[3.1, 3.6], [5, .1]]],
      }}),
    };
    return {
      id: `surveyexample${structure}${name.toLowerCase()}`, name, created: 0, updated: 0, step: 'design',
      inputs, seatSymmetric: name !== 'Organic', legSymmetric: name !== 'Organic',
      layout: {...defaultLayout(inputs), ...(asym && {tabs: 1})}, agentLayout: null, chat: [], cost: 0,
    };
  }));
}
