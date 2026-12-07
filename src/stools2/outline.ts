import {area, components, difference, union} from '../flatpack/region.js';
import {selfCrosses, simplifyLine, type Pt} from './engine.js';

const distance = (a: Pt, b: Pt) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const mirror = ([x, y]: Pt): Pt => [-x, y];

/** A reflected boundary traverses the same vertices in the opposite order. */
export function mirroredIndices(points: Pt[]): number[] | null {
  const n = points.length;
  if (!n) return null;
  const start = points.findIndex(p => distance(p, mirror(points[0])) < 0.001);
  if (start < 0) return null;
  const indices = points.map((_, i) => (start - i + n) % n);
  return points.every((p, i) => distance(mirror(p), points[indices[i]]) < 0.001) ? indices : null;
}

/** Pick handles without discarding the intermediate points used to draw and fabricate the outline. */
export function editingHandles(points: Pt[], pairing: number[] | null, pinned: Pick<ReadonlySet<Pt>, 'has'>): number[] {
  let sparse = points;
  const target = pairing ? 14 : 20;
  const loop = [...points, points[0]];
  if (points.length > 4) {
    for (let tolerance = 0.11; tolerance <= 1 && sparse.length > target; tolerance *= 1.45) {
      const candidate = simplifyLine(loop, tolerance).slice(0, -1);
      if (candidate.length < 3) break;
      sparse = candidate;
    }
  }
  const chosen = new Set(sparse);
  const handles = new Set<number>();
  points.forEach((point, i) => {
    if (!chosen.has(point) && !pinned.has(point)) return;
    handles.add(i);
    if (pairing) handles.add(pairing[i]);
  });
  return [...handles].sort((a, b) => a - b);
}

/** Move an anchor and its mirror. Blend the displacement by arc length up to the neighboring handles. */
export function moveHandle(points: Pt[], handles: number[], index: number, target: Pt, pairing: number[] | null): Pt[] {
  const other = pairing?.[index];
  const destinations = new Map<number, Pt>();
  if (other === index) {
    destinations.set(index, [0, target[1]]);
  } else if (other !== undefined) {
    const x = Math.sign(points[index][0]) * Math.max(0.001, Math.sign(points[index][0]) * target[0]);
    destinations.set(index, [x, target[1]]);
    destinations.set(other, [-x, target[1]]);
  } else {
    destinations.set(index, target);
  }

  const result = [...points];
  const n = points.length;
  for (const [j, a] of handles.entries()) {
    const b = handles[(j + 1) % handles.length];
    const start = destinations.get(a), end = destinations.get(b);
    if (!start && !end) continue;
    const [ax, ay] = points[a], [bx, by] = points[b];
    const dx0 = start ? start[0] - ax : 0, dy0 = start ? start[1] - ay : 0;
    const dx1 = end ? end[0] - bx : 0, dy1 = end ? end[1] - by : 0;
    if (start) result[a] = start;
    const arc = [];
    let length = 0;
    for (let i = (a + 1) % n; i !== b; i = (i + 1) % n) {
      length += distance(points[i], points[(i + n - 1) % n]);
      arc.push({i, length});
    }
    length += distance(points[b], points[(b + n - 1) % n]);
    for (const {i, length: along} of arc) {
      const t = length ? along / length : 0;
      const [x, y] = points[i];
      result[i] = [x + (1 - t) * dx0 + t * dx1, y + (1 - t) * dy0 + t * dy1];
    }
  }
  return result;
}

/** Insert an anchor and its reflection, including when both fall on the same edge. */
export function insertHandle(points: Pt[], edge: number, point: Pt, pairing: number[] | null) {
  const secondEdge = pairing?.[(edge + 1) % points.length];
  const onAxis = secondEdge === edge && Math.abs(point[0]) < 0.001;
  const primary: Pt = onAxis ? [0, point[1]] : point;
  const reflected = pairing && !onAxis ? mirror(primary) : null;
  const outline = points.flatMap((p, i) => {
    const added = [];
    if (i === edge) added.push(primary);
    if (i === secondEdge && reflected) added.push(reflected);
    return [p, ...added.sort((a, b) => distance(p, a) - distance(p, b))];
  });
  return {outline, primary, reflected};
}

export type DraftEnd = 'start' | 'end';

/** The extension runs away from the chosen endpoint. Keep the saved path's original order. */
export function extendDraft(draft: Pt[], from: DraftEnd, extension: Pt[]): Pt[] {
  if (!draft.length) return extension;
  return from === 'start' ? [...extension.slice(1).reverse(), ...draft] : [...draft, ...extension.slice(1)];
}


/** Join filled loops as material. Any enclosed area that none of them cover becomes a cutout. */
export function connectOutlines(loops: Pt[][], symmetric: boolean, base: Pt[][] = []) {
  const pieces = loops.flatMap(loop => symmetric ? [[loop], [loop.map(mirror)]] : [[loop]]);
  const geometry = union(base, ...pieces);
  if (components(geometry).length !== 1) return null;
  const [outline, ...holes] = geometry.sort((a, b) => area([b]) - area([a]));
  return {outline, holes};
}

export function openingsInside(outline: Pt[], holes: Pt[][]) {
  return holes.every(hole => area(difference([hole], [outline])) < 1e-7) &&
    components([outline, ...holes]).length === 1;
}

/** Recover saved outlines with retraced edges or tiny loops left by clipping. */
export function editableOutline(points: Pt[], holes: Pt[][]): Pt[] {
  const clean = points.filter((p, i) => distance(p, points[(i + points.length - 1) % points.length]) > 0.0001);
  if (clean.length >= 3 && !selfCrosses(clean)) return clean.length === points.length ? points : clean;

  // A near-duplicate can still mark the end of a retraced edge. Resolve the original
  // path as filled material before removing vertices that are too close together.
  const pieces = components([points]).sort((a, b) => area(b) - area(a));
  const [main, ...islands] = pieces;
  if (!main) return points;
  const [outer, ...loops] = [...main].sort((a, b) => area([b]) - area([a]));
  const artifactArea = islands.reduce((sum, part) => sum + area(part), 0) + area(loops);
  if (artifactArea > 0.005) return points;

  const compact = outer.filter((p, i) => distance(p, outer[(i + outer.length - 1) % outer.length]) > 0.0001);
  if (compact.length < 3 || selfCrosses(compact) || (holes.length && !openingsInside(compact, holes))) return points;
  return compact;
}
