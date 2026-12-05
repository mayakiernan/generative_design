/**
 * Verify a leg pane before design: make it stand on the floor and meet the seat line, keeping its look.
 *
 *   top     cut flat where the seat tabs get their bearing, looking no more than 1/4 in down from the top: the
 *           shallowest cut that bears MIN_CONTACT_IN + MIN_WOOD_IN, or the widest worth making (the engine's own
 *           rule, endSection, so the panel that is cut is the one shown).
 *   feet    cut flat as low as possible inside the ground zone (the drawing's lowest `groundIn`) until they bear
 *           MIN_CONTACT_IN on the floor.
 *   height  the drawing between those two cuts is scaled in height, never in width, so it runs from the floor to
 *           the top-of-legs line. Scaling, then flattening the feet, then scaling again comes to the same thing.
 * Nothing is added: the only changes are the two flat cuts and the height.
 */
import type {V2} from '../slots/math.js';
import {area, bounds, difference, intersect, rectRegion, region, type Region} from '../flatpack/region.js';
import {toPad} from './cnc.js';
import {drawnRegion, edgeLength, endSection, flatEdges, IN, MIN_CONTACT_IN, MIN_WOOD_IN, type Pt} from './engine.js';

export const GROUND_ZONE_IN = 1.5;
/** How far down from the top a flat cut may go, inches (as the engine always has). */
export const TOP_LOOK_IN = 0.25;

export interface VerifyResult {
  outline: Pt[]; holes: Pt[][];
  /** What changed, in words, for the designer. Empty when the drawing already passes. */
  changes: string[];
  /** What could not be met. */
  warnings: string[];
  /** Material added and removed (pad inches, in the verified frame), for showing the change. Nothing is added. */
  added: Region; removed: Region;
  /** Height scale applied to the drawing between its cuts (1 = unchanged). */
  scale: number;
}

const flatAt = (r: Region, y: number, above: boolean) => {
  const b = bounds(r);
  const part = intersect(r, rectRegion(b.lo[0] - 10, above ? y : b.lo[1] - 10, b.hi[0] + 10, above ? b.hi[1] + 10 : y));
  return edgeLength(flatEdges(part, y));
};
const inch = (mm: number) => (mm / IN).toFixed(2).replace(/0$/, '');

/** underIn: height of the top-of-legs line above the floor, inches. */
export function verifyLeg(pts: Pt[] | null, holes: Pt[][] | undefined, underIn: number, groundIn = GROUND_ZONE_IN, topIn = TOP_LOOK_IN): VerifyResult | null {
  const raw = drawnRegion(pts, IN, holes);
  if (!raw) return null;
  const changes: string[] = [], warnings: string[] = [];
  const U = underIn * IN, G = groundIn * IN;
  const footTarget = MIN_CONTACT_IN * IN, topTarget = (MIN_CONTACT_IN + MIN_WOOD_IN) * IN;
  const b = bounds(raw), tall = b.hi[1] - b.lo[1];

  // 1. Top: the engine's flat cut, within 1/4 in of the top.
  const top = endSection(raw, true, Math.min(topIn * IN, tall / 4), topTarget);
  if (top.y < b.hi[1] - 0.3) changes.push(`Cut the top flat ${inch(b.hi[1] - top.y)} in down so the seat bears ${inch(top.width)} in on it.`);
  if (top.width < topTarget - 0.5) warnings.push(`The top bears only ${inch(top.width)} in under the seat (${MIN_CONTACT_IN + MIN_WOOD_IN} in is the target: room for a seat tab and its bearing). Widen the top of the drawing.`);

  // 2. Feet: cut flat as low as possible inside the ground zone until they bear the target length.
  let foot = {y: b.lo[1], w: flatAt(raw, b.lo[1], true)};
  if (foot.w < footTarget - 0.5) {
    const reach = Math.min(G, (top.y - b.lo[1]) / 3);
    for (let y = b.lo[1] + 0.5; y <= b.lo[1] + reach + 1e-6; y += 0.5) {
      const w = flatAt(raw, y, true);
      if (w > foot.w + 0.5) foot = {y, w};
      if (w >= footTarget - 0.5) { foot = {y, w}; break; }
    }
    if (foot.y > b.lo[1] + 0.3) changes.push(`Cut the feet flat ${inch(foot.y - b.lo[1])} in up, inside the ground zone, so they bear ${inch(foot.w)} in on the floor.`);
    if (foot.w < footTarget - 0.5) warnings.push(`The feet only bear ${inch(foot.w)} in on the floor inside the ground zone (${MIN_CONTACT_IN} in is the target). Widen the bottom of the drawing.`);
  }

  // 3. Height: what is left between the cuts runs from the floor to the top-of-legs line.
  const kept = intersect(raw, rectRegion(b.lo[0] - 10, foot.y, b.hi[0] + 10, top.y));
  const s = U / (top.y - foot.y);
  const place = (reg: Region): Region => reg.map(l => l.map(([x, y]) => [x, (y - foot.y) * s] as V2));
  const r = region(place(kept));
  if (Math.abs(s - 1) > 0.002) {
    const pct = Math.round(Math.abs(s - 1) * 1000) / 10;
    changes.push(`${s > 1 ? 'Stretched' : 'Shortened'} the height ${pct}% so the leg runs from the floor to the seat line (its width is unchanged).`);
    if (Math.abs(s - 1) > 0.2) warnings.push(`Its height changed ${Math.round(Math.abs(s - 1) * 100)}%: draw it closer to the stool's height (${inch(U)} in to the seat line) to keep its proportions.`);
  } else if (Math.abs(foot.y) > 0.5) changes.push(foot.y > 0 ? `Lowered the leg ${inch(foot.y)} in onto the floor.` : `Raised the leg ${inch(-foot.y)} in to the floor.`);

  // What was cut off, shown where it would be: above the seat line and below the floor.
  const removed = place(difference(raw, kept));
  const pad = toPad(r);
  if (!pad) return null;
  const toIn = (reg: Region) => reg.map(l => l.map(([x, y]) => [x / IN, y / IN] as V2));
  return {outline: pad.outline, holes: pad.holes, changes, warnings, added: [], removed: toIn(removed), scale: s};
}

/** Did verifying change anything worth showing? */
export const changedMuch = (v: VerifyResult) => area(v.removed) > 1e-3 || Math.abs(v.scale - 1) > 0.002;
