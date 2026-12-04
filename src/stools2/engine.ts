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
import type {V2} from '../slots/math.js';
import {area, bounds, difference, intersect, offset, rectRegion, region, stripIntervals, union, type Region} from '../flatpack/region.js';

export const IN = 25.4;
export type Pt = [number, number];
export const HEIGHT_MIN = 16, HEIGHT_MAX = 18;

export interface Inputs {
  /** Sheet size, inches. */
  sheetW: number; sheetH: number;
  /** Measured plywood thickness, laser kerf and joint fit, mm. Fit is added to every slot's width (tight: about 0). */
  tMm: number; kerfMm: number; fitMm: number;
  /** Seat top above the floor, inches (16–18). */
  heightIn: number;
  /** Parallel: the drawn pane and its mirror stand side by side. Crossed: two of it slot into a cross. */
  structure: Structure;
  /** The seat seen from above, inches, y up. */
  seat: Pt[] | null;
  /** One leg piece seen square-on, inches: x across, y up from the floor. */
  leg: Pt[] | null;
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
export interface Addition {target: Target; kind: 'thicken' | 'fill'; at: Pt; r: number; amount: number; sig: string}
export interface Protect {target: Target; box: [number, number, number, number]; sig: string}

/** A short fingerprint of a drawing, so additions and protected areas know when it was redrawn. */
export function drawSig(pts: Pt[] | null): string {
  if (!pts) return '';
  let h = 2166136261;
  for (const [x, y] of pts) for (const v of [x, y]) { h ^= Math.round(v * 1000); h = Math.imul(h, 16777619) >>> 0; }
  return `${pts.length}:${h.toString(36)}`;
}

export type Structure = 'parallel' | 'crossed';
export type Arrangement = 'parallel' | 'cross';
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
  stretcher: {on: boolean; bottom: number; top: number};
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
}

export interface Issue {level: 'error' | 'warn'; text: string}
export interface JointInfo {kind: 'tab' | 'tenon' | 'tusk' | 'cross-lap'; a: number; b: number; text: string}

export interface Fidelity {
  seatScale: number;
  /** Uniform scale applied to the leg drawing so it reaches both the floor and the seat. */
  legScale: number;
  /** Share of the drawn leg's area cut away because it went past the floor or seat line. */
  legCropped: number;
  legNote: string | null;
}

export interface Build {
  parts: Part[];
  joints: JointInfo[];
  issues: Issue[];
  fidelity: Fidelity;
  /** Floor contacts of the leg pieces, world xy segments, mm. */
  feet: [V2, V2][];
  feetCount: number;
  feetPerPiece: number;
  /** Seat outline, world xy, mm. */
  seat: Region;
  heightMm: number;
  /** Material added by fortification, in each drawing's frame (mm), and additions that could not be used. */
  added: {seat: Region; leg: Region; rejected: string[]; stale: number; used: number};
  /** Pad inches → millimetres for each drawing (leg: as prepared; seat: with the seat scale). */
  legTf: LegTf | null;
  t: number;
}

export const DEFAULT_INPUTS: Inputs = {sheetW: 24, sheetH: 48, tMm: 6.0, kerfMm: 0.2, fitMm: 0, heightIn: 17, structure: 'parallel', seat: null, leg: null};

/** Designs saved before the structure choice had a leg count: 2 was side by side, 4 a cross. */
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
export function drawnRegion(pts: Pt[] | null, scale = IN): Region | null {
  if (!pts || pts.length < 3) return null;
  const r = region([pts.map(([x, y]) => [x * scale, y * scale] as V2)]);
  return area(r) > 1 ? r : null;
}

/** Do any two edges of the closed loop cross? */
export function selfCrosses(pts: Pt[]): boolean {
  const n = pts.length;
  const cross = (a: Pt, b: Pt, c: Pt) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  for (let i = 0; i < n; i++) {
    const a = pts[i], b = pts[(i + 1) % n];
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const c = pts[j], d = pts[(j + 1) % n];
      const d1 = cross(a, b, c), d2 = cross(a, b, d), d3 = cross(c, d, a), d4 = cross(c, d, b);
      if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return true;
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
    const [ax, ay] = pts[i], [bx, by] = pts[j], L = Math.hypot(bx - ax, by - ay) || 1e-9;
    let best = -1, bi = -1;
    for (let k = i + 1; k < j; k++) {
      const d = Math.abs((bx - ax) * (ay - pts[k][1]) - (ax - pts[k][0]) * (by - ay)) / L;
      if (d > best) { best = d; bi = k; }
    }
    if (best > eps) { keep[bi] = 1; stack.push([i, bi], [bi, j]); }
  }
  return pts.filter((_, k) => keep[k]);
}

/** Leg drawing into a leg region: cut at the floor and the seat's underside, or scaled evenly to reach both. */
/** Pad inches → the prepared leg's millimetres: q = ((x·IN)·scale, (y·IN − lo)·scale). */
export interface LegTf {scale: number; lo: number}
export const legPt = (tf: LegTf, [x, y]: Pt): V2 => [x * IN * tf.scale, (y * IN - tf.lo) * tf.scale];

export function prepareLeg(pts: Pt[] | null, seatUnderMm: number): {region: Region; scale: number; cropped: number; note: string | null; tf: LegTf} | null {
  const raw = drawnRegion(pts);
  if (!raw) return null;
  const a0 = area(raw);
  let r = intersect(raw, rectRegion(-1e5, 0, 1e5, seatUnderMm));
  const cropped = a0 > 0 ? Math.max(0, 1 - area(r) / a0) : 0;
  if (area(r) < 1) r = raw;
  const b = bounds(r), h = b.hi[1] - b.lo[1];
  let scale = 1, lo = 0, note: string | null = cropped > 0.002 ? `Cut ${(cropped * 100).toFixed(1)}% of the drawing at the floor and seat lines.` : null;
  if (b.lo[1] > 0.5 || b.hi[1] < seatUnderMm - 0.5) {
    // It falls short of the floor or the seat: move it down to the floor and scale evenly (shape unchanged) to fit.
    scale = seatUnderMm / h; lo = b.lo[1];
    r = r.map(l => l.map(([x, y]) => [x * scale, (y - b.lo[1]) * scale] as V2));
    note = `Scaled the drawing evenly to ${(scale * 100).toFixed(0)}% so it reaches both the floor and the seat.`;
  }
  return {region: region(r), scale, cropped, note, tf: {scale, lo}};
}

/**
 * Additions on top of a drawing (mm, the drawing's own frame): each is clipped to its circle, kept out of every
 * protected box, and (for a leg) kept between the floor and the seat line. One that would change how many feet the
 * leg has is refused. Stale ones (made for an earlier drawing) are skipped.
 */
export function applyAdds(base: Region, target: Target, inp: Inputs, map: (p: Pt) => V2, unit: number, sig: string, band?: [number, number]): {region: Region; added: Region; rejected: string[]; stale: number; used: number} {
  const adds = (inp.adds ?? []).filter(a => a.target === target);
  const boxes = (inp.protect ?? []).filter(p => p.target === target && p.sig === sig).map(p => { const a = map([p.box[0], p.box[1]]), b = map([p.box[2], p.box[3]]); return rectRegion(a[0], a[1], b[0], b[1]); });
  let cur = base, stale = 0, used = 0;
  const rejected: string[] = [];
  const feet0 = target === 'leg' ? feetOf(base).length : 0;
  for (const a of adds) {
    if (a.sig !== sig) { stale++; continue; }
    const c = map(a.at), R0 = Math.max(1, a.r * unit), d = Math.max(0.5, a.amount * unit);
    const grown = a.kind === 'thicken' ? offset(cur, d, 'Round', 24) : offset(offset(cur, d, 'Round', 24), -d, 'Round', 24);
    let piece = difference(intersect(grown, circleRegion(R0, c[0], c[1])), cur, ...boxes);
    if (band) piece = intersect(piece, rectRegion(-1e5, band[0], 1e5, band[1]));
    if (area(piece) < 1) { rejected.push(`${a.kind} at (${a.at[0].toFixed(1)}, ${a.at[1].toFixed(1)}) adds nothing outside the protected areas`); continue; }
    const next = union(cur, piece);
    if (target === 'leg' && feetOf(next).length !== feet0) { rejected.push(`${a.kind} at (${a.at[0].toFixed(1)}, ${a.at[1].toFixed(1)}) would change how many feet the leg has`); continue; }
    cur = next; used++;
  }
  return {region: cur, added: used ? difference(cur, base) : [], rejected, stale, used};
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

// ---------------------------------------------------------------- seat presets

export type SeatShapeKind = 'circle' | 'square' | 'triangle';
export interface SeatShape {kind: SeatShapeKind; /** Overall width, inches. */ size: number; /** Corner radius, inches. */ radius: number}

/** Largest corner radius a shape of this size can take (just under its inradius). */
export function maxRadius(kind: SeatShapeKind, size: number): number {
  if (kind === 'circle') return 0;
  const n = kind === 'square' ? 4 : 3, R = kind === 'square' ? size / 2 / Math.cos(Math.PI / 4) : size / Math.sqrt(3);
  return Math.max(0, R * Math.cos(Math.PI / n) * 0.95);
}

/**
 * A regular seat outline in inches, centred on the origin: a circle of diameter `size`, or a square or triangle
 * (point to the back, flat edge to the front) `size` wide with every corner rounded to `radius`. A rounded corner is
 * the polygon shrunk by the radius and grown back round, so the straight edges stay where they were.
 */
export function seatShapePoints(sh: SeatShape): Pt[] {
  if (sh.kind === 'circle') return Array.from({length: 96}, (_, k) => [(sh.size / 2) * Math.cos((2 * Math.PI * k) / 96), (sh.size / 2) * Math.sin((2 * Math.PI * k) / 96)] as Pt);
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

export const arrangementOf = (st: Structure): Arrangement => (st === 'crossed' ? 'cross' : 'parallel');

/** A sensible starting layout, used before the agent answers and whenever there is no agent. */
export function defaultLayout(inp: Inputs): Layout {
  const seat = drawnRegion(inp.seat);
  const arr = arrangementOf(inp.structure);
  const sb = seat ? bounds(seat) : {lo: [-6 * IN, -6 * IN] as V2, hi: [6 * IN, 6 * IN] as V2};
  const sw = (sb.hi[0] - sb.lo[0]) / IN, sh = (sb.hi[1] - sb.lo[1]) / IN;
  const cx = (sb.lo[0] + sb.hi[0]) / 2 / IN, cy = (sb.lo[1] + sb.hi[1]) / 2 / IN;
  // Pieces stand across the seat's shorter side, so they spread along the longer one.
  const turn = sw < sh;
  const along = turn ? sh : sw;
  return {arrangement: arr, turn, cx: round(cx), cy: round(cy), spread: arr === 'parallel' ? round(Math.max(3, along * 0.62)) : 0, spread2: 0, slide: 0, flip: false,
    stretcher: {on: arr === 'parallel', bottom: round(inp.heightIn * 0.35), top: round(inp.heightIn * 0.35 + 3)}, tusk: arr === 'parallel', tabs: 2, seatScale: 1};
}

const round = (v: number, q = 0.25) => Math.round(v / q) * q;

// ---------------------------------------------------------------- build

interface Upright {name: string; role: 'leg' | 'stretcher'; normal: 'x' | 'y'; offset: number; body: Region; drawn?: Region; shift?: number}

const mirrorU = (r: Region): Region => r.map(l => l.map(([u, z]) => [-u, z] as V2).reverse());
const shiftU = (r: Region, du: number): Region => r.map(l => l.map(([u, z]) => [u + du, z] as V2));

/**
 * A scale model of the stool: drawings and layout scaled by k (0.25 for 1:4), cut from a sheet tModel mm thick.
 * Build it with build(model.inp, model.lay, {k}) so joint sizes (tabs, keys, margins) shrink to suit while slots
 * stay exactly the model sheet's thickness.
 */
export function scaleModel(inp: Inputs, lay: Layout, k: number, tModel: number): {inp: Inputs; lay: Layout} {
  const sc = (p: Pt[] | null) => (p ? p.map(([x, y]) => [x * k, y * k] as Pt) : p);
  const seat = sc(inp.seat), leg = sc(inp.leg);
  const sigOf = (t: Target, old: string) => (old === drawSig(t === 'seat' ? inp.seat : inp.leg) ? drawSig(t === 'seat' ? seat : leg) : old);
  const adds = inp.adds?.map(a => ({...a, at: [a.at[0] * k, a.at[1] * k] as Pt, r: a.r * k, amount: a.amount * k, sig: sigOf(a.target, a.sig)}));
  const protect = inp.protect?.map(p => ({...p, box: p.box.map(v => v * k) as Protect['box'], sig: sigOf(p.target, p.sig)}));
  return {
    inp: {...inp, tMm: tModel, seat, leg, heightIn: inp.heightIn * k, adds, protect},
    lay: {...lay, cx: lay.cx * k, cy: lay.cy * k, spread: lay.spread * k, spread2: lay.spread2 * k, slide: lay.slide * k, stretcher: {...lay.stretcher, bottom: lay.stretcher.bottom * k, top: lay.stretcher.top * k}},
  };
}

/** opts.k: build a scale model (sizes of joints and checks scale with it; see scaleModel). */
export function build(inp: Inputs, lay: Layout, opts: {k?: number} = {}): Build {
  const issues: Issue[] = [], joints: JointInfo[] = [];
  const t = inp.tMm, H = inp.heightIn * IN, under = H - t;
  const k = opts.k ?? 1, E = k === 1 ? EDGE : Math.max(EDGE * k, t);
  const TK = {hole: TUSK.hole * k, inset: TUSK.inset * k, beyond: TUSK.beyond * k, taper: TUSK.taper * k, keyOut: TUSK.keyOut * k};
  if (k === 1 && inp.heightIn < HEIGHT_MIN - 1e-9 || inp.heightIn > HEIGHT_MAX + 1e-9) issues.push({level: 'error', text: `Height ${inp.heightIn} in is outside ${HEIGHT_MIN}–${HEIGHT_MAX} in.`});
  const seatRaw = drawnRegion(inp.seat, IN * lay.seatScale);
  const leg = prepareLeg(inp.leg, under);
  const fidelity: Fidelity = {seatScale: lay.seatScale, legScale: leg?.scale ?? 1, legCropped: leg?.cropped ?? 0, legNote: leg?.note ?? null};
  const noAdds = {seat: [] as Region, leg: [] as Region, rejected: [] as string[], stale: 0, used: 0};
  const empty: Build = {parts: [], joints, issues, fidelity, feet: [], feetCount: 0, feetPerPiece: 0, seat: seatRaw ?? [], heightMm: H, t, added: noAdds, legTf: leg?.tf ?? null};
  if (!seatRaw) { issues.push({level: 'error', text: 'Draw the seat first.'}); return empty; }
  if (!leg) { issues.push({level: 'error', text: 'Draw the leg first.'}); return empty; }
  const sk = IN * lay.seatScale;
  const seatA = applyAdds(seatRaw, 'seat', inp, ([x, y]) => [x * sk, y * sk], sk, drawSig(inp.seat));
  const legA = applyAdds(leg.region, 'leg', inp, p => legPt(leg.tf, p), IN * leg.tf.scale, drawSig(inp.leg), [0, under]);
  const seat = seatA.region, legRegion = legA.region;
  const added = {seat: seatA.added, leg: legA.added, rejected: [...seatA.rejected, ...legA.rejected], stale: seatA.stale + legA.stale, used: seatA.used + legA.used};
  const feetPer = feetOf(leg.region).length;
  if (feetPer === 0) { issues.push({level: 'error', text: 'The leg drawing never touches the floor.'}); return {...empty, feetPerPiece: 0}; }
  const arrangement = arrangementOf(inp.structure);

  // The base: N is the normal of the main pieces; a quarter turn swaps the axes.
  const N: 'x' | 'y' = lay.turn ? 'y' : 'x', M: 'x' | 'y' = lay.turn ? 'x' : 'y';
  const cx = lay.cx * IN, cy = lay.cy * IN;
  const cN = N === 'x' ? cx : cy, cU = N === 'x' ? cy : cx; // centre along N's normal, and along its plane
  const legBase = lay.flip ? mirrorU(legRegion) : legRegion;
  const legDrawn = lay.flip ? mirrorU(leg.region) : leg.region;
  const ups: Upright[] = [];
  const S = lay.spread * IN, slide = lay.slide * IN;
  const st = lay.stretcher;
  const stretcherBody = (n0: number, n1: number): Region | null => {
    const z0 = Math.max(0, st.bottom * IN), z1 = st.top * IN >= under - 3 * k ? under : Math.min(under, st.top * IN);
    if (z1 - z0 < 20 * k) { issues.push({level: 'error', text: 'The stretcher is less than 3/4 in tall.'}); return null; }
    return rectRegion(n0, z0, n1, z1);
  };
  const tusk = arrangement === 'parallel' && st.on && lay.tusk;
  if (arrangement === 'parallel') {
    // The pane and its mirror: the second is the first turned over, so seen from one side both show the drawing.
    const body = shiftU(legBase, cU + slide), drawn = shiftU(legDrawn, cU + slide), shift = cU + slide;
    ups.push({name: 'Leg A', role: 'leg', normal: N, offset: cN - S / 2, body, drawn, shift}, {name: 'Leg B', role: 'leg', normal: N, offset: cN + S / 2, body, drawn, shift});
    if (S < t + 20 * k) issues.push({level: 'error', text: 'The two pieces are too close together.'});
    const out = t / 2 + (tusk ? tuskProtrusion() * k : 0);
    if (st.on) { const b = stretcherBody(cN - S / 2 - out, cN + S / 2 + out); if (b) ups.push({name: 'Stretcher', role: 'stretcher', normal: M, offset: cU + slide, body: b}); }
    else issues.push({level: 'warn', text: 'Without a stretcher the two pieces can rock sideways: only the seat tabs hold them square.'});
  } else {
    ups.push({name: 'Leg A', role: 'leg', normal: N, offset: cN, body: shiftU(legBase, cU), drawn: shiftU(legDrawn, cU), shift: cU});
    ups.push({name: 'Leg B', role: 'leg', normal: M, offset: cU + slide, body: shiftU(legBase, cN), drawn: shiftU(legDrawn, cN), shift: cN});
  }

  const parts: Part[] = [{id: 0, name: 'Seat', role: 'seat', normal: 'z', offset: H - t / 2, body: seat, cuts: [], grain: 'any', drawn: seatRaw}];
  ups.forEach((u, i) => parts.push({id: i + 1, name: u.name, role: u.role, normal: u.normal, offset: u.offset, body: u.body, cuts: [], grain: 1, drawn: u.drawn ?? u.body, ...(u.shift !== undefined ? {frame: {shift: u.shift, mirror: lay.flip}} : {})}));
  const P = (i: number) => parts[i + 1];
  const keepTabsOff = new Map<number, [number, number][]>();
  const keys: {name: string; z: number; body: Region}[] = [];

  // Upright × upright: cross-laps and tenons.
  for (let i = 0; i < ups.length; i++) for (let j = i + 1; j < ups.length; j++) {
    const A = P(i), B = P(j);
    if (A.normal === B.normal) {
      if (Math.abs(A.offset - B.offset) < t + 1) {
        const a = bounds(A.body), b = bounds(B.body);
        if (a.lo[0] < b.hi[0] - 1 && b.lo[0] < a.hi[0] - 1) issues.push({level: 'error', text: `${A.name} and ${B.name} occupy the same place.`});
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
      X.body = difference(X.body, rectRegion(c0, z0 - 1, c1, lo), rectRegion(c0, hi, c1, z1 + 1));
      const mort = rectRegion(uY - t / 2, lo, uY + t / 2, hi);
      Y.cuts.push(mort);
      if (area(difference(offset(mort, E), Y.body)) > 1) issues.push({level: 'error', text: `${Y.name} has too little material round the mortise for ${X.name} (${(lo / IN).toFixed(1)}–${(hi / IN).toFixed(1)} in up). Move the stretcher to where the leg is solid.`});
      if (!tusk) { joints.push({kind: 'tenon', a: X.id, b: Y.id, text: `${X.name} → ${Y.name}`}); return; }
      // Keyed tusk: a slot through the tenon just outside the leg (starting a hair inside its outer face, so the key
      // bears on the leg and pulls the tenon out tight), and a tapered key driven through it.
      const face = uX + side * (t / 2), zc = (lo + hi) / 2;
      if (hi - lo < t + 2 * E) issues.push({level: 'error', text: `The stretcher is too short for keyed tenons: make it at least ${(((t + 2 * E) / 0.6 + 2) / IN).toFixed(1)} in tall, or turn the keys off.`});
      const edge = face - side * TK.inset, h1 = edge + side * TK.hole;
      X.cuts.push(rectRegion(Math.min(edge, h1), zc - t / 2, Math.max(edge, h1), zc + t / 2));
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
    for (const [X, u] of [[A, uA], [B, uB]] as const) keepTabsOff.set(X.id, [...(keepTabsOff.get(X.id) ?? []), [u - t / 2 - E - 3 * k, u + t / 2 + E + 3 * k]]);
    joints.push({kind: 'cross-lap', a: A.id, b: B.id, text: `${A.name} × ${B.name}`});
    if (z1 - z0 < 0.4 * under) issues.push({level: 'warn', text: `${A.name} and ${B.name} overlap only ${((z1 - z0) / IN).toFixed(1)} in where they cross, so the cross is loose.`});
  }

  // Uprights × seat: tabs through the seat.
  for (let i = 0; i < ups.length; i++) {
    const X = P(i);
    let contacts = stripIntervals(X.body, 0, under - 1, under);
    for (const [k0, k1] of keepTabsOff.get(X.id) ?? []) contacts = contacts.flatMap(([a, b]) => [[a, Math.min(b, k0)], [Math.max(a, k1), b]] as [number, number][]).filter(([a, b]) => b - a > 12 * k);
    let placed = 0, outside = 0;
    for (const [a, b] of contacts) {
      const L = b - a, n = Math.max(1, Math.min(lay.tabs, Math.floor(L / (55 * k))));
      const w = Math.min(28 * k, Math.max(Math.max(10 * k, t), (L * 0.55) / n));
      for (let k = 0; k < n; k++) {
        const c = a + (L * (k + 0.5)) / n;
        const mort = X.normal === 'x' ? rectRegion(X.offset - t / 2, c - w / 2, X.offset + t / 2, c + w / 2) : rectRegion(c - w / 2, X.offset - t / 2, c + w / 2, X.offset + t / 2);
        if (area(difference(offset(mort, E), seat)) > 1) { outside++; continue; }
        X.body = union(X.body, rectRegion(c - w / 2, under - 1, c + w / 2, H));
        parts[0].cuts.push(mort);
        placed++;
      }
    }
    if (placed) joints.push({kind: 'tab', a: X.id, b: 0, text: `${X.name} → Seat, ${placed} tab${placed === 1 ? '' : 's'}`});
    if (!placed && contacts.length) issues.push({level: 'error', text: `${X.name} is not under the seat: its tabs would come out past the seat's edge.`});
    else if (outside) issues.push({level: 'warn', text: `${outside} of ${X.name}'s tabs would be too near the seat's edge, so they were left off.`});
    if (X.role === 'leg' && !contacts.length) issues.push({level: 'error', text: `${X.name} does not reach the seat.`});
    if (X.role === 'stretcher' && !joints.some(j => (j.kind === 'tenon' || j.kind === 'tusk') && j.a === X.id)) issues.push({level: 'error', text: `${X.name} does not meet the legs: move it to where they are solid.`});
  }

  for (const k of keys) parts.push({id: parts.length, name: k.name, role: 'key', normal: 'z', offset: k.z, body: k.body, cuts: [], grain: 0, drawn: k.body});

  // Feet and footing.
  const feet: [V2, V2][] = [];
  for (const X of parts) if (X.role === 'leg') for (const [a, b] of feetOf(X.body)) {
    feet.push(X.normal === 'x' ? [[X.offset, a], [X.offset, b]] : [[a, X.offset], [b, X.offset]]);
  }
  const feetCount = feet.length;
  const hull = convexHull(feet.flatMap(([p, q]) => [p, q, [p[0] + t / 2, p[1] + t / 2] as V2, [q[0] - t / 2, q[1] - t / 2] as V2]));
  const sc = centroid(seat);
  if (hull.length >= 3) {
    const m = hullMargin(hull, sc);
    if (m < 0) issues.push({level: 'error', text: 'The seat\'s middle is outside the feet: it would tip over.'});
    else if (m < 1.5 * IN * k) issues.push({level: 'warn', text: `The feet are only ${(m / IN).toFixed(1)} in from under the seat's middle in one direction, so it tips easily that way.`});
    const over = Math.max(...seat.flat().map(q => -hullMargin(hull, q)));
    if (over > 4 * IN * k) issues.push({level: 'warn', text: `The seat reaches ${(over / IN).toFixed(1)} in past the feet; sitting on that edge would tip it.`});
  } else if (feetCount) issues.push({level: 'error', text: 'All the feet are in a line: it would fall over.'});
  if (added.stale) issues.push({level: 'warn', text: `${added.stale} strengthening addition${added.stale === 1 ? ' was' : 's were'} made for an earlier drawing and ${added.stale === 1 ? 'is' : 'are'} not used.`});
  return {parts, joints, issues, fidelity, feet, feetCount, feetPerPiece: feetPer, seat, heightMm: H, t, added, legTf: leg.tf};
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
