/**
 * Verify a leg pane before design: make it stand and seat properly with the smallest change to the drawing.
 *
 *   ground zone  the band from the floor up to `groundIn`. Anything of the drawing inside it may be cut flat, so
 *                the feet bear on the floor along at least MIN_CONTACT_IN. The cut is made as low as it can be.
 *   seat zone    the band of `topIn` under the top-of-legs line. The top edge is set on that line (a short
 *                straight extension if the drawing stops below it, a flat cut if it rises past it) and widened
 *                inside the zone only if the seat tabs need more bearing than the drawing gives.
 * Everything outside the two zones is left exactly as drawn: no stretching or scaling, and the drawing is only
 * moved up or down so its feet sit on the floor.
 */
import type {V2} from '../slots/math.js';
import {area, bounds, difference, intersect, rectRegion, region, union, type Region} from '../flatpack/region.js';
import {toPad} from './cnc.js';
import {drawnRegion, edgeLength, flatEdges, IN, MIN_CONTACT_IN, MIN_WOOD_IN, type Pt} from './engine.js';

export const GROUND_ZONE_IN = 1.5;
export const SEAT_ZONE_IN = 1;

export interface VerifyResult {
  outline: Pt[]; holes: Pt[][];
  /** What changed, in words, for the designer. Empty when the drawing already passes. */
  changes: string[];
  /** What could not be met inside the zones. */
  warnings: string[];
  /** Material added and removed (pad inches), for showing the change. */
  added: Region; removed: Region;
}

const flatAt = (r: Region, y: number, above: boolean) => {
  const b = bounds(r);
  const part = intersect(r, rectRegion(b.lo[0] - 10, above ? y : b.lo[1] - 10, b.hi[0] + 10, above ? b.hi[1] + 10 : y));
  return edgeLength(flatEdges(part, y));
};
const inch = (mm: number) => (mm / IN).toFixed(2).replace(/0$/, '');

/** underIn: height of the top-of-legs line above the floor, inches. */
export function verifyLeg(pts: Pt[] | null, holes: Pt[][] | undefined, underIn: number, groundIn = GROUND_ZONE_IN, topIn = SEAT_ZONE_IN): VerifyResult | null {
  const raw = drawnRegion(pts, IN, holes);
  if (!raw) return null;
  const changes: string[] = [], warnings: string[] = [];
  const U = underIn * IN, G = groundIn * IN, T = topIn * IN;
  const footTarget = MIN_CONTACT_IN * IN, topTarget = (MIN_CONTACT_IN + MIN_WOOD_IN) * IN;
  let r = raw, moved = raw;
  let b = bounds(r);

  // 1. Feet on the floor: move the drawing down (or up) so its lowest point is on the floor.
  if (Math.abs(b.lo[1]) > 0.5) {
    const dy = -b.lo[1];
    r = r.map(l => l.map(([x, y]) => [x, y + dy] as V2));
    moved = r;
    changes.push(dy < 0 ? `Lowered the leg ${inch(-dy)} in so it stands on the floor.` : `Raised the leg ${inch(dy)} in to the floor.`);
    b = bounds(r);
  }

  // 2. Flat feet: cut as low as possible inside the ground zone until the feet bear along the target length.
  let cut = 0, width = flatAt(r, 0, true);
  if (width < footTarget - 0.5) {
    let best = {y: 0, w: width};
    for (let y = 0.5; y <= G + 1e-6; y += 0.5) {
      const w = flatAt(r, y, true);
      if (w > best.w + 0.5) best = {y, w};
      if (w >= footTarget - 0.5) { best = {y, w}; break; }
    }
    cut = best.y; width = best.w;
    if (cut > 0) {
      r = intersect(r, rectRegion(b.lo[0] - 10, cut, b.hi[0] + 10, b.hi[1] + 10)).map(l => l.map(([x, y]) => [x, y - cut] as V2));
      moved = moved.map(l => l.map(([x, y]) => [x, y - cut] as V2));
      r = region(r);
      changes.push(`Cut the feet flat ${inch(cut)} in up, inside the ground zone, so they bear ${inch(width)} in on the floor.`);
      b = bounds(r);
    }
    if (width < footTarget - 0.5) warnings.push(`The feet only bear ${inch(width)} in on the floor inside the ground zone (${MIN_CONTACT_IN} in is the target). Widen the bottom of the drawing.`);
  }

  // 3. Top on the seat line: a straight extension up to it, or a flat cut down to it.
  if (b.hi[1] < U - 0.5) {
    const gap = U - b.hi[1];
    if (gap > T + 0.5) warnings.push(`The leg stops ${inch(gap)} in below the top-of-legs line, more than the ${topIn} in seat zone; it was extended anyway. Draw it taller to keep its look.`);
    // Flatten the top onto the line: fill straight up from the drawing's own outline across its whole width where
    // it enters the seat zone (or its top inch, when it stops below the zone). A rounded top becomes flat at the
    // line; the new sides start on the outline, so nothing perches on it and nothing below the zone changes.
    const from = gap <= T + 0.5 ? Math.max(U - T, b.lo[1] + 1) : b.hi[1] - Math.min(T, b.hi[1] - b.lo[1] - 1);
    let spans = flatEdges(intersect(r, rectRegion(b.lo[0] - 10, b.lo[1] - 10, b.hi[0] + 10, from)), from);
    if (!spans.length) spans = flatEdges(intersect(r, rectRegion(b.lo[0] - 10, b.lo[1] - 10, b.hi[0] + 10, b.hi[1] - 0.5)), b.hi[1] - 0.5);
    r = region(union(r, ...spans.map(([x0, x1]) => rectRegion(x0, from - 0.3, x1, U))));
    changes.push(gap <= T + 0.5 ? `Flattened the top onto the seat line (it was ${inch(gap)} in short), inside the seat zone.` : `Extended the top ${inch(gap)} in straight up to the seat line.`);
    b = bounds(r);
  } else if (b.hi[1] > U + 0.5) {
    const over = b.hi[1] - U;
    r = intersect(r, rectRegion(b.lo[0] - 10, -1, b.hi[0] + 10, U));
    changes.push(`Cut the top flat at the seat line (${inch(over)} in came off).`);
    b = bounds(r);
  }

  // 4. Bearing for the seat tabs: flat along the line, and wide enough. Cut flat inside the seat zone first;
  //    widen inside the zone only if the drawing is too narrow there.
  let top = flatAt(r, U, false);
  if (top < topTarget - 0.5) {
    let best = {y: U, w: top};
    for (let y = U - 0.5; y >= U - T - 1e-6; y -= 0.5) {
      const w = flatAt(r, y, false);
      if (w > best.w + 0.5) best = {y, w};
      if (w >= topTarget - 0.5) { best = {y, w}; break; }
    }
    if (best.y < U - 0.4) {
      const keep = intersect(r, rectRegion(b.lo[0] - 10, -1, b.hi[0] + 10, best.y));
      const [x0, x1] = (() => { const e = flatEdges(keep, best.y); return e.length ? [e[0][0], e[e.length - 1][1]] : [0, 0]; })();
      r = region(union(keep, rectRegion(x0, best.y - 0.3, x1, U)));
      changes.push(`Squared off the top ${inch(U - best.y)} in down, inside the seat zone, so it bears ${inch(best.w)} in under the seat.`);
      top = best.w;
    }
    if (top < topTarget - 0.5) {
      // Widen the top band evenly about its middle, only inside the seat zone.
      const e = flatEdges(intersect(r, rectRegion(b.lo[0] - 10, -1, b.hi[0] + 10, U)), U);
      const mid = e.length ? (e[0][0] + e[e.length - 1][1]) / 2 : (b.lo[0] + b.hi[0]) / 2;
      const half = topTarget / 2 + 0.5;
      r = region(union(r, rectRegion(mid - half, U - T, mid + half, U)));
      changes.push(`Widened the top to ${inch(topTarget)} in inside the seat zone so the seat tabs have bearing.`);
      top = topTarget;
    }
  }

  // Changes against the drawing as moved (moving it down is not a change of shape).
  const added = difference(r, moved), removed = difference(moved, r);
  const pad = toPad(r);
  if (!pad) return null;
  const toIn = (reg: Region) => reg.map(l => l.map(([x, y]) => [x / IN, y / IN] as V2));
  return {outline: pad.outline, holes: pad.holes, changes, warnings, added: toIn(added), removed: toIn(removed)};
}

/** Did verifying change anything worth showing? (More than a hair of area.) */
export const changedMuch = (v: VerifyResult) => area(v.added) + area(v.removed) > 1e-3;
