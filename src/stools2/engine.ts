/**
 * Stools v2: a stool built from two drawings. The seat is the drawn top view, cut as drawn. Every leg piece is the
 * drawn side view, cut as drawn, standing upright under the seat. The layout (which way the pieces stand, how far
 * apart, whether a stretcher joins them) is the only thing the agent chooses; it never changes either outline.
 *
 * Joints come from the geometry, not from the layout:
 *   - an upright whose top edge meets the seat's underside gets through tabs, and the seat gets the mortises;
 *   - two perpendicular uprights that cross mid-length get a cross-lap (one slotted from the top, one from below);
 *   - a stretcher between parallel legs gets a through tenon and a mortise: flush, or a keyed tusk tenon that
 *     sticks out past the leg with a tapered plywood key driven through it, which pulls the joint tight.
 * Joint cuts go into the material; tabs and tenons stick out of the drawn outline, so the drawn edge never moves.
 *
 * Units: millimetres inside, inches at the edges (drawings and layout), z up from the floor.
 */
import {minLigament} from '../slots/integrity.js';
import type {V2} from '../slots/math.js';
import {area, bounds, components, difference, holes, intersect, offset, outers, rectRegion, region, stripIntervals, union, type Region} from '../flatpack/region.js';
import {minWidth} from './cnc.js';
import type {WoodId} from './materials.js';
import type {SheetUse} from '../studio/stools/photoScale.js';

export const IN = 25.4;
export const STOOL_STOCK = 0.75 * IN;
export const MIN_WOOD_IN = 1.5;
export const MIN_SLOT_WOOD_IN = 0.5;
export const MIN_SEAT_SLOT_WOOD_IN = 0.225;
export const MIN_CONTACT_IN = 3;
export const GROUND_ZONE_IN = 1.5;
export type Pt = [number, number];
export const HEIGHT_MIN = 16, HEIGHT_MAX = 18;

export interface Connector {
  mode: 'automatic' | 'none' | 'custom';
  /** Explicit mode choice, independent of the saved drawings. */
  modeConfirmed?: boolean;
  /** The attachment line on the original leg sketch, in inches. */
  line?: [Pt, Pt];
  /** The crossbar face drawn across the span, in inches. */
  outline?: Pt[];
  holes?: Pt[][];
}

export function connectorModeOf(input: Pick<Inputs, 'structure' | 'connector'>): Connector['mode'] {
  const c = input.connector;
  if (input.structure !== 'parallel' || !c) return 'automatic';
  if (c.mode === 'automatic' && !c.modeConfirmed && c.line && c.outline) return 'custom';
  return c.mode;
}

export type MaterialSheet = SheetUse & {photoId?: string};

export interface Inputs {
  sheets?: MaterialSheet[];
  /** The first sheet's size, inches. */
  sheetW: number; sheetH: number;
  /** More sheets available for this design, inches, in the order to use them (after the first). */
  extraSheets?: SheetSize[];
  /** Measured plywood thickness, laser kerf and joint fit, mm. Fit is added to every slot's width (tight: about 0). */
  tMm: number; kerfMm: number; fitMm: number;
  /** What the stool is cut from, and how. Older designs: plywood on a laser. */
  material?: MaterialKind;
  /** Hardwood species (white oak when unset). */
  species?: WoodId;
  method?: Method;
  /** CNC end mill diameter, mm. */
  bitMm?: number;
  /** Seat top above the floor, inches (16–18). */
  heightIn: number;
  /** Parallel: the drawn pane and its mirror stand side by side. Crossed: two of it slot into a cross. */
  structure: Structure;
  /** Full-size stool rules. Older designs retain their original material and checks. */
  fullSize?: boolean;
  connector?: Connector;
  asymmetrical?: {count: number; identical: boolean; profiles: LegProfile[]; lines: (LegLine | null)[]};
  /** The seat seen from above, inches, y up. */
  seat: Pt[] | null;
  seatHoles?: Pt[][];
  seatSlotClearanceIn?: number;
  /** One leg piece seen square-on, inches: x across, y up from the floor. */
  leg: Pt[] | null;
  legHoles?: Pt[][];
  /** Material added to strengthen the seat or the leg pane (from the Strength step), in pad inches. */
  adds?: Addition[];
  /** Areas of the seat or leg pane the designer wants kept as drawn: no addition may enter them. Pad inches. */
  protect?: Protect[];
}

export type Target = 'seat' | 'leg';
/**
 * thicken: grow the outline by `amount` within `r` of `at` (wider edges, fuller necks).
 * fill: fill notches and inside corners narrower than 2 × `amount` within `r` of `at` (rounds sharp inner corners,
 * partly fills a cut-out). `sig` is the drawing it was made for; a redrawn shape leaves it stale and unused.
 */
export interface Addition {target: Target; kind: 'thicken' | 'fill'; at: Pt; r: number; amount: number; sig: string; source?: 'survey-assembly'; taper?: boolean}
export interface Protect {target: Target; box: [number, number, number, number]; sig: string}

/** A short fingerprint of a drawing, so additions and protected areas know when it was redrawn. */
export function drawSig(pts: Pt[] | null): string {
  if (!pts) return '';
  let h = 2166136261;
  for (const [x, y] of pts) for (const v of [x, y]) { h ^= Math.round(v * 1000); h = Math.imul(h, 16777619) >>> 0; }
  return `${pts.length}:${h.toString(36)}`;
}

export type Structure = 'parallel' | 'crossed' | 'asymmetrical';
export type Arrangement = 'parallel' | 'cross' | 'asymmetrical';
export type LegLine = [Pt, Pt];
export interface LegProfile {outline: Pt[] | null; holes?: Pt[][]}

export function asymmetricalLegs(inp: Inputs) {
  const setup = inp.asymmetrical;
  const count = Math.max(2, Math.min(4, Math.round(setup?.count ?? 3)));
  return Array.from({length: count}, (_, index) => ({
    profile: index === 0 || setup?.identical !== false
      ? {outline: inp.leg, holes: inp.legHoles}
      : setup.profiles[index - 1] ?? {outline: null},
    line: setup?.lines[index] ?? null,
  }));
}

export interface LegPose {x: number; y: number; dx: number; dy: number}

/** Map a leg's along/across coordinates in millimetres onto the seat plane. */
export function legWorld(pose: LegPose, [along, across]: Pt): Pt {
  return [pose.x + pose.dx * along - pose.dy * across, pose.y + pose.dy * along + pose.dx * across];
}

export function legLocal(pose: LegPose, [x, y]: Pt): Pt {
  return [(x - pose.x) * pose.dx + (y - pose.y) * pose.dy, (y - pose.y) * pose.dx - (x - pose.x) * pose.dy];
}
export interface Layout {
  arrangement: Arrangement;
  /** Turn the whole base a quarter turn under the seat. */
  turn: boolean;
  /** Centre of the base under the seat, inches, in the seat drawing's frame. */
  cx: number; cy: number;
  /** parallel: distance between the two pieces. Inches. */
  spread: number;
  /** Unused (kept so older layouts still load). */
  spread2: number;
  /** parallel: slide both pieces along their length; cross: where the second piece crosses the first. Inches. */
  slide: number;
  /** Mirror the leg drawing (matters only when it is not symmetric). */
  flip: boolean;
  /** A stretcher (shelf) between the pieces: parallel only. Inches above the floor. */
  stretcher: {on: boolean; bottom: number; top: number; along?: number};
  /** Parallel: the stretcher's ends are keyed tusk tenons (stick out, locked by a tapered key) instead of flush. */
  tusk: boolean;
  /** Tabs into the seat per stretch of top edge (most). */
  tabs: 1 | 2 | 3;
  /** Uniform scale of the drawn seat (1 = exactly as drawn). */
  seatScale: number;
}

export type Normal = 'x' | 'y' | 'z';
export interface Part {
  id: number;
  name: string;
  role: 'seat' | 'leg' | 'stretcher' | 'key';
  /** Plates lie square-on. Seat: local (x, y). Normal x: local (y, z). Normal y: local (x, z). */
  normal: Normal;
  /** Mid-plane position along the normal, mm (the seat's is its mid-height). */
  offset: number;
  /** Shape with tabs and tenons, shoulders removed, mm, local. */
  body: Region;
  /** Cuts that receive another part (mortises, cross-lap slots), nominal width; fit widens them on export. */
  cuts: Region[];
  /** Face grain: along local axis 0, 1 or either. */
  grain: 0 | 1 | 'any';
  /** The drawing this part was cut from, placed like the part (before additions, tabs and cuts). */
  drawn: Region;
  /** How the part's local coords relate to its drawing's (mm): drawing x = mirror ? −(u − shift) : u − shift. */
  frame?: {shift: number; mirror: boolean};
  /** Custom connector frame in its leg's side view, independent of its width across the span. */
  legPose?: LegPose;
  connectorFrame?: {u: number; z: number; du: number; dz: number; key?: boolean};
  /** Custom crossbar sketch transform, in mm, before the end tenons are added. */
  connectorSketch?: {xScale: number; xOffset: number; midY: number};

}

export interface Issue {level: 'error' | 'warn'; text: string; editStep?: 'material' | 'form' | 'seat' | 'legs' | 'crossbar' | 'placement'; location?: {part: number; point: V2}}
export interface JointInfo {kind: 'tab' | 'tenon' | 'tusk' | 'cross-lap'; a: number; b: number; text: string}

export interface Fidelity {
  seatScale: number;
  /** Height scale applied to the leg drawing so it reaches both the floor and the seat. */
  legScale: number;
  /** Share of the drawn leg's area trimmed to make contact edges. */
  legCropped: number;
  legNote: string | null;
}

export interface Build {
  parts: Part[];
  /** Custom sketch shown in 3D while its ends or placement cannot be fabricated. */
  crossbarPreview?: Part;
  joints: JointInfo[];
  issues: Issue[];
  fidelity: Fidelity;
  /** Floor contacts of the leg pieces, world xy segments, mm. */
  feet: [V2, V2][];
  feetCount: number;
  feetPerPiece: number;
  /** Each leg's seat contact (flat top edge on the seat plus its own tabs), mm. */
  seatContacts: {panel: string; length: number}[];
  /** Seat outline, world xy, mm. */
  seat: Region;
  heightMm: number;
  /** Material added by fortification, in each drawing's frame (mm), and additions that could not be used. */
  added: {seat: Region; leg: Region; rejected: string[]; stale: number; used: number};
  /** Pad inches → millimetres for each drawing (leg: as prepared; seat: with the seat scale). */
  legTf: LegTf | null;
  t: number;
}

export const DEFAULT_INPUTS: Inputs = {sheetW: 24, sheetH: 48, tMm: STOOL_STOCK, fullSize: true, kerfMm: 0.2, fitMm: 0, heightIn: 17, structure: 'parallel', seat: null, leg: null};

/** Designs saved before the structure choice had a leg count: 2 was side by side, 4 a cross. */
export type MaterialKind = 'plywood' | 'hardwood';
export type Method = 'laser' | 'cnc';
export const materialOf = (i: Pick<Inputs, 'material'>): MaterialKind => i.material ?? 'plywood';
export const methodOf = (i: Pick<Inputs, 'method'>): Method => i.method ?? 'laser';
export const bitOf = (i: Pick<Inputs, 'bitMm'>): number => i.bitMm ?? 6.35;
/** Thickness presets: the name people buy it by, and its usual actual thickness (mm), which they should measure. */
export const THICKNESS: Record<MaterialKind, {label: string; mm: number}[]> = {
  plywood: [{label: '1/4 in', mm: 5.6}, {label: '1/2 in', mm: 11.9}, {label: '3/4 in', mm: 18.0}],
  hardwood: [{label: '1/2 in', mm: 12.7}, {label: '3/4 in', mm: 19.05}, {label: '1 in', mm: 25.4}],
};
/** Fit added to slots by default: a laser cut is tight at 0; a router cut needs a little room. */
export const DEFAULT_FIT: Record<Method, number> = {laser: 0, cnc: 0.2};
/** The common size this stock is sold as: the nearest preset within 1.3 mm (plywood runs thinner than its name). */
export function nearestThickness(i: Pick<Inputs, 'material' | 'tMm'>): {label: string; mm: number} | undefined {
  return [...THICKNESS[materialOf(i)]].sort((a, b) => Math.abs(a.mm - i.tMm) - Math.abs(b.mm - i.tMm)).find(t => Math.abs(t.mm - i.tMm) < 1.3);
}
/** "3/4 in plywood, CNC (1/4 in bit)" */
export function stockWords(i: Pick<Inputs, 'material' | 'method' | 'tMm' | 'bitMm'>): string {
  const m = materialOf(i), preset = nearestThickness(i);
  const thick = preset ? preset.label : `${(i.tMm / IN).toFixed(3)} in`;
  return `${thick} ${m}, ${methodOf(i) === 'cnc' ? `CNC (${(bitOf(i) / IN).toFixed(3).replace(/0+$/, '')} in bit)` : 'laser'}`;
}

export interface SheetSize {w: number; h: number}
/** Every sheet available for the design, first sheet first. */
export const sheetsOf = (i: Pick<Inputs, 'sheetW' | 'sheetH' | 'extraSheets' | 'sheets'>): SheetSize[] =>
  i.sheets?.length ? i.sheets.map(({sheetIn: [w, h]}) => ({w, h})) : [{w: i.sheetW, h: i.sheetH}, ...(i.extraSheets ?? [])];
export function rectangularSheet(w: number, h: number): MaterialSheet {
  return {sheetIn: [w, h], sheetOutline: null, sheetInsetIn: 0, sheetKeepOut: null};
}

export const materialSheets = (inp: Inputs) => inp.sheets?.length ? inp.sheets : sheetsOf(inp).map(({w, h}) => rectangularSheet(w, h));


/** "24 × 48 in", or "24 × 48 in + 2 more sheets". */
export const sheetsWords = (i: Pick<Inputs, 'sheetW' | 'sheetH' | 'extraSheets'>) => {
  const s = sheetsOf(i);
  return s.length === 1 ? `${s[0].w} × ${s[0].h} in` : s.map(x => `${x.w} × ${x.h}`).join(', ') + ' in';
};

export function migrateInputs(i: Inputs & {legCount?: number}): Inputs {
  if (i.structure) return i;
  const {legCount, ...rest} = i;
  return {...rest, structure: legCount === 4 ? 'crossed' : 'parallel'};
}

/** The keyed tusk tenon's sizes, mm: key hole along the tenon, how far inside the leg face it starts, material
 * beyond it, the key's taper either side of the hole width, and how far the key sticks out each side. */
export const TUSK = {hole: 15, inset: 1.5, beyond: 12, taper: 4, keyOut: 30};
export const tuskProtrusion = () => TUSK.hole - TUSK.inset + TUSK.beyond;

const EDGE = 5; // least material round a joint cut, mm
const EPS = 0.5;

// ---------------------------------------------------------------- drawings

/** A closed region from a drawn loop (any winding). Null if it has no area. */
export function drawnRegion(pts: Pt[] | null, scale = IN, holes: Pt[][] = []): Region | null {
  if (!pts || pts.length < 3) return null;
  const r = region([pts, ...holes].map(loop => loop.map(([x, y]): V2 => [x * scale, y * scale])));
  return area(r) > 1 ? r : null;
}

/** Do any two edges of the closed loop cross? */
export function selfCrosses(pts: Pt[]): boolean {
  const n = pts.length;
  const cross = (a: Pt, b: Pt, c: Pt) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const tolerance = 1e-8;
  const onSegment = (a: Pt, b: Pt, c: Pt) => {
    const dx = b[0] - a[0], dy = b[1] - a[1], length = Math.hypot(dx, dy);
    if (length <= tolerance) return Math.hypot(c[0] - a[0], c[1] - a[1]) <= tolerance;
    const along = ((c[0] - a[0]) * dx + (c[1] - a[1]) * dy) / length;
    return Math.abs(cross(a, b, c)) <= tolerance * length && along >= -tolerance && along <= length + tolerance;
  };
  for (let i = 0; i < n; i++) {
    const a = pts[i], b = pts[(i + 1) % n];
    const next = pts[(i + 2) % n];
    if (Math.abs(cross(a, b, next)) <= tolerance * Math.hypot(b[0] - a[0], b[1] - a[1]) &&
        (a[0] - b[0]) * (next[0] - b[0]) + (a[1] - b[1]) * (next[1] - b[1]) > 1e-8) return true;
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const c = pts[j], d = pts[(j + 1) % n];
      if (Math.max(a[0], b[0]) + tolerance < Math.min(c[0], d[0]) ||
        Math.max(c[0], d[0]) + tolerance < Math.min(a[0], b[0]) ||
        Math.max(a[1], b[1]) + tolerance < Math.min(c[1], d[1]) ||
        Math.max(c[1], d[1]) + tolerance < Math.min(a[1], b[1])) continue;
      const d1 = cross(a, b, c), d2 = cross(a, b, d), d3 = cross(c, d, a), d4 = cross(c, d, b);
      if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return true;
      if (onSegment(a, b, c) || onSegment(a, b, d) || onSegment(c, d, a) || onSegment(c, d, b)) return true;
    }
  }
  return false;
}

/** Ramer–Douglas–Peucker on an open polyline. */
export function simplifyLine(pts: Pt[], eps: number): Pt[] {
  if (pts.length < 3) return pts.slice();
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
  const stack: [number, number][] = [[0, pts.length - 1]];
  while (stack.length) {
    const [i, j] = stack.pop()!;
    const [ax, ay] = pts[i], [bx, by] = pts[j];
    const dx = bx - ax, dy = by - ay, length2 = dx * dx + dy * dy;
    let best = -1, bi = -1;
    for (let k = i + 1; k < j; k++) {
      const [x, y] = pts[k];
      const t = length2 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / length2)) : 0;
      const d = Math.hypot(x - ax - t * dx, y - ay - t * dy);
      if (d > best) { best = d; bi = k; }
    }
    if (best > eps) { keep[bi] = 1; stack.push([i, bi], [bi, j]); }
  }
  return pts.filter((_, k) => keep[k]);
}

/** Leg drawing into a leg region: cut at the floor and the seat's underside, or scaled evenly to reach both. */
/** Pad inches → the prepared leg's millimetres: q = ((x·IN)·scale, (y·IN − lo)·scale). */
export interface LegTf {scale: number; lo: number; xScale: number}
export const legPt = (tf: LegTf, [x, y]: Pt): V2 => [x * IN * tf.xScale, (y * IN - tf.lo) * tf.scale];

export function prepareLeg(pts: Pt[] | null, seatUnderMm: number, fitToHeight = true, holes?: Pt[][]): {region: Region; scale: number; cropped: number; note: string | null; tf: LegTf} | null {
  const raw = drawnRegion(pts, IN, holes);
  if (!raw) return null;
  const a0 = area(raw);
  let r = intersect(raw, rectRegion(-1e5, 0, 1e5, seatUnderMm));
  const cropped = a0 > 0 ? Math.max(0, 1 - area(r) / a0) : 0;
  if (area(r) < 1) {
    if (!fitToHeight) return null;
    r = raw;
  }
  const b = bounds(r), h = b.hi[1] - b.lo[1];
  let scale = 1, lo = 0, note: string | null = cropped > 0.002 ? `Cut ${(cropped * 100).toFixed(1)}% of the drawing at the floor and seat lines.` : null;
  if (fitToHeight && (b.lo[1] > 0.5 || b.hi[1] < seatUnderMm - 0.5)) {
    // It falls short of the floor or the seat: move it down to the floor and scale evenly (shape unchanged) to fit.
    scale = seatUnderMm / h; lo = b.lo[1];
    r = r.map(l => l.map(([x, y]) => [x * scale, (y - b.lo[1]) * scale] as V2));
    note = `Scaled the drawing evenly to ${(scale * 100).toFixed(0)}% so it reaches both the floor and the seat.`;
  }
  return {region: region(r), scale, cropped, note, tf: {scale, lo, xScale: scale}};
}

/**
 * Additions on top of a drawing (mm, the drawing's own frame): each is clipped to its circle, kept out of every
 * protected box, and (for a leg) kept between the floor and the seat line. One that would change how many feet the
 * leg has is refused. Stale ones (made for an earlier drawing) are skipped.
 */
export function applyAdds(base: Region, target: Target, inp: Inputs, map: (p: Pt) => V2, unit: number, sig: string, band?: [number, number]): {region: Region; added: Region; rejected: string[]; stale: number; used: number} {
  const adds = (inp.adds ?? []).filter(a => a.target === target);
  const boxes = (inp.protect ?? []).filter(p => p.target === target && p.sig === sig).map(p => { const a = map([p.box[0], p.box[1]]), b = map([p.box[2], p.box[3]]); return rectRegion(a[0], a[1], b[0], b[1]); });
  const openings = (target === 'seat' ? inp.seatHoles : inp.legHoles) ?? [];
  const protectedAreas = [...boxes, ...openings.map(points => [points.map(map)])];
  let cur = base, stale = 0, used = 0;
  const rejected: string[] = [];
  const feet0 = target === 'leg' ? feetOf(base).length : 0;
  for (const a of adds) {
    if (a.sig !== sig) { stale++; continue; }
    const c = map(a.at), R0 = Math.max(1, a.r * unit), d = Math.max(0.5, a.amount * unit);
    let expanded: Region;
    if (target === 'leg' && a.kind === 'thicken' && a.taper) {
      expanded = taperLegWidth(cur, c, R0, d);
    } else {
      const grown = a.kind === 'thicken' ? offset(cur, d, 'Round', 24) : offset(offset(cur, d, 'Round', 24), -d, 'Round', 24);
      expanded = intersect(grown, circleRegion(R0, c[0], c[1]));
    }
    let piece = difference(expanded, cur, ...protectedAreas);
    if (band) piece = intersect(piece, rectRegion(-1e5, band[0], 1e5, band[1]));
    if (area(piece) < 1) { rejected.push(`${a.kind} at (${a.at[0].toFixed(1)}, ${a.at[1].toFixed(1)}) adds nothing outside the protected areas`); continue; }
    const next = union(cur, piece);
    if (target === 'leg' && feetOf(next).length !== feet0) { rejected.push(`${a.kind} at (${a.at[0].toFixed(1)}, ${a.at[1].toFixed(1)}) would change how many feet the leg has`); continue; }
    cur = next; used++;
  }
  return {region: cur, added: used ? difference(cur, base) : [], rejected, stale, used};
}

/** Push the sides apart locally and ease back into the sketch instead of clipping a hard edge into it. */
function taperLegWidth(r: Region, [cx, cy]: V2, reach: number, amount: number): Region {
  const widen = (x: number, y: number): V2 => {
    const t = Math.max(0, Math.min(1, (1 - Math.hypot((x - cx) * 0.7, y - cy) / reach) * 2));
    const side = Math.max(-1, Math.min(1, (x - cx) / 0.5));
    return [x + side * amount * t * t * (3 - 2 * t), y];
  };
  const expanded = outers(r).map(loop => loop.flatMap(([x, y], i) => {
    const [u, v] = loop[(i + 1) % loop.length];
    if (Math.max(y, v) < cy - reach || Math.min(y, v) > cy + reach) return [[x, y] as V2];
    const steps = Math.max(1, Math.ceil(Math.hypot(u - x, v - y) / 5));
    return Array.from({length: steps}, (_, n) => widen(x + (u - x) * n / steps, y + (v - y) * n / steps));
  }));
  return difference(region(expanded), ...holes(r).map(hole => [hole]));
}

function circleRegion(r: number, cx: number, cy: number, n = 48): Region {
  return [Array.from({length: n}, (_, k) => [cx + r * Math.cos((2 * Math.PI * k) / n), cy + r * Math.sin((2 * Math.PI * k) / n)] as V2)];
}

/** Floor contacts of a leg region (intervals along x). Contacts closer than 3 mm count as one. */
export function feetOf(r: Region): [number, number][] {
  const iv = stripIntervals(r, 0, 0, 1);
  const out: [number, number][] = [];
  for (const i of iv) { const last = out[out.length - 1]; if (last && i[0] - last[1] < 3) last[1] = i[1]; else out.push([...i]); }
  return out.filter(([a, b]) => b - a > 2);
}

/** Flat edge intervals at a plane, in mm. Point contacts and gaps have zero bearing length. */
export function flatEdges(r: Region, height: number): [number, number][] {
  const edges: [number, number][] = [];
  for (const loop of r) loop.forEach(([x, y], i) => {
    const [u, v] = loop[(i + 1) % loop.length];
    if (Math.abs(y - height) < 0.001 && Math.abs(v - height) < 0.001 && Math.abs(x - u) > 0.001) {
      edges.push([Math.min(x, u), Math.max(x, u)]);
    }
  });
  const merged: [number, number][] = [];
  for (const [a, b] of edges.sort(([x], [y]) => x - y)) {
    const last = merged[merged.length - 1];
    if (last && a <= last[1] + 0.0001) last[1] = Math.max(last[1], b);
    else merged.push([a, b]);
  }
  return merged;
}

export const edgeLength = (edges: [number, number][]) =>
  edges.reduce((total, [a, b]) => total + b - a, 0);

/**
 * A flat end for a panel: look up to `depth` into its top (or bottom) for a horizontal span of at least `target`.
 * The shallowest cut that meets the target wins; otherwise the widest found, but only a cut that gains at least
 * `gain` of span is worth making (so a straight, gently flared end is left alone, and cutting a panel that was
 * already cut finds nothing more to take). y is the cut height and width the flat span there, mm.
 */
export function endSection(panel: Region, top: boolean, depth: number, target: number, gain = 0.1 * IN): {y: number; width: number} {
  const b = bounds(panel), end = top ? b.hi[1] : b.lo[1];
  let best = {y: end, width: edgeLength(flatEdges(panel, end))};
  for (let i = 1; i <= 4 && best.width < target - 0.001; i++) {
    const y = end + (top ? -1 : 1) * depth * i / 4;
    const shape = intersect(panel, rectRegion(b.lo[0] - 1, top ? b.lo[1] - 1 : y, b.hi[0] + 1, top ? y : b.hi[1] + 1));
    const width = edgeLength(flatEdges(shape, y));
    if (width > best.width + gain || (width >= target - 0.001 && width > best.width + 0.001)) best = {y, width};
  }
  return best;
}

/**
 * Look up to ¼ in into either end of the sketch for a usable horizontal span. Choose the shallowest
 * section that meets the target, or the widest one found. Each measurement uses a single plane.
 */
function interpretPanel(pts: Pt[] | null, k: number, holes?: Pt[][]) {
  const panel = drawnRegion(pts, IN, holes);
  if (!panel) return null;
  const b = bounds(panel);
  const depth = Math.min(0.25 * IN * k, (b.hi[1] - b.lo[1]) / 4);
  // The bearing shoulder must remain after the first 1.5 in seat tab is cut.
  // Floor and seat both need MIN_CONTACT_IN; at the top a seat tab counts as part of it (edge connection).
  const section = (top: boolean) => endSection(panel, top, depth, MIN_CONTACT_IN * IN * k, 0.1 * IN * k);
  return {panel, floor: section(false), top: section(true)};
}

export function estimatePanel(pts: Pt[] | null, holes?: Pt[][]) {
  const sketch = interpretPanel(pts, 1, holes);
  if (!sketch) return null;
  return {floor: sketch.floor.width, top: sketch.top.width, wood: minLigament(sketch.panel).width};
}

/** Prepare a separate cut outline. The editable sketch retains its original points. */
export function prepareDrawnPanel(pts: Pt[] | null, seatUnderMm: number, k = 1, holes?: Pt[][]) {
  const sketch = interpretPanel(pts, k, holes);
  if (!sketch || seatUnderMm <= 0) return null;
  const {panel, floor, top} = sketch;
  const b = bounds(panel);
  const fitted = intersect(panel, rectRegion(b.lo[0] - 1, floor.y, b.hi[0] + 1, top.y));
  if (area(fitted) < 1) return null;
  const scale = seatUnderMm / (top.y - floor.y);
  const cropped = Math.max(0, 1 - area(fitted) / area(panel));
  const cuts = floor.y > b.lo[1] + 0.001 || top.y < b.hi[1] - 0.001;
  const resized = Math.abs(scale - 1) > 0.001;
  const notes = [];
  if (cuts) notes.push('Flat contact edges were cut near the top and bottom of the sketch.');
  if (resized) notes.push('The panel height was fitted to the stool height.');
  const fittedPanel = region(fitted.map(loop => loop.map(([x, y]): V2 => [x, (y - floor.y) * scale])));
  return {region: fittedPanel, scale, cropped, note: notes.join(' ') || null, tf: {scale, lo: floor.y, xScale: 1}};
}

/** Fitted leg blank before the assembly cuts its joints. */
export function prepareLegBlank(inp: Inputs, profile: LegProfile, under: number, k = 1, drawnPanel = !!inp.fullSize) {
  const panel = drawnPanel ? prepareDrawnPanel(profile.outline, under, k, profile.holes)
    : prepareLeg(profile.outline, under, true, profile.holes);
  if (!panel) return null;
  const additions = applyAdds(panel.region, 'leg', {...inp, legHoles: profile.holes},
    p => legPt(panel.tf, p), IN * panel.tf.xScale, drawSig(profile.outline), [0, under]);
  return {...panel, additions};
}

// ---------------------------------------------------------------- seat presets

export type SeatShapeKind = 'circle' | 'square' | 'rectangle' | 'triangle';

/** Seat dimensions in inches. */
export type SeatShape = {size: number; radius: number} & (
  {kind: Exclude<SeatShapeKind, 'rectangle'>} | {kind: 'rectangle'; depth: number}
);

/** Largest corner radius a shape of this size can take (just under its inradius). */
export function maxRadius(kind: SeatShapeKind, size: number, depth = size): number {
  if (kind === 'circle') return 0;
  if (kind === 'rectangle') return Math.max(0, Math.min(size, depth) * 0.475);
  const n = kind === 'square' ? 4 : 3, R = kind === 'square' ? size / 2 / Math.cos(Math.PI / 4) : size / Math.sqrt(3);
  return Math.max(0, R * Math.cos(Math.PI / n) * 0.95);
}

/**
 * A seat outline in inches, centred on the origin: a circle of diameter `size`, or a square or triangle
 * (point to the back, flat edge to the front) `size` wide with every corner rounded to `radius`. A rounded corner is
 * the polygon shrunk by the radius and grown back round, so the straight edges stay where they were.
 */
export function seatShapePoints(sh: SeatShape): Pt[] {
  if (sh.kind === 'circle') return Array.from({length: 96}, (_, k) => [(sh.size / 2) * Math.cos((2 * Math.PI * k) / 96), (sh.size / 2) * Math.sin((2 * Math.PI * k) / 96)] as Pt);
  if (sh.kind === 'rectangle') {
    const x = sh.size / 2, y = sh.depth / 2;
    const r = Math.min(Math.max(0, sh.radius), maxRadius(sh.kind, sh.size, sh.depth));
    if (r <= 1e-6) return [[x, y], [-x, y], [-x, -y], [x, -y]];
    const corners: Pt[] = [[x - r, y - r], [-x + r, y - r], [-x + r, -y + r], [x - r, -y + r]];
    return corners.flatMap(([cx, cy], i) => Array.from({length: 17}, (_, j): Pt => {
      const angle = (i + j / 16) * Math.PI / 2;
      return [cx + r * Math.cos(angle), cy + r * Math.sin(angle)];
    }));
  }
  const n = sh.kind === 'square' ? 4 : 3, R = sh.kind === 'square' ? sh.size / 2 / Math.cos(Math.PI / 4) : sh.size / Math.sqrt(3);
  const a0 = sh.kind === 'square' ? Math.PI / 4 : Math.PI / 2;
  const inr = R * Math.cos(Math.PI / n), r = Math.min(Math.max(0, sh.radius), maxRadius(sh.kind, sh.size));
  const Ri = (inr - r) / Math.cos(Math.PI / n);
  const dy = 0;
  const pts: Pt[] = [];
  for (let i = 0; i < n; i++) {
    const va = a0 + (2 * Math.PI * i) / n, vx = Ri * Math.cos(va), vy = Ri * Math.sin(va);
    if (r <= 1e-6) { pts.push([R * Math.cos(va), R * Math.sin(va) + dy]); continue; }
    // The arc runs between the normals of the two edges that meet at this corner.
    const from = va - Math.PI / n, to = va + Math.PI / n, steps = 16;
    for (let k = 0; k <= steps; k++) { const t = from + ((to - from) * k) / steps; pts.push([vx + r * Math.cos(t), vy + r * Math.sin(t) + dy]); }
  }
  // Rounding pulls a triangle's tips in; scale evenly back to the width asked for, centred on its bounding box.
  const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
  const k = sh.size / (Math.max(...xs) - Math.min(...xs)), mx = (Math.max(...xs) + Math.min(...xs)) / 2, my = (Math.max(...ys) + Math.min(...ys)) / 2;
  return pts.map(([x, y]) => [(x - mx) * k, (y - my) * k] as Pt);
}

// ---------------------------------------------------------------- layout

export const arrangementOf = (st: Structure): Arrangement => (st === 'crossed' ? 'cross' : st);

/** A sensible starting layout, used before the agent answers and whenever there is no agent. */
export function defaultLayout(inp: Inputs): Layout {
  const seat = drawnRegion(inp.seat, IN, inp.seatHoles);
  const arr = arrangementOf(inp.structure);
  const sb = seat ? bounds(seat) : {lo: [-6 * IN, -6 * IN] as V2, hi: [6 * IN, 6 * IN] as V2};
  const sw = (sb.hi[0] - sb.lo[0]) / IN, sh = (sb.hi[1] - sb.lo[1]) / IN;
  const cx = (sb.lo[0] + sb.hi[0]) / 2 / IN, cy = (sb.lo[1] + sb.hi[1]) / 2 / IN;
  // Pieces stand across the seat's shorter side, so they spread along the longer one.
  const turn = sw < sh;
  const along = turn ? sh : sw;
  return {arrangement: arr, turn, cx: round(cx), cy: round(cy), spread: arr === 'parallel' ? round(Math.max(3, along * 0.62)) : 0, spread2: 0, slide: 0, flip: false,
    stretcher: {on: arr === 'parallel' && connectorModeOf(inp) === 'automatic', bottom: round(inp.heightIn * 0.35), top: round(inp.heightIn * 0.35 + (inp.fullSize ? 4 : 3))}, tusk: arr === 'parallel' && !inp.fullSize, tabs: 2, seatScale: 1};
}

/** Recenter the saved base and keep its spacing proportional to the seat along the leg-spacing axis. */
export function refitSeatLayout(inp: Inputs, lay: Layout, previousSeat?: Pt[] | null, previousScale = lay.seatScale): Layout {
  if (inp.structure === 'asymmetrical' || !inp.seat?.length) return lay;
  const {lo, hi} = bounds([inp.seat]);
  const axis = lay.turn ? 1 : 0;
  const span = (hi[axis] - lo[axis]) * lay.seatScale;
  if (span <= 0) return lay;
  const next = {...lay, cx: (lo[0] + hi[0]) * lay.seatScale / 2, cy: (lo[1] + hi[1]) * lay.seatScale / 2};
  if (inp.structure !== 'parallel') return next;

  const old = previousSeat?.length ? bounds([previousSeat]) : null;
  const oldSpan = old ? (old.hi[axis] - old.lo[axis]) * previousScale : 0;
  const target = oldSpan > 0 ? lay.spread * span / oldSpan : span * 0.62;
  const minimum = (inp.tMm + 20) / IN;
  const maximum = Math.max(minimum, span - inp.tMm / IN - 2 * (inp.seatSlotClearanceIn ?? MIN_SEAT_SLOT_WOOD_IN));
  return {...next, slide: 0, spread: Math.min(maximum, Math.max(minimum, target))};
}

const round = (v: number, q = 0.25) => Math.round(v / q) * q;

// ---------------------------------------------------------------- build

interface Upright {name: string; role: 'leg' | 'stretcher'; normal: 'x' | 'y'; offset: number; body: Region; drawn?: Region; shift?: number; legPose?: LegPose}

const mirrorU = (r: Region): Region => r.map(l => l.map(([u, z]) => [-u, z] as V2).reverse());
const shiftU = (r: Region, du: number): Region => r.map(l => l.map(([u, z]) => [u + du, z] as V2));

/**
 * A scale model of the stool: drawings and layout scaled by k (0.25 for 1:4), cut from a sheet tModel mm thick.
 * Build it with build(model.inp, model.lay, {k}) so joint sizes (tabs, keys, margins) shrink to suit while slots
 * stay exactly the model sheet's thickness.
 */
export function scaleModel(inp: Inputs, lay: Layout, k: number, tModel: number): {inp: Inputs; lay: Layout} {
  const sourceUnder = inp.heightIn * IN - inp.tMm;
  const modelUnder = inp.heightIn * IN * k - tModel;
  const legY = inp.fullSize ? modelUnder / sourceUnder : k;
  const sc = (p: Pt[] | null) => (p ? p.map(([x, y]) => [x * k, y * k] as Pt) : p);
  const seat = sc(inp.seat), leg = inp.leg?.map(([x, y]): Pt => [x * k, y * legY]) ?? null;
  const sigOf = (t: Target, old: string) => (old === drawSig(t === 'seat' ? inp.seat : inp.leg) ? drawSig(t === 'seat' ? seat : leg) : old);
  const adds = inp.adds?.map(a => ({...a, at: [a.at[0] * k, a.at[1] * (a.target === 'leg' ? legY : k)] as Pt, r: a.r * k, amount: a.amount * k, sig: sigOf(a.target, a.sig)}));
  const protect = inp.protect?.map(p => ({...p, box: p.box.map((v, i) => v * (i % 2 && p.target === 'leg' ? legY : k)) as Protect['box'], sig: sigOf(p.target, p.sig)}));
  return {
    inp: {...inp, tMm: tModel, seat, leg, heightIn: inp.heightIn * k, adds, protect,
      seatHoles: inp.seatHoles?.map(hole => sc(hole)!),
      legHoles: inp.legHoles?.map(hole => hole.map(([x, y]): Pt => [x * k, y * legY])),
      asymmetrical: inp.asymmetrical && {...inp.asymmetrical,
        profiles: inp.asymmetrical.profiles.map(p => ({
          outline: p.outline?.map(([x, y]): Pt => [x * k, y * legY]) ?? null,
          holes: p.holes?.map(hole => hole.map(([x, y]): Pt => [x * k, y * legY])),
        })),
        lines: inp.asymmetrical.lines.map(line => line && line.map(([x, y]): Pt => [x * k, y * k]) as LegLine),
      },
      connector: inp.connector && {...inp.connector,
        outline: sc(inp.connector.outline ?? null) ?? undefined,
        holes: inp.connector.holes?.map(hole => sc(hole)!),
        line: inp.connector.line?.map(([x, y]): Pt => [x * k, y * legY]) as Connector['line'],
      }},
    lay: {...lay, cx: lay.cx * k, cy: lay.cy * k, spread: lay.spread * k, spread2: lay.spread2 * k, slide: lay.slide * k, stretcher: {...lay.stretcher, bottom: lay.stretcher.bottom * k, top: lay.stretcher.top * k, along: lay.stretcher.along === undefined ? undefined : lay.stretcher.along * k}},
  };
}

/** Fit the stretcher to both panels, keeping its requested height when possible. */
export function findStretcherPosition(inp: Inputs, layout: Layout): Layout['stretcher'] | null {
  if (inp.structure !== 'parallel' || !layout.stretcher.on || connectorModeOf(inp) !== 'automatic') return null;
  const under = inp.heightIn * IN - inp.tMm;
  const prepared = inp.fullSize ? prepareDrawnPanel(inp.leg, under, 1, inp.legHoles) : prepareLeg(inp.leg, under, true, inp.legHoles);
  if (!prepared) return null;
  const leg = layout.flip ? mirrorU(prepared.region) : prepared.region;
  const {lo, hi} = bounds(leg);
  const st = layout.stretcher;
  const width = inp.tMm / 2 + (inp.fullSize ? MIN_SLOT_WOOD_IN * IN : EDGE) + Math.max(0, inp.fitMm / 2);
  const minimum = inp.fullSize ? MIN_WOOD_IN / 0.6 : 2;
  const preferredHeight = Math.max(st.top - st.bottom, minimum);
  const heights = [preferredHeight];
  for (let height = preferredHeight - 0.25; height > minimum; height -= 0.25) heights.push(height);
  if (minimum < preferredHeight) heights.push(minimum);
  const nearest = (min: number, max: number, preferred: number) => {
    if (min > max) return [];
    const options = [Math.max(min, Math.min(max, preferred))];
    for (let i = Math.ceil(min * 4); i <= Math.floor(max * 4); i++) options.push(i / 4);
    return [...new Set(options)].sort((a, b) => Math.abs(a - preferred) - Math.abs(b - preferred));
  };
  const gap = (inp.fullSize ? MIN_SLOT_WOOD_IN * IN : EDGE) + Math.max(0, inp.fitMm / 2);
  const columns = nearest((lo[0] + width) / IN, (hi[0] - width) / IN, (lo[0] + hi[0]) / (2 * IN)).map(along => {
    const x = along * IN;
    return {along, x, spans: stripIntervals(leg, 1, x - width, x + width)};
  });
  for (const height of heights) {
    const levels = nearest(0, under / IN - height, st.bottom + (st.top - st.bottom - height) / 2);
    const shoulder = Math.max(6, height * IN * 0.2);
    for (const bottom of levels) {
      const top = bottom + height;
      const lower = bottom * IN + shoulder - gap, upper = top * IN - shoulder + gap;
      for (const {along, x, spans} of columns) {
        if (!spans.some(([a, b]) => a <= lower + 0.001 && b >= upper - 0.001)) continue;
        const stock = rectRegion(x - width, lower, x + width, upper);
        if (area(difference(stock, leg)) >= 0.01) continue;
        const fit = {...st, along, bottom, top};
        const fitted = build(inp, {...layout, stretcher: fit});
        const stretcher = fitted.parts.find(part => part.role === 'stretcher');
        if (!stretcher || fitted.joints.filter(j => j.a === stretcher.id && (j.kind === 'tenon' || j.kind === 'tusk')).length !== 2) continue;
        if (errors(fitted).some(issue => issue.location?.part === stretcher.id || issue.text.startsWith('The crossbar') || issue.text.includes('around a crossbar slot') || issue.text.includes('mortise for Crossbar'))) continue;
        return fit;
      }
    }
  }
  return null;
}

/** Project only the solid seat within the panel's thickness and overlap it with the finished top edge. */
function seatBearing(X: Part, finishedLeg: Region, finishedSeat: Region, under: number, t: number) {
  const belowSeat = intersect(finishedLeg, rectRegion(-1e5, 0, 1e5, under));
  const panelEdge = flatEdges(belowSeat, under);
  const localSeat = X.legPose ? finishedSeat.map(loop => loop.map(p => legLocal(X.legPose!, p))) : finishedSeat;
  const footprint = stripIntervals(localSeat, X.normal === 'x' ? 1 : 0, X.offset - t / 2, X.offset + t / 2);
  return panelEdge.flatMap(([a, b]) => footprint
    .map(([u, v]): [number, number] => [Math.max(a, u), Math.min(b, v)])
    .filter(([lo, hi]) => hi > lo));
}

/**
 * How much of a leg's top edge connects to the seat, mm: where it rests flat on the seat's underside plus its own
 * tabs through the seat (a tab counts as edge connection). This is what must reach MIN_CONTACT_IN.
 */
function seatConnection(X: Part, finishedLeg: Region, finishedSeat: Region, under: number, t: number) {
  const tabs = stripIntervals(X.body, 0, under + 1, under + 2).reduce((s, [a, b]) => s + (b - a), 0);
  return edgeLength(seatBearing(X, finishedLeg, finishedSeat, under, t)) + tabs;
}

/** Scale models can inherit the full-size design’s structural thresholds. */
export function build(inp: Inputs, lay: Layout, opts: {k?: number; fullSizePassed?: boolean} = {}): Build {
  const issues: Issue[] = [], joints: JointInfo[] = [];
  const t = inp.tMm, H = inp.heightIn * IN, under = H - t;
  const k = opts.k ?? 1, E = k === 1 ? EDGE : Math.max(EDGE * k, t);
  const inheritsFullSize = k < 1 && opts.fullSizePassed === true;
  const minWood = MIN_WOOD_IN * IN * k, minContact = MIN_CONTACT_IN * IN * k;
  const keyWeb = MIN_SLOT_WOOD_IN * IN * k + Math.max(0, inp.fitMm / 2);
  const TK = {
    hole: Math.max(TUSK.hole * k, inp.fullSize ? keyWeb + TUSK.taper * k : 0),
    inset: TUSK.inset * k, beyond: Math.max(TUSK.beyond * k, inp.fullSize ? keyWeb : 0),
    taper: TUSK.taper * k, keyOut: TUSK.keyOut * k,
  };
  if (k === 1 && inp.heightIn < HEIGHT_MIN - 1e-9 || inp.heightIn > HEIGHT_MAX + 1e-9) issues.push({editStep: 'form', level: 'error', text: `Height ${inp.heightIn} in is outside ${HEIGHT_MIN}–${HEIGHT_MAX} in.`});
  const seatRaw = drawnRegion(inp.seat, IN * lay.seatScale, inp.seatHoles);
  const leg = prepareLegBlank(inp, {outline: inp.leg, holes: inp.legHoles}, under, k);
  const fidelity: Fidelity = {seatScale: lay.seatScale, legScale: leg?.scale ?? 1, legCropped: leg?.cropped ?? 0, legNote: leg?.note ?? null};
  const noAdds = {seat: [] as Region, leg: [] as Region, rejected: [] as string[], stale: 0, used: 0};
  const empty: Build = {parts: [], joints, issues, fidelity, feet: [], feetCount: 0, feetPerPiece: 0, seatContacts: [], seat: seatRaw ?? [], heightMm: H, t, added: noAdds, legTf: leg?.tf ?? null};
  if (!seatRaw) { issues.push({editStep: 'seat', level: 'error', text: 'Draw the seat first.'}); return empty; }
  if (!leg) { issues.push({editStep: 'legs', level: 'error', text: 'Draw the leg first.'}); return empty; }
  const sk = IN * lay.seatScale;
  const seatA = applyAdds(seatRaw, 'seat', inp, ([x, y]) => [x * sk, y * sk], sk, drawSig(inp.seat));
  const legA = leg.additions;
  const seat = seatA.region, legRegion = legA.region;
  const added = {seat: seatA.added, leg: legA.added, rejected: [...seatA.rejected, ...legA.rejected], stale: seatA.stale + legA.stale, used: seatA.used + legA.used};
  const feetPer = (inp.fullSize ? flatEdges(legRegion, 0) : feetOf(legRegion)).length;
  if (feetPer === 0) { issues.push({editStep: 'legs', level: 'error', text: 'The leg outline has no usable floor edge.'}); return {...empty, feetPerPiece: 0}; }
  const arrangement = arrangementOf(inp.structure);

  // The base: N is the normal of the main pieces; a quarter turn swaps the axes.
  const N: 'x' | 'y' = lay.turn ? 'y' : 'x', M: 'x' | 'y' = lay.turn ? 'x' : 'y';
  const cx = lay.cx * IN, cy = lay.cy * IN;
  const cN = N === 'x' ? cx : cy, cU = N === 'x' ? cy : cx; // centre along N's normal, and along its plane
  const legBase = lay.flip ? mirrorU(legRegion) : legRegion;
  const legDrawn = lay.flip ? mirrorU(leg.region) : leg.region;
  const ups: Upright[] = [];
  const S = lay.spread * IN, slide = lay.slide * IN;
  const connectorMode = connectorModeOf(inp);
  const st = {...lay.stretcher, on: lay.stretcher.on && connectorMode === 'automatic'};
  const stretcherBody = (n0: number, n1: number): Region | null => {
    const z0 = Math.max(0, st.bottom * IN), z1 = st.top * IN >= under - 3 * k ? under : Math.min(under, st.top * IN);
    if (z1 - z0 < 20 * k) { issues.push({editStep: 'crossbar', level: 'error', text: 'The crossbar is less than 3/4 in tall.'}); return null; }
    return rectRegion(n0, z0, n1, z1);
  };
  const tusk = arrangement === 'parallel' && st.on && lay.tusk;
  if (arrangement === 'asymmetrical') {
    const legs = asymmetricalLegs(inp);
    const active = new Set(legs.map(({profile}) => drawSig(profile.outline)));
    added.stale -= (inp.adds ?? []).filter(a => a.target === 'leg' && a.sig !== drawSig(inp.leg) && active.has(a.sig)).length;
    for (const [index, {profile, line}] of legs.entries()) {
      const name = `Leg ${index + 1}`;
      const panel = prepareLegBlank(inp, profile, under, k, true);
      if (!panel || !line) {
        issues.push({editStep: 'placement', level: 'error', text: `Draw and position ${name} before making cut files.`});
        continue;
      }
      const [[a, b], [c, d]] = line;
      const length = Math.hypot(c - a, d - b);
      if (length < 0.25 * k) {
        issues.push({editStep: 'placement', level: 'error', text: `${name} needs a longer placement line to set its angle.`});
        continue;
      }
      const legPose = {x: (a + c) * IN / 2, y: (b + d) * IN / 2, dx: (c - a) / length, dy: (d - b) / length};
      // Material added to this leg's own drawing (additions carry the drawing's fingerprint; identical legs share one).
      const own = panel.additions;
      if (index > 0 && profile.outline !== inp.leg) added.rejected.push(...own.rejected);
      ups.push({name, role: 'leg', normal: 'y', offset: 0, body: own.region, legPose});
    }
  } else if (arrangement === 'parallel') {
    // The pane and its mirror: the second is the first turned over, so seen from one side both show the drawing.
    const body = shiftU(legBase, cU + slide), drawn = shiftU(legDrawn, cU + slide), shift = cU + slide;
    ups.push({name: 'Leg A', role: 'leg', normal: N, offset: cN - S / 2, body, drawn, shift}, {name: 'Leg B', role: 'leg', normal: N, offset: cN + S / 2, body, drawn, shift});
    if (S < t + 20 * k) issues.push({level: 'error', text: 'The two pieces are too close together.'});
    const out = t / 2 + (tusk ? (TK.hole - TK.inset + TK.beyond) : 0);
    if (st.on) {
      const body = stretcherBody(cN - S / 2 - out, cN + S / 2 + out);
      if (body) {
        const {lo, hi} = bounds(body);
        const mid = (lo[1] + hi[1]) / 2, shoulder = Math.max(6 * k, (hi[1] - lo[1]) * 0.2);
        const section = stripIntervals(legBase, 0, mid - 0.5, mid + 0.5);
        const center = section.length ? (section[0][0] + section[section.length - 1][1]) / 2 : 0;
        const margin = (inp.fullSize ? MIN_SLOT_WOOD_IN * IN * k : E) + Math.max(inp.fitMm / 2, 0);
        const web = rectRegion(center - t / 2 - margin, lo[1] + shoulder - margin,
          center + t / 2 + margin, hi[1] - shoulder + margin);
        const along = st.along === undefined && area(difference(web, legBase)) < 0.01 ? center : (st.along ?? 0) * IN;
        ups.push({name: 'Crossbar', role: 'stretcher', normal: M, offset: cU + slide + along, body});
      }
    }
    else if (connectorMode !== 'custom') issues.push({editStep: 'crossbar', level: 'warn', text: 'Without a crossbar the two pieces can rock sideways: only the seat tabs hold them square.'});
  } else {
    ups.push({name: 'Leg A', role: 'leg', normal: N, offset: cN, body: shiftU(legBase, cU), drawn: shiftU(legDrawn, cU), shift: cU});
    ups.push({name: 'Leg B', role: 'leg', normal: M, offset: cU + slide, body: shiftU(legBase, cN), drawn: shiftU(legDrawn, cN), shift: cN});
  }

  // Solid wood is weak across its grain: a hardwood seat spans between the legs with its grain (along N), and a
  // hardwood crossbar runs with its grain along its length. Plywood seats may turn any way on the sheet.
  const hard = materialOf(inp) === 'hardwood';
  const parts: Part[] = [{id: 0, name: 'Seat', role: 'seat', normal: 'z', offset: H - t / 2, body: seat, cuts: [], grain: hard ? (N === 'x' ? 0 : 1) : 'any', drawn: seatRaw}];
  ups.forEach((u, i) => parts.push({id: i + 1, name: u.name, role: u.role, normal: u.normal, offset: u.offset, body: u.body, cuts: [], grain: hard && u.role === 'stretcher' ? 0 : 1, drawn: u.drawn ?? u.body, legPose: u.legPose, ...(u.shift !== undefined ? {frame: {shift: u.shift, mirror: lay.flip}} : {})}));
  const P = (i: number) => parts[i + 1];
  const seatMortises: Region[] = [];
  const stretcherMortises = new Map<number, Region[]>();
  type SlotTip = {y: number; left: number; right: number; direction: 1 | -1};
  const crossSlotTips = new Map<number, SlotTip[]>();
  const rememberTip = (part: Part, tip: SlotTip) => {
    crossSlotTips.set(part.id, [...crossSlotTips.get(part.id) ?? [], tip]);
  };
  const keepTabsOff = new Map<number, [number, number][]>();
  const keys: {name: string; z: number; body: Region}[] = [];

  // Upright × upright: cross-laps and tenons.
  for (let i = 0; i < ups.length; i++) for (let j = i + 1; j < ups.length; j++) {
    const A = P(i), B = P(j);
    if (A.legPose && B.legPose) {
      const a = A.legPose, b = B.legPose;
      const overlap = intersect(legFootprint(A, t), legFootprint(B, t));
      if (area(overlap) <= 0.01) continue;
      const zOverlap = (faceA: Region, faceB: Region) => {
        const heights = ([[a, faceA], [b, faceB]] as const).map(([pose, face]) => {
          const {lo, hi} = bounds(overlap.map(loop => loop.map(p => legLocal(pose, p))));
          return stripIntervals(face, 1, lo[0], hi[0]);
        });
        return heights[0].flatMap(([lo, hi]) => heights[1].map(([u, v]) => [Math.max(lo, u), Math.min(hi, v)] as Pt))
          .filter(([lo, hi]) => hi - lo > 0.1).sort((x, y) => (y[1] - y[0]) - (x[1] - x[0]));
      };
      // Use the remaining profiles so a previous cut can already provide clearance here.
      const faceA = material(A, inp.fitMm), faceB = material(B, inp.fitMm);
      const spans = zOverlap(faceA, faceB);
      if (!spans.length) continue;
      const sine = a.dx * b.dy - a.dy * b.dx;
      const reject = (reason: string) => issues.push({editStep: 'placement', level: 'error', text: `${A.name} and ${B.name} overlap. ${reason} Adjust the lines in Leg placement.`});
      if (Math.abs(sine) < 1e-6) {
        reject('Parallel legs cannot interlock with crossing slots.');
        continue;
      }
      const alongA = ((b.x - a.x) * b.dy - (b.y - a.y) * b.dx) / sine;
      const alongB = legLocal(b, legWorld(a, [alongA, 0]))[0];
      // Square cuts must clear the other board across the entire thickness of this board.
      const half = t * (1 + Math.abs(a.dx * b.dx + a.dy * b.dy)) / (2 * Math.abs(sine));
      const fittedHalf = half + inp.fitMm / 2;
      const endSide = (face: Region, along: number): -1 | 0 | 1 => {
        const {lo, hi} = bounds(face);
        if (lo[0] >= along - half - 0.001 && hi[0] > along + half) return -1;
        if (hi[0] <= along + half + 0.001 && lo[0] < along - half) return 1;
        return 0;
      };
      const sideA = endSide(faceA, alongA), sideB = endSide(faceB, alongB);
      if (!!sideA !== !!sideB) {
        const [donor, receiver, donorFace, receiverFace, u, v, side] = sideA
          ? [A, B, faceA, faceB, alongA, alongB, sideA] as const
          : [B, A, faceB, faceA, alongB, alongA, sideB] as const;
        const shoulder = u - side * (half + 0.001);
        const tip = u + side * (half + 1);
        const margin = MIN_SLOT_WOOD_IN * IN * k;
        const [lo, hi] = spans[0];
        const center = (lo + hi) / 2;
        const size = Math.min(hi - lo - 2 * margin, Math.max(minWood, (hi - lo) * 0.6));
        const bottom = center - size / 2, top = center + size / 2;
        const mortise = rectRegion(v - half, bottom, v + half, top);
        const fitted = inp.fitMm ? offset(mortise, inp.fitMm / 2, 'Miter') : mortise;
        const shoulders = [rectRegion(shoulder, -t, tip, bottom), rectRegion(shoulder, top, tip, H + t)];
        const trimmed = difference(donorFace, ...shoulders);
        const tongue = rectRegion(shoulder - side, bottom, u, top);
        const bearingBelow = edgeLength(flatEdges(trimmed, 0));
        if (size < minWood - 0.001 || area(difference(tongue, donorFace)) > 0.01 ||
          components(trimmed).length !== 1 || bearingBelow < minContact - 0.001 ||
          area(difference(offset(fitted, margin, 'Miter'), receiverFace)) > 0.01 ||
          components(difference(receiverFace, fitted)).length !== 1) {
          reject('The end tab needs more solid wood around its slot and enough floor contact on the trimmed leg.');
          continue;
        }
        donor.body = difference(donor.body, ...shoulders);
        receiver.cuts.push(mortise);
        stretcherMortises.set(receiver.id, [...stretcherMortises.get(receiver.id) ?? [], fitted]);
        joints.push({kind: 'tenon', a: donor.id, b: receiver.id, text: `${donor.name} → ${receiver.name}, enclosed slot`});
        continue;
      }

      const candidate = (z: number) => {
        const cutA = rectRegion(alongA - half, -t, alongA + half, z);
        const cutB = rectRegion(alongB - half, z, alongB + half, H + t);
        const finished = (face: Region, cut: Region) => difference(face, inp.fitMm ? offset(cut, inp.fitMm / 2, 'Miter') : cut);
        const nextA = finished(faceA, cutA), nextB = finished(faceB, cutB);
        if (components(nextA).length !== 1 || components(nextB).length !== 1) return null;
        if (area(intersect(faceA, cutA)) < 1 || area(intersect(faceB, cutB)) < 1) return null;
        // Negative fit is a deliberate press fit. Verify clearance at nominal slot width.
        if (zOverlap(difference(faceA, cutA), difference(faceB, cutB)).length) return null;
        return {cutA, cutB, z};
      };
      const [lo, hi] = spans[0];
      const joint = [0.5, 0.35, 0.65, 0.2, 0.8].map(f => lo + (hi - lo) * f).map(candidate).find(v => v !== null);
      if (!joint) {
        reject('There is no crossing slot that clears the overlap and keeps both legs in one piece.');
        continue;
      }
      A.cuts.push(joint.cutA);
      B.cuts.push(joint.cutB);
      rememberTip(A, {y: joint.z + inp.fitMm / 2, left: alongA - fittedHalf, right: alongA + fittedHalf, direction: 1});
      rememberTip(B, {y: joint.z - inp.fitMm / 2, left: alongB - fittedHalf, right: alongB + fittedHalf, direction: -1});
      const buffer = MIN_SLOT_WOOD_IN * IN * k;
      keepTabsOff.set(B.id, [...keepTabsOff.get(B.id) ?? [], [alongB - fittedHalf - buffer, alongB + fittedHalf + buffer]]);
      joints.push({kind: 'cross-lap', a: A.id, b: B.id, text: `${A.name} × ${B.name}`});
      continue;
    }
    if (A.normal === B.normal) {
      if (Math.abs(A.offset - B.offset) < t + 1) {
        const a = bounds(A.body), b = bounds(B.body);
        if (a.lo[0] < b.hi[0] - 1 && b.lo[0] < a.hi[0] - 1) issues.push({editStep: 'placement', level: 'error', text: `${A.name} and ${B.name} occupy the same place.`});
      }
      continue;
    }
    const uA = B.offset, uB = A.offset;
    const zA = stripIntervals(A.body, 1, uA - t / 2, uA + t / 2), zB = stripIntervals(B.body, 1, uB - t / 2, uB + t / 2);
    let best: [number, number] | null = null;
    for (const a of zA) for (const b of zB) { const lo = Math.max(a[0], b[0]), hi = Math.min(a[1], b[1]); if (hi - lo > (best ? best[1] - best[0] : 8)) best = [lo, hi]; }
    if (!best) continue;
    const [z0, z1] = best, zm = (z0 + z1) / 2;
    const endOf = (X: Part, u: number): -1 | 0 | 1 => {
      const iv = stripIntervals(X.body, 0, zm - 1, zm + 1).find(([lo, hi]) => lo <= u + 1 && hi >= u - 1);
      if (!iv) return 0;
      if (Math.abs(iv[1] - (u + t / 2)) < 1) return 1;
      if (Math.abs(iv[0] - (u - t / 2)) < 1) return -1;
      return 0;
    };
    const tenon = (X: Part, Y: Part, uX: number, uY: number, side: 1 | -1) => {
      const sh = Math.max(6 * k, (z1 - z0) * 0.2), lo = z0 + sh, hi = z1 - sh;
      // The tenon is the stretcher's end from the leg's inner face outward: shoulders off above and below it.
      const inner = uX - side * (t / 2), far = side * 1e4;
      const c0 = Math.min(inner, far), c1 = Math.max(inner, far);
      // Shoulders off from the part's own edges, not just the overlap: where the leg's opening dips a hair below the
      // crossbar (an arch top), cutting from the overlap would leave a sliver along the tenon.
      const own = bounds(X.body);
      X.body = difference(X.body, rectRegion(c0, Math.min(z0, own.lo[1]) - 1, c1, lo), rectRegion(c0, hi, c1, Math.max(z1, own.hi[1]) + 1));
      const mort = rectRegion(uY - t / 2, lo, uY + t / 2, hi);
      Y.cuts.push(mort);
      if (X.role === 'stretcher') {
        const fitted = inp.fitMm ? offset(mort, inp.fitMm / 2, 'Miter') : mort;
        stretcherMortises.set(Y.id, [...(stretcherMortises.get(Y.id) ?? []), fitted]);
      }
      const margin = inp.fullSize && X.role === 'stretcher' ? MIN_SLOT_WOOD_IN * IN * k + inp.fitMm / 2 : E;
      if (area(difference(offset(mort, margin), Y.body)) > 1) issues.push({editStep: 'crossbar', level: 'error', text: `${Y.name} has too little material round the mortise for ${X.name} (${(lo / IN).toFixed(1)}–${(hi / IN).toFixed(1)} in up). Move the crossbar to where the leg is solid.`});
      if (!tusk) { joints.push({kind: 'tenon', a: X.id, b: Y.id, text: `${X.name} → ${Y.name}`}); return; }
      // Keyed tusk: a slot through the tenon just outside the leg (starting a hair inside its outer face, so the key
      // bears on the leg and pulls the tenon out tight), and a tapered key driven through it.
      const face = uX + side * (t / 2), zc = (lo + hi) / 2;
      const keyMargin = inp.fullSize ? keyWeb : E;
      if (hi - lo < t + 2 * keyMargin - 0.001) issues.push({editStep: 'crossbar', level: 'error', text: `The crossbar is too short for keyed tenons: make it at least ${(((t + 2 * keyMargin) / 0.6 + 2) / IN).toFixed(1)} in tall, or turn the keys off.`});
      const edge = face - side * TK.inset, h1 = edge + side * TK.hole;
      const keySlot = rectRegion(edge, zc - t / 2, h1, zc + t / 2);
      X.cuts.push(keySlot);
      const fittedKey = inp.fitMm ? offset(keySlot, inp.fitMm / 2, 'Miter') : keySlot;
      stretcherMortises.set(X.id, [...stretcherMortises.get(X.id) ?? [], fittedKey]);
      // The key lies flat (normal z), drawn in world x,y: it runs across the stretcher, wider at the end you drive.
      const L = t + 2 * TK.keyOut, w0 = TK.hole - TK.taper, w1 = TK.hole + TK.taper;
      const pt = (q: number, k: number): V2 => (X.normal === 'y' ? [q, k] : [k, q]);
      const k0 = X.offset - L / 2, k1 = X.offset + L / 2;
      keys.push({name: `Key ${keys.length + 1}`, z: zc, body: region([[pt(face, k0), pt(face + side * w0, k0), pt(face + side * w1, k1), pt(face, k1)]])});
      joints.push({kind: 'tusk', a: X.id, b: Y.id, text: `${X.name} → ${Y.name}, keyed`});
    };
    const str = A.role === 'stretcher' ? A : B.role === 'stretcher' ? B : null;
    if (str) {
      const lg = str === A ? B : A, uS = str === A ? uA : uB, uL = str === A ? uB : uA;
      const sb2 = bounds(str.body), mid = (sb2.lo[0] + sb2.hi[0]) / 2;
      tenon(str, lg, uS, uL, uS > mid ? 1 : -1);
      continue;
    }
    const eA = endOf(A, uA), eB = endOf(B, uB);
    if (eA && !eB) { tenon(A, B, uA, uB, eA); continue; }
    if (eB && !eA) { tenon(B, A, uB, uA, eB); continue; }
    // Cross-lap: the leg seen first is slotted from below, the other from above.
    const colA = zA.find(([lo, hi]) => lo <= zm && hi >= zm)!, colB = zB.find(([lo, hi]) => lo <= zm && hi >= zm)!;
    A.cuts.push(rectRegion(uA - t / 2, colA[0] - 1, uA + t / 2, zm));
    B.cuts.push(rectRegion(uB - t / 2, zm, uB + t / 2, colB[1] + 1));
    const fitHalf = inp.fitMm / 2;
    rememberTip(A, {y: zm + fitHalf, left: uA - t / 2 - fitHalf, right: uA + t / 2 + fitHalf, direction: 1});
    rememberTip(B, {y: zm - fitHalf, left: uB - t / 2 - fitHalf, right: uB + t / 2 + fitHalf, direction: -1});
    // A's lap opens from below. Leave its seat edge available when enough
    // solid wood separates the lap tip from the tab root.
    const toolRadius = methodOf(inp) === 'cnc' ? bitOf(inp) / 2 : 0;
    const topWeb = under - zm - Math.max(0, fitHalf) - toolRadius;
    const legacyLapHalf = t / 2 + E + 3 * k;
    const upperLapHalf = inp.fullSize && k === 1 ? t / 2 + fitHalf + (inp.seatSlotClearanceIn ?? MIN_SEAT_SLOT_WOOD_IN) * IN : legacyLapHalf;
    const protectLap = (X: Part, u: number, half: number) => {
      keepTabsOff.set(X.id, [...(keepTabsOff.get(X.id) ?? []), [u - half, u + half]]);
    };
    protectLap(B, uB, upperLapHalf);
    if (topWeb < MIN_SLOT_WOOD_IN * IN * k) protectLap(A, uA, legacyLapHalf);
    joints.push({kind: 'cross-lap', a: A.id, b: B.id, text: `${A.name} × ${B.name}`});
    if (z1 - z0 < 0.4 * under) issues.push({editStep: 'legs', level: 'warn', text: `${A.name} and ${B.name} overlap only ${((z1 - z0) / IN).toFixed(1)} in where they cross, so the cross is loose.`});
  }

  let crossbarPreview: Part | undefined;
  if (connectorMode === 'custom') {
    const connector = inp.connector!;
    const sketch = drawnRegion(connector.outline ?? null, IN, connector.holes);
    const line = connector.line?.map(p => legPt(leg.tf, p));
    if (!sketch) {
      issues.push({editStep: 'crossbar', level: 'error', text: 'Mark a placement line and close the custom outline on the Crossbar step.'});
    } else {
      const mark = line && Math.hypot(line[1][0] - line[0][0], line[1][1] - line[0][1]) >= 0.25 * IN * k ? line : null;
      const [[x0, z0], [x1, z1]] = mark ?? [[-IN, under / 2], [IN, under / 2]];
      const sign = z1 < z0 || (z1 === z0 && x1 < x0) ? -1 : 1;
      const length = Math.hypot(x1 - x0, z1 - z0);
      const mirror = lay.flip ? -1 : 1;
      let u = mirror * (x0 + x1) / 2 + cU + slide, z = (z0 + z1) / 2;
      const du = mirror * sign * (x1 - x0) / length, dz = sign * (z1 - z0) / length;
      const span = S - t, box = bounds(sketch);
      if (span <= 1 || box.hi[0] - box.lo[0] < 1) {
        issues.push({editStep: 'crossbar', level: 'error', text: 'The crossbar needs a placement line and enough space between the legs.'});
      } else {
        const left = cN - span / 2, right = cN + span / 2;
        const mid = (box.lo[1] + box.hi[1]) / 2;
        const sideProfile = sketch.map(loop => loop.map(([x, y]): V2 => [y - mid, x]));
        const width = box.hi[0] - box.lo[0];
        const shoulder = (fromLeft: boolean) => {
          const end = fromLeft ? box.lo[0] : box.hi[0];
          for (let step = 0; step <= 20; step++) {
            const x = end + (fromLeft ? 1 : -1) * width * step / 100;
            const face = step === 0 ? sideProfile : intersect(sideProfile, rectRegion(
              box.lo[1] - mid - 1, fromLeft ? x : box.lo[0] - 1,
              box.hi[1] - mid + 1, fromLeft ? box.hi[0] + 1 : x));
            const tab = flatEdges(face, x)
              .filter(([a, b]) => b - a >= minWood - 0.001)
              .sort(([a, b], [c, d]) => (d - c) - (b - a))[0];
            if (tab) return {x, tab};
          }
          return null;
        };
        const a = shoulder(true), b = shoulder(false);
        const lo = a?.x ?? box.lo[0], hi = b?.x ?? box.hi[0];
        const clipped = intersect(sketch, rectRegion(lo, box.lo[1] - 1, hi, box.hi[1] + 1));
        const acrossSpan = (shape: Region, minX: number, maxX: number) => region(shape.map(loop => loop.map(([x, y]): V2 =>
          [left + (x - minX) * span / (maxX - minX), y - mid])));
        const previewBody = acrossSpan(sketch, box.lo[0], box.hi[0]);
        const outlined = acrossSpan(clipped, lo, hi);
        const atLeg = (across: number, offset: number): V2 => [u + du * across - dz * offset, z + dz * across + du * offset];
        const margin = inp.fullSize ? MIN_SLOT_WOOD_IN * IN * k : E;
        const mortise = ([a, b]: [number, number]): Region =>
          region([[atLeg(a, -t / 2), atLeg(b, -t / 2), atLeg(b, t / 2), atLeg(a, t / 2)]]);
        const fittedMortise = (cut: Region) => inp.fitMm ? offset(cut, inp.fitMm / 2, 'Miter') : cut;
        const fits = (cut: Region, leg: Part) => area(difference(offset(fittedMortise(cut), margin), leg.body)) <= 0.01;
        const inHeight = () => outlined.every(loop => loop.every(([, y]) =>
          [-t / 2, t / 2].every(offset => {
            const height = atLeg(y, offset)[1];
            return height >= 0 && height <= under + 0.001;
          })));
        const leftTab = a?.tab, rightTab = b?.tab;
        if (leftTab && rightTab) {
          // Find the centre of the leg along the marked axis. Keep the mark if centering
          // would put either joint in an opening or remove the required wood around it.
          const localLeg = region(parts[1].body.map(loop => loop.map(([x, y]): V2 =>
            [du * (x - u) + dz * (y - z), -dz * (x - u) + du * (y - z)])));
          const section = stripIntervals(localLeg, 0, -0.5, 0.5);
          if (section.some(([a, b]) => a <= 0 && b >= 0)) {
            const delta = (section[0][0] + section[section.length - 1][1]) / 2 -
              (leftTab[0] + leftTab[1] + rightTab[0] + rightTab[1]) / 4;
            const oldU = u, oldZ = z;
            u += du * delta;
            z += dz * delta;
            if (!inHeight() || !fits(mortise(leftTab), parts[1]) || !fits(mortise(rightTab), parts[2])) {
              u = oldU;
              z = oldZ;
            }
          }
        }
        const previewPart: Part = {id: -1, name: 'Crossbar preview', role: 'stretcher',
          normal: M, offset: u, body: previewBody, drawn: previewBody, cuts: [], grain: 0, connectorFrame: {u, z, du, dz}};
        if (a && b && (lo !== box.lo[0] || hi !== box.hi[0])) {
          issues.push({editStep: 'crossbar', level: 'warn', text: 'The crossbar’s curved ends were trimmed to make flat shoulders against the legs.'});
        }
        if (!mark) {
          crossbarPreview = previewPart;
          issues.push({editStep: 'crossbar', level: 'error', text: 'Mark a placement line on the Crossbar step.'});
        } else if (!leftTab || !rightTab) {
          crossbarPreview = previewPart;
          issues.push({editStep: 'crossbar', level: 'error', text: `Each end of the custom crossbar needs a flat edge at least ${MIN_WOOD_IN * k} in wide for a tenon.`});
        } else if (!inHeight()) {
          crossbarPreview = previewPart;
          issues.push({editStep: 'crossbar', level: 'error', text: 'The custom crossbar extends past the floor or into the seat. Move its placement line or shorten its outline.'});
        } else {
          const sideMargin = (inp.fullSize ? MIN_SLOT_WOOD_IN * IN * k : E) + Math.max(0, inp.fitMm / 2);
          const keyHole = Math.max(TK.hole, sideMargin + TK.taper);
          const protrusion = lay.tusk ? keyHole - TK.inset + Math.max(TK.beyond, sideMargin) : 0;
          const body = union(outlined, rectRegion(left - t - protrusion, leftTab[0], left + 0.5, leftTab[1]),
            rectRegion(right - 0.5, rightTab[0], right + t + protrusion, rightTab[1]));
          const part: Part = {id: parts.length, name: 'Crossbar', role: 'stretcher', normal: M, offset: u,
            body, cuts: [], drawn: outlined, grain: 0, connectorFrame: {u, z, du, dz},
            connectorSketch: {xScale: span / (hi - lo), xOffset: left - lo * span / (hi - lo), midY: mid}};
          parts.push(part);
          for (const [index, [lo, hi]] of [leftTab, rightTab].entries()) {
            const legPart = parts[index + 1];
            const cut = mortise([lo, hi]);
            const fitted = fittedMortise(cut);
            if (!fits(cut, legPart)) {
              issues.push({editStep: 'crossbar', level: 'error', text: `${legPart.name} has too little solid wood at the marked crossbar position.`,
                location: {part: legPart.id, point: atLeg((lo + hi) / 2, 0)}});
              continue;
            }
            legPart.cuts.push(cut);
            stretcherMortises.set(legPart.id, [fitted]);
            if (!lay.tusk) {
              joints.push({kind: 'tenon', a: part.id, b: legPart.id, text: `Crossbar → ${legPart.name}`});
              continue;
            }
            if (hi - lo < t + 2 * sideMargin - 0.001) {
              issues.push({editStep: 'crossbar', level: 'error', text: `The crossbar end at ${legPart.name} is too narrow for a key. Choose flush tenons or widen that end.`});
              continue;
            }
            const side = index === 0 ? -1 : 1;
            const face = index === 0 ? left - t : right + t;
            const middle = (lo + hi) / 2, start = face - side * TK.inset, end = start + side * keyHole;
            const keyCut = rectRegion(start, middle - t / 2, end, middle + t / 2);
            part.cuts.push(keyCut);
            const fittedKey = inp.fitMm ? offset(keyCut, inp.fitMm / 2, 'Miter') : keyCut;
            stretcherMortises.set(part.id, [...stretcherMortises.get(part.id) ?? [], fittedKey]);
            const keyLength = t / 2 + TK.keyOut;
            const keyShape = region([[[face, -keyLength], [face + side * (keyHole - TK.taper), -keyLength],
              [face + side * (keyHole + TK.taper), keyLength], [face, keyLength]]]);
            const [keyU, keyZ] = atLeg(middle, 0);
            parts.push({id: parts.length, name: `Key ${index + 1}`, role: 'key', normal: M, offset: keyU,
              body: keyShape, cuts: [], drawn: keyShape, grain: 0, connectorFrame: {u: keyU, z: keyZ, du, dz, key: true}});
            joints.push({kind: 'tusk', a: part.id, b: legPart.id, text: `Crossbar → ${legPart.name}, keyed`});
          }
        }
      }
    }
  }

  // Find tab positions on the finished leg edges and keep the fitted seat slots clear.
  type Tab = {centre: number; mortise: Region; fitted: Region};
  const seatSlotWoodIn = inp.seatSlotClearanceIn ?? (k === 1 ? MIN_SEAT_SLOT_WOOD_IN : MIN_SLOT_WOOD_IN * k);
  const clearance = seatSlotWoodIn * IN;
  const fittedTabWidth = minWood + inp.fitMm;
  const panelContacts = (X: Part) => {
    let edges = inp.fullSize ? flatEdges(X.body, under) : stripIntervals(X.body, 0, under - 1, under);
    for (const [k0, k1] of keepTabsOff.get(X.id) ?? []) edges = edges.flatMap(([a, b]) =>
      [[a, Math.min(b, k0)], [Math.max(a, k1), b]] as [number, number][]).filter(([a, b]) => b - a > 12 * k);
    return edges;
  };
  const makeTab = (X: Part, centre: number): Tab => {
    const mortise = X.normal === 'x'
      ? rectRegion(X.offset - t / 2, centre - minWood / 2, X.offset + t / 2, centre + minWood / 2)
      : rectRegion(centre - minWood / 2, X.offset - t / 2, centre + minWood / 2, X.offset + t / 2);
    const fitted = inp.fitMm ? offset(mortise, inp.fitMm / 2, 'Miter') : mortise;
    const world = (r: Region) => X.legPose ? r.map(loop => loop.map(p => legWorld(X.legPose!, p))) : r;
    return {centre, mortise: world(mortise), fitted: world(fitted)};
  };
  const tabIntervals = (X: Part, [a, b]: [number, number], bearing: [number, number][], face: Region) => {
    const transverse = t / 2 + inp.fitMm / 2 + clearance;
    const longitudinal = fittedTabWidth / 2 + clearance;
    const lo = X.offset - transverse, hi = X.offset + transverse;
    const strip = X.normal === 'x' ? rectRegion(lo, a - longitudinal, hi, b + longitudinal)
      : rectRegion(a - longitudinal, lo, b + longitudinal, hi);
    const localFace = X.legPose ? face.map(loop => loop.map(p => legLocal(X.legPose!, p))) : face;
    const gaps = stripIntervals(difference(strip, localFace), X.normal === 'x' ? 1 : 0, lo, hi);
    const keep = minWood / 2 + Math.max(0, inp.fitMm / 2);
    return bearing.flatMap(([c, d]) => {
      let intervals: [number, number][] = [[Math.max(a, c) + keep, Math.min(b, d) - keep]];
      for (const [from, to] of gaps) {
        intervals = intervals.flatMap(([left, right]) => [
          [left, Math.min(right, from - longitudinal)], [Math.max(left, to + longitudinal), right],
        ] as [number, number][]).filter(([left, right]) => left <= right + 1e-6);
      }
      return intervals.filter(([left, right]) => left <= right + 1e-6);
    }).sort(([a], [b]) => a - b);
  };
  const preferred = ([a, b]: [number, number], index: number, count: number) => a + (b - a) * (index + 0.5) / count;
  const spacing = fittedTabWidth + clearance;
  const packTabs = (X: Part, edge: [number, number], bearing: [number, number][], face: Region, limit: number, singleTarget?: number) => {
    const intervals = tabIntervals(X, edge, bearing, face);
    // Place from the far end to find how many fit, then use that room to aim for even spacing.
    const latest: number[] = [];
    let end = Infinity;
    for (const [left, right] of [...intervals].reverse()) {
      for (let x = Math.min(right, end); x >= left - 1e-6 && latest.length < limit; x -= spacing) {
        latest.unshift(x);
        end = x - spacing;
      }
    }
    let start = -Infinity;
    return latest.map((last, index) => {
      const target = latest.length === 1 && singleTarget !== undefined ? singleTarget : preferred(edge, index, latest.length);
      const choices = intervals.flatMap(([a, b]) => {
        const lo = Math.max(a, start), hi = Math.min(b, last);
        return lo > hi + 1e-6 ? [] : [Math.max(lo, Math.min(hi, target))];
      });
      const center = choices.reduce((best, x) => Math.abs(x - target) < Math.abs(best - target) ? x : best, Infinity);
      start = center + spacing;
      return makeTab(X, center);
    });
  };
  const fitsSeat = (tab: Tab, face: Region) => area(difference(offset(tab.fitted, clearance, 'Miter'), face)) < 0.01;
  const attachTab = (X: Part, tab: Tab) => {
    X.body = union(X.body, rectRegion(tab.centre - minWood / 2, under - 1, tab.centre + minWood / 2, H));
    parts[0].cuts.push(tab.mortise);
    seatMortises.push(tab.fitted);
  };

  const contactEdges = ups.map((_, i) => panelContacts(P(i)));
  const planned = new Map<number, number>();
  if (inp.fullSize && arrangement === 'cross') {
    const [A, B] = [P(0), P(1)];
    const legs = [A, B] as const;
    const legFaces = legs.map(X => material(X, inp.fitMm));
    const bearingOn = (i: number, face: Region) => seatBearing(legs[i], legFaces[i], face, under, t);
    const spans = legs.map(X => {
      const {lo, hi} = bounds(X.drawn);
      return [lo[0], hi[0]] as [number, number];
    });
    const midpoints = spans.map(([lo, hi]) => (lo + hi) / 2);
    const candidates = legs.map((X, i) => {
      const bearing = bearingOn(i, seat), mid = midpoints[i];
      const intervals = contactEdges[i].flatMap(edge => tabIntervals(X, edge, bearing, seat));
      const unique = new Set<number>();
      for (const [lo, hi] of intervals) {
        const target = preferred(spans[i], 0, lay.tabs);
        for (const x of [lo, hi, target, 2 * mid - target, mid]) unique.add(Math.max(lo, Math.min(hi, x)));
        for (const [otherLo, otherHi] of intervals) {
          const left = Math.max(lo, 2 * mid - otherHi);
          const right = Math.min(hi, 2 * mid - otherLo, mid - spacing / 2);
          if (left > right) continue;
          const mirror = Math.max(left, Math.min(right, preferred(spans[i], 0, 2)));
          unique.add(mirror);
          unique.add(2 * mid - mirror);
        }
      }
      const target = preferred(spans[i], 0, lay.tabs);
      return [...unique].sort((x, y) => Math.abs(x - target) - Math.abs(y - target))
        .map(centre => makeTab(X, centre)).filter(tab => fitsSeat(tab, seat)).map(tab => ({tab, box: bounds(tab.fitted)}));
    });
    const complete = (i: number, first: Tab, initialFace: Region) => {
      let face = initialFace;
      const tabs = [first];
      for (const edge of contactEdges[i]) {
        const used = first.centre >= edge[0] && first.centre <= edge[1] ? 1 : 0;
        if (lay.tabs <= used) continue;
        const extra = packTabs(legs[i], edge, bearingOn(i, face), face, lay.tabs - used, 2 * midpoints[i] - first.centre);
        tabs.push(...extra);
        if (extra.length) face = difference(face, ...extra.map(tab => tab.fitted));
      }
      return {tabs, face};
    };
    let best: [Tab[], Tab[]] = [[], []];
    const score = (tabs: [Tab[], Tab[]]) => {
      let symmetry = 0, spacingError = 0;
      tabs.forEach((legTabs, i) => {
        const centers = legTabs.map(tab => tab.centre).sort((a, b) => a - b);
        centers.forEach((center, j) => {
          symmetry += Math.abs(center + centers[centers.length - 1 - j] - 2 * midpoints[i]);
          spacingError += Math.abs(center - preferred(spans[i], j, centers.length));
        });
      });
      return [Math.min(tabs[0].length, tabs[1].length), tabs[0].length + tabs[1].length, symmetry, spacingError] as const;
    };
    let bestScore = score(best);
    for (const a of candidates[0]) for (const b of candidates[1]) {
      if (!([0, 1] as const).some(axis =>
        Math.max(b.box.lo[axis] - a.box.hi[axis], a.box.lo[axis] - b.box.hi[axis]) >= clearance - 0.001)) continue;
      const face = difference(seat, a.tab.fitted, b.tab.fitted);
      const seeds = [a.tab, b.tab];
      for (const first of [0, 1] as const) {
        const second = 1 - first;
        const left = complete(first, seeds[first], face);
        const right = complete(second, seeds[second], left.face);
        const trial: [Tab[], Tab[]] = first === 0 ? [left.tabs, right.tabs] : [right.tabs, left.tabs];
        const trialScore = score(trial);
        const [balanced, total, symmetry, spacingError] = trialScore;
        const [bestBalanced, bestTotal, bestSymmetry, bestSpacing] = bestScore;
        const moreTabs = balanced > bestBalanced || (balanced === bestBalanced && total > bestTotal);
        const sameCount = balanced === bestBalanced && total === bestTotal;
        const betterSpacing = symmetry < bestSymmetry - 0.001 ||
          (Math.abs(symmetry - bestSymmetry) <= 0.001 && spacingError < bestSpacing);
        if (moreTabs || (sameCount && betterSpacing)) {
          best = trial;
          bestScore = trialScore;
        }
      }
    }
    legs.forEach((X, i) => {
      if (!best[i].length) return;
      planned.set(X.id, best[i].length);
      for (const tab of best[i]) attachTab(X, tab);
    });
  }

  for (let i = 0; i < ups.length; i++) {
    const X = P(i);
    const contacts = contactEdges[i];
    let placed = planned.get(X.id) ?? 0, outside = 0;
    if (inp.fullSize) {
      if (!planned.has(X.id)) {
        const legFace = material(X, inp.fitMm);
        for (const edge of contacts) {
          const seatFace = material(parts[0], inp.fitMm);
          const bearing = seatBearing(X, legFace, seatFace, under, t);
          const tabs = packTabs(X, edge, bearing, seatFace, lay.tabs);
          if (!tabs.length && !placed) outside++;
          for (const tab of tabs) attachTab(X, tab);
          placed += tabs.length;
        }
      }
    } else {
      for (const [a, b] of contacts) {
        const L = b - a;
        const n = Math.max(1, Math.min(lay.tabs, Math.floor(L / (55 * k))));
        const w = Math.min(28 * k, Math.max(Math.max(10 * k, t), (L * 0.55) / n));
        for (let i = 0; i < n; i++) {
          const c = a + (L * (i + 0.5)) / n;
          const mort = X.normal === 'x' ? rectRegion(X.offset - t / 2, c - w / 2, X.offset + t / 2, c + w / 2) : rectRegion(c - w / 2, X.offset - t / 2, c + w / 2, X.offset + t / 2);
          if (area(difference(offset(mort, E), seat)) > 1) { outside++; continue; }
          X.body = union(X.body, rectRegion(c - w / 2, under - 1, c + w / 2, H));
          parts[0].cuts.push(mort);
          placed++;
        }
      }
    }
    if (placed) joints.push({kind: 'tab', a: X.id, b: 0, text: `${X.name} → Seat, ${placed} tab${placed === 1 ? '' : 's'}`});
    const touchesSeat = flatEdges(X.body, under).length > 0;
    if (!placed && (contacts.length || inp.fullSize && touchesSeat)) {
      issues.push({editStep: 'seat', level: 'error', text: inp.fullSize
        ? `${X.name} has no usable seat tab position. A ${MIN_WOOD_IN * k} in tab needs room${arrangement === 'cross' ? ' clear of the cross slot' : ''}${seatSlotWoodIn > 0 ? `, with ${seatSlotWoodIn} in of wood between slots and at the seat edge` : ''}.`
        : `${X.name} is not under the seat: there is no room for a tab with enough wood around its slot.`});
    } else if (outside) issues.push({level: 'warn', text: `${outside} of ${X.name}'s tabs would be too near the seat's edge, so they were left off.`});
    if (X.role === 'leg' && !contacts.length && (!inp.fullSize || !touchesSeat)) issues.push({editStep: 'legs', level: 'error', text: `${X.name} does not reach the seat.`});
    if (X.role === 'stretcher' && !joints.some(j => (j.kind === 'tenon' || j.kind === 'tusk') && j.a === X.id)) issues.push({editStep: 'crossbar', level: 'error', text: `The crossbar passes through an opening. Move it along the legs or find a solid position.`});
  }

  for (const k of keys) parts.push({id: parts.length, name: k.name, role: 'key', normal: 'z', offset: k.z, body: k.body, cuts: [], grain: 0, drawn: k.body});

  // Check the finished faces, with the same fitted cuts used by fabrication.
  const feet: [V2, V2][] = [];
  const seatContacts: Build['seatContacts'] = [];
  const seatFace = inp.fullSize ? material(parts[0], inp.fitMm) : seat;
  const posedSupports: Pt[] = [];
  for (const X of parts) {
    const face = inp.fullSize ? material(X, inp.fitMm) : X.body;
    if (inp.fullSize) {
      const pieces = components(face);
      if (pieces.length !== 1) issues.push({editStep: X.role === 'seat' ? 'seat' : X.role === 'leg' ? 'legs' : 'crossbar', level: 'error', text: `${X.name} must remain one piece after cutting.`});
      const tips = crossSlotTips.get(X.id) ?? [];
      const mortises = (X.role === 'seat' ? seatMortises : stretcherMortises.get(X.id) ?? []).flat();
      const onBoundary = (loops: Region, [x, y]: V2) => loops.some(loop => loop.some(([a, b], index) => {
        const [u, v] = loop[(index + 1) % loop.length];
        const dx = u - a, dy = v - b, length = Math.hypot(dx, dy);
        return length > 0 && Math.abs((x - a) * dy - (y - b) * dx) < length * 0.001 &&
          (x - a) * (x - u) + (y - b) * (y - v) <= 0.001;
      }));
      const beyondTip = (from: V2, to: V2) => tips.some(tip =>
        Math.abs(from[1] - tip.y) < 0.001 && from[0] > tip.left && from[0] < tip.right &&
        (to[1] - from[1]) * tip.direction > Math.abs(to[0] - from[0]));
      const atSlot = (a: V2, b: V2) => beyondTip(a, b) || beyondTip(b, a) || onBoundary(mortises, a) || onBoundary(mortises, b);
      const openings = X.role === 'seat' || X.role === 'leg' ? holes(X.drawn) : [];
      const {width, at} = minLigament(face, (a, b) =>
        !atSlot(a, b) && !onBoundary(openings, a) && !onBoundary(openings, b));
      const requiredWidth = X.role === 'key' ? MIN_SLOT_WOOD_IN : MIN_WOOD_IN;
      if (!inheritsFullSize && width < requiredWidth * IN * k - 0.001) {
        issues.push({editStep: X.role === 'seat' ? 'seat' : X.role === 'leg' ? 'legs' : 'crossbar', level: 'error', text: `${X.name} narrows to ${(width / IN).toFixed(2)} in after cutting. Minimum wood width is ${requiredWidth * k} in.`, location: {part: X.id, point: at}});
      }
      if ((tips.length || mortises.length) && (X.role !== 'seat' || seatSlotWoodIn > 0)) {
        const {width: slotWidth, at: slotAt} = minLigament(face, atSlot);
        const slotWoodIn = X.role === 'seat' ? seatSlotWoodIn : MIN_SLOT_WOOD_IN * k;
        if (!inheritsFullSize && slotWidth < slotWoodIn * IN - 0.001) {
          const where = tips.length ? 'beyond the cross-slot tip' : X.role === 'seat' ? 'around a seat slot' : X.role === 'stretcher' ? 'around a key slot' : X.legPose ? 'around a leg tab slot' : 'around a crossbar slot';
          issues.push({editStep: X.role === 'seat' ? 'seat' : X.role === 'leg' ? 'legs' : 'crossbar', level: 'error', text: `${X.name} has ${(slotWidth / IN).toFixed(2)} in of wood ${where}. It needs ${slotWoodIn} in.`, location: {part: X.id, point: slotAt}});
        }
      }
    }
    if (X.role !== 'leg') continue;
    const ground = inp.fullSize ? flatEdges(face, 0) : feetOf(face);
    if (inp.fullSize) {
      if (k === 1 && ground.some(([a, b]) => b - a < minWood - 0.001)) {
        // Scallops can split one foot into several flat contacts. Group contacts
        // by continuous wood within the same ground zone used by Verify.
        const {lo, hi} = bounds(face);
        const supports = components(intersect(face, rectRegion(lo[0] - 1, -1, hi[0] + 1, GROUND_ZONE_IN * IN)));
        const narrow = supports.some(support => {
          const contact = edgeLength(flatEdges(support, 0));
          return contact > 0 && contact < minWood - 0.001;
        });
        if (narrow) issues.push({editStep: 'legs', level: 'error', text: `${X.name} has a foot with less than ${MIN_WOOD_IN} in of flat contact at the floor.`});
      }
      const connection = seatConnection(X, face, seatFace, under, t);
      seatContacts.push({panel: X.name, length: connection});
      for (const [label, length] of [['floor', edgeLength(ground)], ['seat', connection]] as const) {
        if (length < (inheritsFullSize ? 0.001 : minContact - 0.001)) issues.push({editStep: 'legs', level: 'error', text: inheritsFullSize ? `${X.name} has no ${label} contact in this model.` : `${X.name} has ${(length / IN).toFixed(2)} in of ${label} contact (${MIN_CONTACT_IN * k} in minimum).`});
      }
    }
    for (const [a, b] of ground) {
      if (X.legPose) {
        feet.push([legWorld(X.legPose, [a, 0]), legWorld(X.legPose, [b, 0])]);
        posedSupports.push(...[a, b].flatMap(u => [-t / 2, t / 2].map(v => legWorld(X.legPose!, [u, v]))));
      } else feet.push(X.normal === 'x' ? [[X.offset, a], [X.offset, b]] : [[a, X.offset], [b, X.offset]]);
    }
  }
  const feetCount = feet.length;
  const hull = convexHull(arrangement === 'asymmetrical' ? posedSupports : feet.flatMap(([p, q]) => [p, q, [p[0] + t / 2, p[1] + t / 2] as V2, [q[0] - t / 2, q[1] - t / 2] as V2]));
  const sc = centroid(seat);
  if (hull.length >= 3) {
    const m = hullMargin(hull, sc);
    if (m < 0) issues.push({editStep: 'seat', level: 'error', text: 'The seat\'s middle is outside the feet: it would tip over.'});
    else if (m < 1.5 * IN * k) issues.push({editStep: 'legs', level: 'warn', text: `The feet extend only ${(m / IN).toFixed(1)} in from the seat center in one direction, so it tips easily.`});
    const over = Math.max(...seat.flat().map(q => -hullMargin(hull, q)));
    if (over > 4 * IN * k) issues.push({editStep: 'seat', level: 'warn', text: `The seat overhangs the feet by ${(over / IN).toFixed(1)} in and tips if you sit on that edge.`});
  } else if (feetCount) issues.push({editStep: 'legs', level: 'error', text: 'All the feet are in a line: it would fall over.'});
  if (added.stale) issues.push({level: 'warn', text: `${added.stale} strengthening addition${added.stale === 1 ? ' was' : 's were'} made for an earlier drawing and ${added.stale === 1 ? 'is' : 'are'} not used.`});
  if (methodOf(inp) === 'cnc') {
    // A router cuts slots with its bit: a slot narrower than the bit (plus a little room) cannot be cut at all.
    const bit = bitOf(inp), narrow: number[] = [];
    for (const p of parts) for (const c of p.cuts) for (const l of c) { const w = minWidth(l) + inp.fitMm; if (w < bit + 0.1) narrow.push(w); }
    if (narrow.length) issues.push({editStep: 'material', level: 'error', text: `${narrow.length} slot${narrow.length === 1 ? ' is' : 's are'} ${Math.min(...narrow).toFixed(1)} mm wide, narrower than the ${(bit / IN).toFixed(3).replace(/0+$/, '')} in bit, so the router cannot cut ${narrow.length === 1 ? 'it' : 'them'}. Use a smaller bit${bit > 3.3 ? ' (1/8 in)' : ''} or thicker stock.`});
  }
  return {parts, crossbarPreview, joints, issues, fidelity, feet, feetCount, feetPerPiece: feetPer, seatContacts, seat, heightMm: H, t, added, legTf: leg.tf};
}

/** A positioned leg's top-view footprint before cutouts along its height. */
export function legFootprint(p: Part, t: number): Region {
  const {lo, hi} = bounds(p.body);
  return rectRegion(lo[0], -t / 2, hi[0], t / 2).map(loop => loop.map(point => legWorld(p.legPose!, point)));
}

/** Material of a part: its body less every cut. */
export const material = (p: Part, fit = 0): Region => difference(p.body, ...p.cuts.map(c => (fit ? offset(c, fit / 2, 'Miter') : c)));

export function centroid(r: Region): V2 {
  let A = 0, X = 0, Y = 0;
  for (const l of r) for (let i = 0; i < l.length; i++) {
    const [x0, y0] = l[i], [x1, y1] = l[(i + 1) % l.length], c = x0 * y1 - x1 * y0;
    A += c; X += (x0 + x1) * c; Y += (y0 + y1) * c;
  }
  return A ? [X / (3 * A), Y / (3 * A)] : [0, 0];
}

export function convexHull(pts: V2[]): V2[] {
  const p = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const cr = (o: V2, a: V2, b: V2) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo: V2[] = [], hi: V2[] = [];
  for (const q of p) { while (lo.length >= 2 && cr(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
  for (const q of [...p].reverse()) { while (hi.length >= 2 && cr(hi[hi.length - 2], hi[hi.length - 1], q) <= 0) hi.pop(); hi.push(q); }
  return lo.slice(0, -1).concat(hi.slice(0, -1));
}

/** Signed distance from q to the edge of a counter-clockwise convex hull: positive inside. */
export function hullMargin(hull: V2[], q: V2): number {
  let m = Infinity;
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i], b = hull[(i + 1) % hull.length], L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    m = Math.min(m, ((b[0] - a[0]) * (q[1] - a[1]) - (b[1] - a[1]) * (q[0] - a[0])) / L);
  }
  return m;
}

export const errors = (b: Build) => b.issues.filter(i => i.level === 'error');
export {EPS};
