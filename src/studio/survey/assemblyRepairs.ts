import {bounds, components, difference, holes, intersect, offset, rectRegion, union, type Region} from '../../flatpack/region';
import {checkCnc, circle, toPad} from '../../stools2/cnc';
import {
  asymmetricalLegs, bitOf, build, centroid, connectorModeOf, drawnRegion, drawSig, findStretcherPosition, flatEdges, IN, methodOf, MIN_SLOT_WOOD_IN, MIN_WOOD_IN, prepareDrawnPanel,
  type Addition, type Build, type Inputs, type Issue, type Layout, type LegLine, type Pt,
} from '../../stools2/engine';
import {nestParts} from '../../stools2/fab';
import {topWidening, widenLegTop} from './agent';
import {drawingIsCncAble} from './CncGate';
import {legCncFailures, legPreparationCandidates, prepareCrossbar, prepareSeat} from './partPreparation';
import type {AssemblyRepairNote, Design2} from './store';

const narrow = /^(Seat|Crossbar|Leg [^ ]+) narrows to ([\d.]+) in after cutting/;
export const legWidthIssue = (i: Issue) => i.level === 'error' && i.editStep === 'legs' && /^Leg /.test(i.text) && narrow.test(i.text);
const reach = /^The feet extend only ([\d.]+) in from the seat center/;
const overhang = /^The seat overhangs the feet by ([\d.]+) in/;
const stability = /^(The seat's middle is outside the feet|All the feet are in a line)|so it tips easily|tips if you sit on that edge/;
const topContact = /no usable seat tab position| in of seat contact|does not reach the seat|tabs would be too near/;
const floorContact = /flat contact at the floor| in of floor contact/;
const crossbarError = /mortise for Crossbar|around a crossbar slot|crossbar (is too short|is less than|passes through)|too narrow for a key|^Crossbar narrows to/;
const crossbarThickness = (i: Issue) => i.level === 'error' && i.editStep === 'crossbar' &&
  (/^Crossbar /.test(i.text) && (narrow.test(i.text) || clearance.test(i.text)) || /Each end of the custom crossbar needs a flat edge/.test(i.text));
const legJoin = /where they cross, so the cross is loose|two pieces are too close together/;
const clearance = /has ([\d.]+) in of (floor contact|seat contact|wood (?:around|beyond) [^.]+)/;

/** Recheck after drawing or placement edits. Recheck when the attachment switches between flush and keyed. */
export function assemblyRepairKey(d: Design2): string {
  const {inputs: i} = d;
  return JSON.stringify([
    9, d.layout?.tusk ?? false, d.layout?.spread, d.layout?.slide, d.layout?.turn, d.layout?.flip, i.structure, drawSig(i.seat), i.seatHoles?.map(drawSig), drawSig(i.leg), i.legHoles?.map(drawSig),
    i.asymmetrical?.count, i.asymmetrical?.identical, i.asymmetrical?.lines,
    i.asymmetrical?.profiles.map(p => [drawSig(p.outline), p.holes?.map(drawSig)]),
    i.connector, i.heightIn, i.tMm, i.fitMm, i.method, i.bitMm, i.protect, d.legSymmetric, d.uniqueLegSymmetry, d.locks,
    i.sheetW, i.sheetH, i.extraSheets, i.sheets?.map(({sheetIn, sheetOutline, sheetInsetIn, sheetKeepOut}) => [sheetIn, sheetOutline, sheetInsetIn, sheetKeepOut]),
  ]);
}

function issueScore(issue: Issue): [string, number] {
  const width = narrow.exec(issue.text);
  if (width) return [`${width[1]} width`, -Number(width[2])];
  const contact = clearance.exec(issue.text);
  if (contact) return [issue.text.slice(0, contact.index) + contact[2], -Number(contact[1])];
  const margin = reach.exec(issue.text);
  if (margin) return ['foot reach', -Number(margin[1])];
  if (/outside the feet|All the feet are in a line/.test(issue.text)) return ['foot reach', Infinity];
  const over = overhang.exec(issue.text);
  if (over) return ['seat overhang', Number(over[1])];
  return [issue.text, 0];
}

function noNewOrWorseIssues(before: Issue[], after: Issue[]) {
  const remaining = before.map(issueScore);
  return after.every(issue => {
    const [key, value] = issueScore(issue);
    const index = remaining.findIndex(([oldKey, oldValue]) => key === oldKey && value <= oldValue);
    if (index === -1) return false;
    remaining.splice(index, 1);
    return true;
  });
}

type RepairDesign = Pick<Design2, 'inputs' | 'legSymmetric' | 'uniqueLegSymmetry' | 'locks' | 'connectorShape' | 'crossbarBeforeRepair'> & Partial<Pick<Design2, 'seatSymmetric'>>;

function* localWidenings(d: RepairDesign, b: Build, layout: Layout, taper?: 'local' | 'long' | 'feet') {
  const i = d.inputs;
  const profiles = i.structure === 'asymmetrical' ? asymmetricalLegs(i) : [];
  const seen = new Set<string>();
  for (const part of b.parts) {
    if (part.role !== 'leg' && (taper || part.role !== 'seat')) continue;
    const seat = part.role === 'seat';
    if (d.locks?.includes(seat ? 'seatShape' : 'legShape')) continue;
    const profile = profiles[Number(part.name.slice('Leg '.length)) - 1]?.profile;
    const sig = drawSig(seat ? i.seat : profile ? profile.outline : i.leg);
    const tf = profile ? prepareDrawnPanel(profile.outline, b.heightMm - b.t, 1, profile.holes)?.tf : b.legTf;
    if (!sig || (!seat && !tf)) continue;
    const profileIndex = i.asymmetrical?.identical === false && profile ? Number(part.name.slice(4)) - 1 : 0;
    const symmetric = seat ? d.seatSymmetric : profileIndex ? d.uniqueLegSymmetry?.[profileIndex - 1] ?? true : d.legSymmetric;
    const issues = b.issues.filter(issue => issue.text.startsWith(part.name + ' ') && (!taper || legWidthIssue(issue)));
    if (taper === 'feet' && part.role !== 'leg') continue;
    const points: Pt[] = issues.flatMap(issue =>
      issue.location?.part === part.id && (narrow.test(issue.text) || clearance.test(issue.text)) ? [issue.location.point] : []);
    if (taper === 'feet') points.length = 0;
    if (!seat && (taper === 'feet' || issues.some(issue => floorContact.test(issue.text)))) {
      const edges = flatEdges(part.body, 0);
      const short = edges.filter(([a, z]) => z - a < MIN_WOOD_IN * IN);
      for (const [a, z] of short.length ? short : edges) points.push([(a + z) / 2, 0]);
    }
    if (!seat && issues.some(issue => topContact.test(issue.text))) {
      for (const [a, z] of flatEdges(part.body, b.heightMm - b.t)) points.push([(a + z) / 2, b.heightMm - b.t]);
    }
    for (const [u, z] of points) {
      const x = part.frame ? (u - part.frame.shift) * (part.frame.mirror ? -1 : 1) : u;
      const at: Pt = seat ? [x / (IN * layout.seatScale), z / (IN * layout.seatScale)]
        : [x / (IN * tf!.xScale), (z / tf!.scale + tf!.lo) / IN];
      if (!seat && z === 0) at[0] = Math.round(at[0] * 20) / 20;
      if (symmetric) at[0] = Math.abs(at[0]);
      const key = `${sig}:${at.map(n => n.toFixed(1)).join(',')}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const deficit = issues.reduce((max, issue) => Math.max(max, MIN_WOOD_IN - Number(narrow.exec(issue.text)?.[2] ?? MIN_WOOD_IN)), 0);
      const amounts = taper === 'feet' ? [0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 1]
        : taper ? [...new Set([deficit / 2 + 0.03, deficit * 0.7 + 0.03, deficit + 0.05, 1.25].filter(amount => amount > 0 && amount <= 1.25))]
        : z === 0 ? [0.0625, 0.125, 0.25, 0.375, 0.5] : [0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 1, 1.25];
      const target = seat ? 'seat' : 'leg';
      const centers: Pt[] = symmetric && at[0] > 0.1 ? [at, [-at[0], at[1]]] : [at];
      const protectedBoxes = (i.protect ?? []).filter(p => p.target === target && p.sig === sig);
      const radii = (taper === 'feet' ? [1.25, 2, 2.75] : taper === 'long' ? [3.5, 5, 6.5, 2.5] : taper ? [1.5, 2.5, 3.5, 5] : [1.25, 2, 2.75]).filter(r => !centers.every(([x, y]) =>
        protectedBoxes.some(({box: [a, b, c, d]}) =>
          Math.min(a, c) <= x - r && Math.max(a, c) >= x + r && Math.min(b, d) <= y - r && Math.max(b, d) >= y + r)));
      for (const amount of amounts) {
        for (const r of radii) {
          const changes: Addition[] = centers.map(at => ({target, kind: 'thicken', at, r, amount, sig, source: 'survey-assembly', ...(taper && {taper: true})}));
          yield [...(i.adds ?? []), ...changes];
        }
      }
    }
  }
}

/** Use where the feet actually touch down, since a curved leg can end well away from its drawing center. */
function* centerFootprint(layout: Layout, b: Build) {
  if (!b.feet.length) return;
  const center = centroid(b.seat);
  const support = bounds(b.feet);
  const desired = center.map((point, axis) => {
    // Keep the existing position when the center already has enough room to either side.
    const inset = Math.min(1.51 * IN, (support.hi[axis] - support.lo[axis]) / 2);
    const offset = point - Math.max(support.lo[axis] + inset, Math.min(support.hi[axis] - inset, point));
    return Math.max(-3, Math.min(3, offset / IN));
  });
  if (Math.hypot(...desired) < 0.001) return;
  for (const extra of [0, 0.0625, 0.125]) {
    const delta = desired.map(v => v + Math.sign(v) * extra);
    const offsets = [delta, ...delta.map((v, axis) => axis ? [0, v] : [v, 0])];
    for (const [dx, dy] of offsets) {
      if (!dx && !dy) continue;
      if (layout.arrangement === 'parallel') {
        yield layout.turn ? {...layout, slide: layout.slide + dx, cy: layout.cy + dy}
          : {...layout, cx: layout.cx + dx, slide: layout.slide + dy};
      } else yield {...layout, cx: layout.cx + dx, cy: layout.cy + dy};
    }
  }
}

function* layoutRepairs(d: RepairDesign, layout: Layout, current: Build, unplaced: readonly number[]) {
  const inputs = d.inputs;
  const needs = (pattern: RegExp) => current.issues.some(issue => pattern.test(issue.text));
  const tabs = needs(topContact), stance = needs(stability) || needs(legJoin);
  const spacingLocked = d.locks?.includes('spacing');
  const center = centroid(current.seat).map(n => n / IN) as Pt;
  if (tabs && layout.tabs !== 1) yield {...layout, tabs: 1 as const};
  if (!spacingLocked && inputs.structure !== 'asymmetrical' && (tabs || stance)) {
    if (current.issues.some(issue => issueScore(issue)[0] === 'foot reach')) yield* centerFootprint(layout, current);
    for (const step of [0.25, 0.5, 0.75, 1, 1.5]) {
      const towards = (from: number, to: number) => from + Math.sign(to - from) * Math.min(step, Math.abs(to - from));
      yield {...layout, cx: towards(layout.cx, center[0]), cy: towards(layout.cy, center[1]), slide: towards(layout.slide, 0)};
      if (inputs.structure === 'parallel') {
        yield {...layout, spread: layout.spread + step};
        if (tabs && layout.spread - step >= (inputs.tMm + 20) / IN) yield {...layout, spread: layout.spread - step};
      }
    }
  }
  if (!d.locks?.includes('seatSize') && (stance || tabs || unplaced.length)) {
    const {lo, hi} = bounds(current.seat);
    const minSpan = Math.min(hi[0] - lo[0], hi[1] - lo[1]) / IN;
    for (const factor of [0.975, 0.95, 0.925, 0.9]) {
      if ((stance || unplaced.length) && minSpan * factor >= 10 && layout.seatScale * factor >= 0.85) {
        yield {...layout, seatScale: layout.seatScale * factor};
      }
      if (tabs && layout.seatScale / factor <= 1.12) yield {...layout, seatScale: layout.seatScale / factor};
    }
  }
  if (!spacingLocked && inputs.structure === 'parallel' && unplaced.length) yield {...layout, turn: !layout.turn};
}

function* legPlacements(inp: Inputs, b: Build) {
  const setup = inp.asymmetrical;
  if (!setup || !setup.lines.some(Boolean)) return;
  const [cx, cy] = centroid(b.seat).map(n => n / IN);
  for (const distance of [0.25, 0.5, 0.75, 1]) {
    for (const direction of [1, -1]) {
      const lines = setup.lines.map(line => {
        if (!line) return line;
        const mx = (line[0][0] + line[1][0]) / 2 - cx;
        const my = (line[0][1] + line[1][1]) / 2 - cy;
        const norm = Math.hypot(mx, my);
        if (norm < distance) return line;
        return line.map(([x, y]): Pt => [x + mx * direction * distance / norm, y + my * direction * distance / norm]) as LegLine;
      });
      yield {...inp, asymmetrical: {...setup, lines}};
    }
  }
  const collision = b.issues.find(issue => /overlap|occupy the same place/.test(issue.text));
  const pair = collision?.text.match(/^Leg (\d+) and Leg (\d+)/);
  if (!pair) return;
  for (const distance of [0.25, 0.5, 0.75]) {
    for (const index of [Number(pair[2]) - 1, Number(pair[1]) - 1]) {
      const line = setup.lines[index];
      if (!line) continue;
      const angle = Math.atan2(line[1][1] - line[0][1], line[1][0] - line[0][0]);
      for (const sign of [1, -1]) {
        const lines = [...setup.lines];
        lines[index] = line.map(([x, y]): Pt => [
          x - Math.sin(angle) * distance * sign, y + Math.cos(angle) * distance * sign,
        ]) as LegLine;
        yield {...inp, asymmetrical: {...setup, lines}};
      }
    }
  }
}

const keyTooNarrow = /^The crossbar end at (Leg [AB]) is too narrow for a key/;

function* widenCustomCrossbarEnds(inp: Inputs, b: Build) {
  const connector = inp.connector;
  if (!connector?.outline) return;
  const sketch = drawnRegion(connector.outline, IN, connector.holes);
  const bar = b.parts.find(part => part.role === 'stretcher');
  if (!sketch || !bar) return;
  const {lo, hi} = bounds(sketch);
  const midY = (lo[1] + hi[1]) / 2;
  const ends = bounds(bar.drawn);
  const turned = bar.drawn.map(loop => loop.map(([x, y]): Pt => [y, x]));
  const needed = inp.tMm + 2 * MIN_SLOT_WOOD_IN * IN + Math.max(0, inp.fitMm);
  const pads = b.issues.flatMap(issue => {
    const match = keyTooNarrow.exec(issue.text);
    if (!match) return [];
    const left = match[1] === 'Leg A';
    const edge = flatEdges(turned, left ? ends.lo[0] : ends.hi[0])
      .sort(([a, z], [c, d]) => (d - c) - (z - a))[0];
    if (!edge) return [];
    return [{left, center: midY + (edge[0] + edge[1]) / 2}];
  });
  if (!pads.length) return;

  // Add only at the failing shoulders. Keep the center, span, placement line, and cutouts.
  for (const allowance of [0.08, 0.2, 0.35]) {
    const halfHeight = (needed + allowance * IN) / 2;
    for (const depth of [0.75, 1.25, 1.75]) {
      const inset = Math.min((hi[0] - lo[0]) / 4, depth * IN);
      const shoulders = pads.map(({left, center}) => rectRegion(
        left ? lo[0] : hi[0] - inset, center - halfHeight,
        left ? lo[0] + inset : hi[0], center + halfHeight,
      ));
      const extended = difference(union(sketch, ...shoulders), ...holes(sketch).map(hole => [hole]));
      if (components(extended).length !== 1) continue;
      const shape = toPad(extended);
      if (!shape || shape.holes.length !== (connector.holes?.length ?? 0)) continue;
      const candidate = {...inp, connector: {...connector, ...shape}};
      const repaired = prepareCrossbar({inputs: candidate}).inputs ?? candidate;
      if (drawingIsCncAble({inputs: repaired}, 'crossbar')) yield repaired;
    }
  }
}

/** Repair the point reported on the finished part, in the actual cut dimensions. */
function* thickenCustomCrossbar(inp: Inputs, b: Build) {
  const connector = inp.connector;
  const part = b.parts.find(p => p.role === 'stretcher');
  const frame = part?.connectorSketch;
  if (!connector?.outline) return;
  const points = b.issues.flatMap(i => i.location && i.location.part === part?.id && crossbarThickness(i)
    ? [i.location.point] : []);
  const needsShoulder = b.issues.some(i => /Each end of the custom crossbar needs a flat edge/.test(i.text));
  if (!points.length && !needsShoulder) return;
  const sketch = drawnRegion(connector.outline, IN, connector.holes);
  if (!sketch) return;
  const {xScale, xOffset, midY} = frame ?? {xScale: 1, xOffset: 0, midY: 0};
  const fitted = sketch.map(loop => loop.map(([x, y]): Pt => [x * xScale + xOffset, y - midY]));
  const {lo, hi} = bounds(fitted);
  const openings = holes(fitted).map(hole => [hole]);
  const finish = (expanded: Region) => {
    const joined = difference(union(fitted, expanded), ...openings);
    if (components(joined).length !== 1) return null;
    const shape = toPad(joined.map(loop => loop.map(([x, y]): Pt => [(x - xOffset) / xScale, y + midY])));
    if (!shape || shape.holes.length !== openings.length) return null;
    const next = {...inp, connector: {...connector, ...shape}};
    const prepared = prepareCrossbar({inputs: next}).inputs ?? next;
    return drawingIsCncAble({inputs: prepared}, 'crossbar') ? prepared : null;
  };
  for (const amount of points.length ? [0.0625, 0.125, 0.25, 0.375, 0.5, 0.75, 1] : []) {
    const grown = offset(fitted, amount * IN, 'Round');
    for (const radius of [1, 1.5, 2.25, 3]) {
      const local = points.map(([x, y]) => intersect(grown, circle(x, y, radius * IN, 40)));
      // The sketch is stretched to fit the gap between the legs. Keep its existing span.
      const widened = intersect(union(...local), rectRegion(lo[0], lo[1] - amount * IN, hi[0], hi[1] + amount * IN));
      const candidate = finish(widened);
      if (candidate) yield candidate;
    }
  }
  // A thin bar along most of its run needs depth rather than a patch at a single point.
  const middle = (lo[1] + hi[1]) / 2;
  for (const amount of [0.125, 0.25, 0.5, 0.75, 1]) {
    const scale = 1 + amount * IN / (hi[1] - lo[1]);
    const candidate = finish(fitted.map(loop => loop.map(([x, y]): Pt => [x, middle + (y - middle) * scale])));
    if (candidate) yield candidate;
  }
}

function* shiftCustomCrossbar(inp: Inputs) {
  const connector = inp.connector;
  const line = connector?.line;
  if (!connector || !line) return;
  for (const distance of [0.125, 0.25, 0.5, 0.75, 1]) {
    for (const [x, y] of [[0, distance], [0, -distance], [distance, 0], [-distance, 0]]) {
      const [a, b] = line;
      yield {...inp, connector: {...connector, line: [[a[0] + x, a[1] + y], [b[0] + x, b[1] + y]] as LegLine}};
    }
  }
}

export function undoCrossbarRepair(d: Design2): Partial<Design2> {
  const undo = d.crossbarBeforeRepair;
  if (!undo || JSON.stringify(d.inputs.connector) !== undo.repaired) return {};
  const inputs = {...d.inputs, connector: undo.connector};
  return {
    inputs, connectorShape: undo.shape, crossbarBeforeRepair: undefined,
    assemblyRepairKey: assemblyRepairKey({...d, inputs}),
    assemblyRepairNotes: d.assemblyRepairNotes?.filter(note => !note.startsWith('crossbar')),
  };
}

export function currentAssemblyUndo(d: Design2) {
  const undo = d.assemblyUndo;
  return undo && JSON.stringify([undo.after.inputs, undo.after.layout]) === JSON.stringify([d.inputs, d.layout]) ? undo : undefined;
}

export function undoAssemblyRepairs(d: Design2): Partial<Design2> {
  const undo = currentAssemblyUndo(d);
  if (!undo) return {};
  return {
    ...undo.before, assemblyUndo: undefined, assemblyRepairNotes: undefined, crossbarBeforeRepair: undefined,
    assemblyRepairKey: assemblyRepairKey({...d, ...undo.before}),
  };
}

export type RepairPart = 'seat' | 'legs' | 'crossbar';

export const repairNotesByPart = {
  seat: ['seatSize', 'seatCnc', 'tabs'],
  legs: ['legCnc', 'legContact', 'feet', 'stance', 'placement'],
  crossbar: ['crossbar', 'crossbarKeys', 'crossbarThickened', 'crossbarPlacement'],
} as const satisfies Record<RepairPart, readonly AssemblyRepairNote[]>;

export function undoAssemblyPart(d: Design2, part: RepairPart): Partial<Design2> {
  const undo = currentAssemblyUndo(d);
  if (!undo && part === 'crossbar') return undoCrossbarRepair(d);
  const original = undo?.before.inputs;
  const inputs = {...d.inputs};
  const layout = d.layout && {...d.layout};
  const oldLayout = undo?.before.layout;
  const shape: Partial<Design2> = {};
  if (part === 'crossbar') {
    if (!original) return {};
    inputs.connector = original.connector;
    shape.connectorShape = undo?.before.connectorShape;
    shape.crossbarBeforeRepair = undefined;
    if (layout && oldLayout) Object.assign(layout, {tusk: oldLayout.tusk, stretcher: oldLayout.stretcher});
  } else {
    const target = part === 'seat' ? 'seat' : 'leg';
    const auto = new Set(activeAssemblyWidenings(inputs, target));
    // Keep edits on the other part, even when both share the same additions array.
    const restore = <T extends {target: string}>(current: T[] | undefined, previous: T[] | undefined) =>
      current || previous ? [...(current ?? []).filter(a => a.target !== target), ...(previous ?? []).filter(a => a.target === target)] : undefined;
    const originalAdds = original?.adds?.filter(a => a.target === target) ?? [];
    const currentAdds = inputs.adds?.filter(a => a.target === target) ?? [];
    if (original && JSON.stringify(originalAdds) !== JSON.stringify(currentAdds)) {
      inputs.adds = restore(inputs.adds, original.adds);
    } else if (auto.size) {
      inputs.adds = inputs.adds?.filter(a => !auto.has(a));
    }
    if (original) inputs.protect = restore(inputs.protect, original.protect);
    if (part === 'seat') {
      if (original) Object.assign(inputs, {seat: original.seat, seatHoles: original.seatHoles});
      if (undo) shape.seatShape = undo.before.seatShape;
      if (layout && oldLayout) Object.assign(layout, {seatScale: oldLayout.seatScale, tabs: oldLayout.tabs});
    } else {
      if (original) Object.assign(inputs, {leg: original.leg, legHoles: original.legHoles, asymmetrical: original.asymmetrical});
      if (layout && oldLayout) {
        const {cx, cy, spread, spread2, slide, turn, flip} = oldLayout;
        Object.assign(layout, {cx, cy, spread, spread2, slide, turn, flip});
      }
    }
  }
  const notes: readonly AssemblyRepairNote[] = repairNotesByPart[part];
  return {
    ...shape, inputs, layout, assemblyRepairKey: assemblyRepairKey({...d, inputs, layout}),
    assemblyRepairNotes: d.assemblyRepairNotes?.filter(note => !notes.includes(note)),
    assemblyUndo: undo && {...undo, after: {inputs, layout}},
  };
}

export function assemblyRepairs(d: RepairDesign, layout: Layout, model: Build, unplaced: readonly number[]): Partial<Design2> {
  let inputs = d.inputs;
  let current = model;
  let remaining = unplaced;
  const original = layout;
  const notes = new Set<AssemblyRepairNote>();
  let lastLegCheck: {inputs: Inputs; failures: number[]} | undefined;
  const accept = (candidate: Inputs, position: Layout, note?: AssemblyRepairNote, checkOutline = false, improvesCnc = false, allowPartial = false) => {
    const next = build(candidate, position);
    if (note === 'feet' && next.issues.some(i => issueScore(i)[0] === 'foot reach')) return false;
    if (note === 'crossbarThickened' && next.issues.filter(crossbarThickness).length >= current.issues.filter(crossbarThickness).length) return false;
    if (note === 'crossbarKeys' && next.joints.filter(j => j.kind === 'tusk').length !== 2) return false;
    if (!noNewOrWorseIssues(current.issues, next.issues)) return false;
    const errorCount = (b: Build) => b.issues.filter(issue => issue.level === 'error').length;
    const improvesMeasurement = allowPartial && current.issues.some(issue => {
      const [label, value] = issueScore(issue);
      const threshold = label === 'foot reach' ? 0.09 : / width$|floor contact$|seat contact$/.test(label) ? 0.035 : Infinity;
      return Number.isFinite(threshold) && next.issues.some(other => {
        const [newLabel, newValue] = issueScore(other);
        return label === newLabel && newValue < value - threshold;
      });
    });
    const improvesBuild = improvesCnc || improvesMeasurement || next.issues.length < current.issues.length || errorCount(next) < errorCount(current);
    if (!improvesBuild && !remaining.length) return false;
    if (candidate !== inputs && checkOutline && methodOf(inputs) === 'cnc') {
      if (lastLegCheck?.inputs !== inputs) lastLegCheck = {inputs, failures: legCncFailures({inputs})};
      const {failures} = lastLegCheck;
      if (legCncFailures({inputs: candidate}).some(index => !failures.includes(index))) return false;
    }
    if (checkOutline && methodOf(inputs) === 'cnc' && next.parts.some(p => {
      const before = current.parts.find(old => old.id === p.id);
      if (p.role !== 'seat' || !before) return false;
      const bit = bitOf(inputs);
      const oldSpots = checkCnc(before.body, bit).spots;
      return checkCnc(p.body, bit).spots.some(spot => !oldSpots.some(old =>
        old.kind === spot.kind && Math.hypot(old.at[0] - spot.at[0], old.at[1] - spot.at[1]) < bit));
    })) return false;
    const left = nestParts(next, candidate, {compact: true}).r.left.map(part => part.id);
    if (left.some(id => !remaining.includes(id)) || (left.length === remaining.length && !improvesBuild)) return false;
    inputs = candidate;
    layout = position;
    current = next;
    remaining = left;
    if (note) notes.add(note);
    return true;
  };

  const trySeatCnc = () => {
    if (d.locks?.includes('seatShape') || drawingIsCncAble({inputs}, 'seat')) return;
    const repaired = prepareSeat({inputs, seatSymmetric: d.seatSymmetric ?? false}).inputs;
    if (repaired) accept(repaired, layout, 'seatCnc', false, true);
  };
  const tryLegPreparation = (allowContact: boolean) => {
    if (d.locks?.includes('legShape')) return;
    const failures = legCncFailures({inputs});
    const needsContact = allowContact && current.issues.some(i => i.editStep === 'legs' && /floor|seat contact/.test(i.text));
    const indices = needsContact && inputs.structure === 'asymmetrical' && inputs.asymmetrical?.identical === false
      ? asymmetricalLegs(inputs).map((_, index) => index) : needsContact && !failures.includes(0) ? [0, ...failures] : failures;
    for (const index of indices) {
      for (const candidate of legPreparationCandidates({...d, inputs}, index, needsContact)) {
        const left = legCncFailures({inputs: candidate});
        if (left.some(other => !failures.includes(other))) continue;
        const fixesCnc = failures.includes(index) && !left.includes(index);
        if (accept(candidate, layout, fixesCnc ? 'legCnc' : 'legContact', false, fixesCnc)) break;
      }
    }
  };
  trySeatCnc();
  if (!current.issues.some(legWidthIssue)) tryLegPreparation(false);

  const custom = connectorModeOf(inputs) === 'custom';
  const tryCustomCrossbar = () => {
    if (!custom || d.locks?.includes('stretcher')) return;
    const prepared = prepareCrossbar({inputs}).inputs;
    if (prepared) accept(prepared, layout, 'crossbar', false, true);
    if (layout.tusk) {
      for (const candidate of widenCustomCrossbarEnds(inputs, current)) {
        if (accept(candidate, layout, 'crossbarKeys')) break;
      }
    }
    if (current.issues.some(crossbarThickness)) {
      for (const candidate of thickenCustomCrossbar(inputs, current)) {
        if (accept(candidate, layout, 'crossbarThickened')) break;
      }
    }
    if (current.issues.some(i => i.level === 'error' && /marked crossbar position|extends past the floor or into the seat|around a crossbar slot/.test(i.text))) {
      for (const candidate of shiftCustomCrossbar(inputs)) {
        if (accept(candidate, layout, 'crossbarPlacement')) break;
      }
    }
  };
  tryCustomCrossbar();

  if (inputs.structure === 'parallel' && !d.locks?.includes('stretcher') && current.issues.some(issue => crossbarError.test(issue.text))) {
    const auto = connectorModeOf(inputs) === 'automatic' && layout.stretcher.on;
    if (auto) {
      for (const tusk of layout.tusk && !d.locks?.includes('keys') ? [true, false] : [layout.tusk]) {
        const candidate = {...layout, tusk};
        const fitted = findStretcherPosition(inputs, candidate);
        if (fitted && accept(inputs, {...candidate, stretcher: fitted}, 'crossbar')) break;
      }
    }
    if (!custom && layout.tusk && !d.locks?.includes('keys') && current.issues.some(issue => /too narrow for a key|too short for keyed/.test(issue.text))) {
      accept(inputs, {...layout, tusk: false}, 'crossbar');
    }
  }

  const tryLayout = () => {
    for (const candidate of layoutRepairs({...d, inputs}, layout, current, remaining)) {
      if (candidate.seatScale / original.seatScale < 0.9 - 1e-9 || candidate.seatScale / original.seatScale > 1 / 0.9 + 1e-9) continue;
      const note = candidate.seatScale !== layout.seatScale ? 'seatSize' : candidate.tabs !== layout.tabs ? 'tabs' : 'stance';
      if (accept(inputs, candidate, note)) return true;
    }
    if (inputs.structure === 'asymmetrical' && !d.locks?.includes('spacing') &&
        current.issues.some(issue => stability.test(issue.text) || topContact.test(issue.text) || /overlap|occupy the same place/.test(issue.text))) {
      for (const candidate of legPlacements(inputs, current)) if (accept(candidate, layout, 'placement')) return true;
    }
    return false;
  };
  // Try joinery and placement before changing the editable outlines' cut geometry.
  tryLayout();
  // Two equally narrow necks can hide each other's improvement. Keep both edits only if
  // the combined candidate improves the actual build, CNC check and stock fit.
  const tryPairedWidening = () => {
    const weak = current.issues.filter(i => i.location && narrow.test(i.text));
    if (!weak.length) return false;
    const smallestDeficit = Math.min(...weak.map(i => MIN_WOOD_IN - Number(narrow.exec(i.text)?.[2])));
    let attempts = 0;
    for (const adds of localWidenings({...d, inputs}, current, layout)) {
      const latest = adds[adds.length - 1];
      if (latest.target !== 'leg' || latest.amount + 0.001 < smallestDeficit / 2) continue;
      const candidate = {...inputs, adds};
      const first = build(candidate, layout);
      if (!noNewOrWorseIssues(current.issues, first.issues)) continue;
      const moved = first.issues.some(i => i.location && weak.some(old => {
        if (!old.location || !i.location || i.text !== old.text || i.location.part !== old.location.part) return false;
        return Math.abs(i.location.point[1] - old.location.point[1]) > 1.5 * IN;
      }));
      if (!moved) continue;
      for (const combined of localWidenings({...d, inputs: candidate}, first, layout)) {
        if (accept({...inputs, adds: combined}, layout, undefined, true)) return true;
      }
      if (++attempts >= 2) break;
    }
    return false;
  };
  /** Commit a tapered sequence only when the finished legs pass. Replacing old hard-edged
   * patches can remove a new bottleneck at the step where a previous patch met the sketch. */
  const finishThinLegs = () => {
    if (d.locks?.includes('legShape') || !current.issues.some(legWidthIssue)) return;
    const all = inputs.adds ?? [];
    const active = new Set(activeAssemblyWidenings(inputs));
    const profile = current.legTf;
    const drawFloor = (profile?.lo ?? 0) / IN;
    const drawTop = ((current.heightMm - current.t) / (profile?.scale ?? 1) + (profile?.lo ?? 0)) / IN;
    const protectedEnds = (a: Addition) => a.at[1] <= drawFloor + 0.75 || a.at[1] >= drawTop - 0.75;
    const untapered = all.filter(a => !active.has(a) || a.taper || protectedEnds(a));
    const seeds = untapered.length === all.length ? [all] : [untapered, all];
    const passes = seeds.flatMap(seed => (['local', 'long'] as const).map(taper => ({seed, taper})));
    for (const {seed, taper} of passes) {
      let trialInputs = {...inputs, adds: seed};
      let trial = build(trialInputs, layout);
      for (let pass = 0; pass < 8; pass++) {
        const weak = trial.issues.filter(legWidthIssue);
        if (!weak.length) {
          if (accept(trialInputs, layout, undefined, true)) return;
          break;
        }
        let improvement: {inputs: Inputs & {adds: Addition[]}; build: Build} | undefined;
        for (const adds of localWidenings({...d, inputs: trialInputs}, trial, layout, taper)) {
          const candidate = {...trialInputs, adds};
          const next = build(candidate, layout);
          const left = next.issues.filter(legWidthIssue);
          if (!left.length && accept(candidate, layout, undefined, true)) return;
          if (!noNewOrWorseIssues(trial.issues, next.issues)) continue;
          const moved = left.some(i => weak.some(old => {
            if (!i.location || !old.location || i.location.part !== old.location.part) return false;
            const distance = Math.abs(i.location.point[1] - old.location.point[1]);
            return distance > 1.25 * IN || issueScore(i)[1] < issueScore(old)[1] - 0.025;
          }));
          if (left.length < weak.length || moved) {
            improvement = {inputs: candidate, build: next};
            break;
          }
        }
        if (!improvement) break;
        trialInputs = improvement.inputs;
        trial = improvement.build;
      }
    }
  };
  finishThinLegs();

  let partials = 0;
  for (let pass = 0; pass < 4; pass++) {
    let fixed = false;
    for (const allowPartial of partials < 2 ? [false, true] : [false]) {
      for (const adds of localWidenings({...d, inputs}, current, layout)) {
        if (!accept({...inputs, adds}, layout, undefined, true, false, allowPartial)) continue;
        if (allowPartial) partials++;
        fixed = true;
        break;
      }
      if (fixed) break;
    }
    if (!fixed && !tryPairedWidening()) break;
  }

  if (!d.locks?.includes('legShape') && !topWidening(inputs) && current.issues.some(issue => topContact.test(issue.text))) {
    const adds = widenLegTop(inputs, layout, 0.75);
    if (adds) accept({...inputs, adds: adds.map(a => inputs.adds?.includes(a) ? a : {...a, source: 'survey-assembly'})}, layout, undefined, true);
  }

  const changedLayout = tryLayout();
  if (changedLayout) {
    if (current.issues.some(i => i.editStep === 'crossbar')) tryCustomCrossbar();
    finishThinLegs();
  }
  if (current.issues.some(i => issueScore(i)[0] === 'foot reach')) {
    for (const adds of localWidenings({...d, inputs}, current, layout, 'feet')) {
      if (accept({...inputs, adds}, layout, 'feet', true)) break;
    }
  }

  tryLegPreparation(true);
  trySeatCnc();

  const previousCrossbar = d.inputs.connector;
  const lastRepair = d.crossbarBeforeRepair;
  const crossbarChanged = previousCrossbar && inputs.connector && inputs.connector !== previousCrossbar;
  return {
    ...(inputs !== d.inputs && {inputs}),
    ...(notes.has('seatCnc') && {seatShape: null}),
    ...(crossbarChanged && {crossbarBeforeRepair: {
      connector: lastRepair?.repaired === JSON.stringify(previousCrossbar) ? lastRepair.connector : previousCrossbar,
      shape: lastRepair?.repaired === JSON.stringify(previousCrossbar) ? lastRepair.shape : d.connectorShape,
      repaired: JSON.stringify(inputs.connector),
    }}),
    ...(inputs.connector?.outline !== d.inputs.connector?.outline && {connectorShape: null}),
    ...(layout !== original && {layout}),
    ...(notes.size && {assemblyRepairNotes: [...notes]}),
  };
}

export function activeAssemblyWidenings(inputs: Inputs, target: Addition['target'] = 'leg') {
  const outlines = target === 'seat' ? [inputs.seat] : inputs.structure === 'asymmetrical'
    ? asymmetricalLegs(inputs).map(({profile}) => profile.outline) : [inputs.leg];
  const signatures = new Set(outlines.filter(Boolean).map(drawSig));
  return (inputs.adds ?? []).filter(a => a.source === 'survey-assembly' && a.target === target && signatures.has(a.sig));
}
