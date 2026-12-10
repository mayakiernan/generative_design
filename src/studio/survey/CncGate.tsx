/** Drawing CNC checks, automatic repair, and markers for parts being edited after Assemble. */
import {useMemo} from 'react';
import {area, closing, components, difference, holes as openings, intersect, mirror, offset, region, union, type Region} from '../../flatpack/region';
import {checkCnc, circle, fixCnc, IN_MM, rectMm, toPad} from '../../stools2/cnc';
import {asymmetricalLegs, bitOf, convexHull, drawnRegion, drawSig, IN, legPt, methodOf, prepareLegBlank, type Inputs, type Pt} from '../../stools2/engine';
import type {Design2} from './store';

export function drawingIsCncAble(d: Pick<Design2, 'inputs'>, t: CncTarget, legIndex = 0) {
  const profile = cncProfile(d.inputs, t, legIndex);
  return !profile || checkCnc(profile.region, bitOf(d.inputs)).ok;
}

export type CncTarget = 'seat' | 'leg' | 'crossbar';

const toRegion = (o: Pt[], holes: Pt[][]): Region => region([o, ...holes].map(l => l.map(([x, y]) => [x * IN_MM, y * IN_MM] as [number, number])));

function fittedLeg(inputs: Inputs, index: number) {
  const asym = inputs.structure === 'asymmetrical';
  const profile = asym ? asymmetricalLegs(inputs)[index]?.profile : {outline: inputs.leg, holes: inputs.legHoles};
  const under = inputs.heightIn * IN - inputs.tMm;
  const blank = profile && prepareLegBlank(inputs, profile, under, 1, asym || !!inputs.fullSize);
  if (!blank || !profile?.outline) return null;
  const {tf, additions} = blank;
  const toDrawing = ([x, y]: Pt): Pt => [x / tf.xScale, y / tf.scale + tf.lo];
  return {outline: profile.outline, holes: profile.holes ?? [], region: additions.region, toDrawing, tf};
}

function cncProfile(inputs: Inputs, target: CncTarget, index: number) {
  if (methodOf(inputs) !== 'cnc') return null;
  if (target === 'leg') return fittedLeg(inputs, index);
  const outline = target === 'seat' ? inputs.seat : inputs.connector?.outline;
  const holes = (target === 'seat' ? inputs.seatHoles : inputs.connector?.holes) ?? [];
  return outline && outline.length >= 3 ? {region: toRegion(outline, holes), toDrawing: (p: Pt) => p} : null;
}

/** Start with tool-sized edits and then try broader changes around the remaining notches. */
export function* repairFittedLeg(inputs: Inputs, index: number, symmetric: boolean) {
  const profile = methodOf(inputs) === 'cnc' && fittedLeg(inputs, index);
  if (!profile) return;
  const bit = bitOf(inputs), before = profile.region;
  const check = checkCnc(before, bit);
  if (check.ok) return;
  const sig = drawSig(profile.outline);
  const boxes = (inputs.protect ?? []).filter(p => p.target === 'leg' && p.sig === sig).map(({box}) => {
    const a = legPt(profile.tf, [box[0], box[1]]), b = legPt(profile.tf, [box[2], box[3]]);
    return rectMm([a[0], a[1], b[0], b[1]], 1);
  });
  const raw = drawnRegion(profile.outline, IN, profile.holes);
  if (!raw) return;
  const holeRegions = openings(before).map(loop => [loop]);
  const blocked = [...holeRegions, ...boxes];
  const toDrawing = (r: Region) => r.map(loop => loop.map(profile.toDrawing));
  const cut = fixCnc(before, bit, boxes);
  const small = [0.5, 0.55, 0.65].map(factor => union(before, difference(closing(before, bit * factor), before, ...blocked)));
  if (cut) small.push(cut.region);

  function* broaderRepairs() {
    const notches = check.spots.filter(spot => spot.kind !== 'hole');
    const holeSpots = check.spots.filter(spot => spot.kind === 'hole');
    const narrowHoles = holeRegions.filter(hole => holeSpots.some(({at: [x, y]}) => area(intersect(hole, circle(x, y, bit / 2))) > 0));
    for (const extra of [0.1, 0.25, 0.4, 0.6]) {
      if (!narrowHoles.length) break;
      const cutout = difference(union(...narrowHoles.map(hole => offset(hole, extra * bit, 'Round'))), ...boxes);
      const widened = difference(before, cutout);
      yield fixCnc(widened, bit, boxes)?.region ?? widened;
    }
    if (!notches.length) return;
    for (const size of [0.8, 1, 1.5, 2.25, 3.5, 5, 8]) {
      const local = notches.map(({at: [x, y]}) => circle(x, y, Math.max(2, size * 2) * bit));
      const patches = difference(closing(before, size * bit), before, ...blocked);
      const fill = intersect(patches, union(...local));
      const filled = union(before, fill);
      if (area(fill) > 0.01) {
        yield filled;
        const widened = fixCnc(filled, bit, boxes);
        if (widened) yield widened.region;
      }
      // A pointed notch can leave the same pinched tip after rounding. Bridge it
      // using the nearby edge of the leg, within the current search radius.
      const bridges = local.map(window => region([convexHull(intersect(before, window).flat())]));
      yield union(before, difference(union(...bridges), before, ...blocked));
    }
  }
  const edits = (result: Region) => {
    const add = difference(result, before), remove = difference(before, result);
    return symmetric
      ? {add: difference(union(add, mirror(add, 'x', 0)), ...holeRegions), remove: union(remove, mirror(remove, 'x', 0))}
      : {add, remove};
  };
  const sizeOf = ({add, remove}: ReturnType<typeof edits>) => area(add) + area(remove);
  function* candidates() {
    yield* small.map(edits).sort((a, b) => sizeOf(a) - sizeOf(b));
    for (const variant of broaderRepairs()) yield edits(variant);
  }
  const seen = new Set<string>();
  for (const {add, remove} of candidates()) {
    if (area(add) + area(remove) < 0.01) continue;
    if (boxes.some(box => area(intersect(box, union(add, remove))) > 0.01)) continue;
    const result = difference(union(before, add), remove);
    if (components(result).length !== 1 || openings(result).length !== profile.holes.length ||
        !checkCnc(result, bit).ok) continue;
    const edited = toPad(difference(union(raw, toDrawing(add)), toDrawing(remove)));
    const baked = toPad(toDrawing(result));
    for (const {drawing, bake} of [{drawing: edited, bake: false}, {drawing: baked, bake: true}]) {
      if (!drawing || drawing.holes.length !== profile.holes.length) continue;
      const key = JSON.stringify([bake, drawSig(drawing.outline), drawing.holes.map(drawSig)]);
      if (seen.has(key)) continue;
      seen.add(key);
      yield {drawing, bake};
    }
  }
}

export function repairCncDrawing(d: Pick<Design2, 'inputs'>, t: Exclude<CncTarget, 'leg'>, outline: Pt[], holes: Pt[][], symmetric: boolean) {
  if (methodOf(d.inputs) !== 'cnc') return null;
  const bit = bitOf(d.inputs);
  const before = toRegion(outline, holes);
  if (checkCnc(before, bit).ok) return null;
  const sig = drawSig(outline);
  const boxes = t === 'crossbar' ? [] : (d.inputs.protect ?? []).filter(p => p.target === t && p.sig === sig).map(p => rectMm(p.box));
  let out = fixCnc(before, bit, boxes);
  if (out && symmetric) {
    // Keep it symmetric: keep only what both halves agree on (the fix mostly removes material).
    const sym = intersect(out.region, mirror(out.region, 'x', 0));
    if (checkCnc(sym, bit).ok) out = {region: sym, changed: out.changed};
  }
  if (!out && t === 'seat') {
    // The normal repair removes material to open a gap. Some very narrow notches
    // can instead be closed with a much smaller edit to the seat outline.
    for (const extra of [0, 0.25, 0.5, 1]) {
      const radius = bit / 2 + extra;
      const closed = offset(offset(before, radius, 'Round'), -radius, 'Round');
      const patch = difference(closed, before, ...openings(before).map(hole => [hole]), ...boxes);
      if (area(patch) > area(before) * 0.025) continue;
      const filled = union(before, patch);
      if (checkCnc(filled, bit).ok || (out = fixCnc(filled, bit, boxes))) {
        out ??= {region: filled, changed: patch};
        break;
      }
    }
  }
  if (!out || components(out.region).length !== 1 || openings(out.region).length !== holes.length) return null;
  return toPad(out.region);
}

/** Red rings on the pad where the bit cannot cut (pad inches; the pad flips y itself, so draw at −y). */
export function CncSpots({d, t, legIndex = 0}: {d: Design2; t: CncTarget; legIndex?: number}) {
  const bit = bitOf(d.inputs);
  const markers = useMemo(() => {
    const profile = cncProfile(d.inputs, t, legIndex);
    return profile ? checkCnc(profile.region, bit).spots.map(s => profile.toDrawing(s.at)) : [];
  }, [d.inputs, t, legIndex, bit]);
  if (!markers.length) return null;
  return <g className="d2-cnc-spots" pointerEvents="none">{markers.map(([x, y], k) =>
    <circle key={k} cx={x / IN_MM} cy={-y / IN_MM} r={Math.max(0.35, bit / IN_MM * 1.5)} />)}</g>;
}
