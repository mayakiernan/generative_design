import {asymmetricalLegs, connectorModeOf, drawSig, IN, type Inputs, type Issue, type Pt} from '../../stools2/engine';
import {mirroredIndices} from '../../stools2/outline';
import {verifyLeg} from '../../stools2/verify';
import {drawingIsCncAble, repairCncDrawing, repairFittedLeg} from './CncGate';
import type {Design2} from './store';

function drawings(d: Pick<Design2, 'inputs'>) {
  return d.inputs.structure === 'asymmetrical' && d.inputs.asymmetrical?.identical === false
    ? asymmetricalLegs(d.inputs).map(({profile}) => profile)
    : [{outline: d.inputs.leg, holes: d.inputs.legHoles}];
}

function carryDrawingEdits(inputs: Inputs, target: 'seat' | 'leg', outline: Pt[]) {
  const previous = drawSig(inputs[target]), next = drawSig(outline);
  inputs.adds = inputs.adds?.map(a => a.target === target && a.sig === previous ? {...a, sig: next} : a);
  inputs.protect = inputs.protect?.map(p => p.target === target && p.sig === previous ? {...p, sig: next} : p);
}

export function prepareSeat(d: Pick<Design2, 'inputs' | 'seatSymmetric'>): Partial<Design2> {
  const outline = d.inputs.seat;
  const fixed = outline && repairCncDrawing(d, 'seat', outline, d.inputs.seatHoles ?? [], d.seatSymmetric);
  if (!fixed) return {};
  const inputs = {...d.inputs};
  carryDrawingEdits(inputs, 'seat', fixed.outline);
  return {seatShape: null, inputs: {...inputs, seat: fixed.outline, seatHoles: fixed.holes}};
}

function withLegDrawing(inputs: Inputs, index: number, drawing: {outline: Pt[]; holes: Pt[][]}, bake = false): Inputs {
  const profiles = [...(inputs.asymmetrical?.profiles ?? [])];
  const current = index ? profiles[index - 1]?.outline : inputs.leg;
  const previous = drawSig(current ?? null), next = drawSig(drawing.outline);
  const shared = drawings({inputs}).some((leg, n) => n !== index && drawSig(leg.outline) === previous);
  const active = <T extends {target: string; sig: string}>(edit: T) => edit.target === 'leg' && edit.sig === previous;
  const adds = inputs.adds?.flatMap(edit => !active(edit) ? [edit]
    : [...(shared ? [edit] : []), ...(bake ? [] : [{...edit, sig: next}])]);
  const protect = inputs.protect?.flatMap(edit => !active(edit) ? [edit]
    : [...(shared ? [edit] : []), {...edit, sig: next}]);
  if (index && inputs.asymmetrical) {
    profiles[index - 1] = drawing;
    return {...inputs, adds, protect, asymmetrical: {...inputs.asymmetrical, profiles}};
  }
  return {...inputs, adds, protect, leg: drawing.outline, legHoles: drawing.holes};
}

export function* legPreparationCandidates(d: Pick<Design2, 'inputs' | 'legSymmetric' | 'uniqueLegSymmetry'>, index: number, allowContact: boolean) {
  const {inputs} = d;
  const profile = drawings(d)[index];
  if (!profile?.outline) return;
  const {outline, holes} = profile;
  const under = inputs.heightIn - inputs.tMm / IN;
  const symmetric = index ? d.uniqueLegSymmetry?.[index - 1] ?? true : d.legSymmetric;
  if (!drawingIsCncAble(d, 'leg', index)) {
    for (const {drawing, bake} of repairFittedLeg(inputs, index, symmetric)) {
      const candidate = withLegDrawing(inputs, index, drawing, bake);
      if (drawingIsCncAble({inputs: candidate}, 'leg', index)) yield candidate;
    }
  }
  if (allowContact) {
    const aligned = verifyLeg(outline, holes ?? [], under);
    if (!aligned?.changes.length) return;
    const candidate = withLegDrawing(inputs, index, aligned);
    if (drawingIsCncAble({inputs: candidate}, 'leg', index)) yield candidate;
  }
}

export function prepareCrossbar(d: Pick<Design2, 'inputs'>): Partial<Design2> {
  const connector = d.inputs.connector;
  if (connectorModeOf(d.inputs) !== 'custom' || !connector?.outline || !connector.line) return {};
  const holes = connector.holes ?? [];
  const fixed = repairCncDrawing(d, 'crossbar', connector.outline, holes, !!mirroredIndices(connector.outline));
  if (!fixed || fixed.holes.length !== holes.length) return {};
  return {connectorShape: null, inputs: {...d.inputs, connector: {...connector, ...fixed}}};
}

export function legCncFailures(d: Pick<Design2, 'inputs'>) {
  return drawings(d).flatMap((_, index) => drawingIsCncAble(d, 'leg', index) ? [] : [index]);
}

export function partCncIssues(d: Pick<Design2, 'inputs'>): Issue[] {
  const issues: Issue[] = [];
  if (!drawingIsCncAble(d, 'seat')) issues.push({
    level: 'error', editStep: 'seat', text: 'The seat still has spots too narrow for the CNC bit. Widen them in Seat.',
  });
  const multiple = drawings(d).length > 1;
  legCncFailures(d).forEach(index => {
    issues.push({
      level: 'error', editStep: 'legs', text: `${multiple ? `Leg ${index + 1}` : 'The leg outline'} still has spots too narrow for the CNC bit. Widen them in Legs.`,
    });
  });
  if (connectorModeOf(d.inputs) === 'custom' && !drawingIsCncAble(d, 'crossbar')) issues.push({
    level: 'error', editStep: 'crossbar', text: 'Widen the narrow gaps in the crossbar so the CNC bit can cut them.',
  });
  return issues;
}
