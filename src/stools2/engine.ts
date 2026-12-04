/**
 * Stools v2: a stool built from two drawings. The seat is the drawn top view, cut as drawn. Every leg piece is the
 * drawn side view, cut as drawn, standing upright under the seat. The layout (which way the pieces stand, how far
 * apart, whether a stretcher joins them) is the only thing the agent chooses; it never changes either outline.
 *
 * Joints come from the geometry, not from the layout:
 *   - an upright whose top edge meets the seat's underside gets through tabs, and the seat gets the mortises;
 *   - two perpendicular uprights that cross mid-length get a cross-lap (one slotted from the top, one from below);
 *   - an upright that ends inside a perpendicular one (a stretcher) gets a flush through tenon and a mortise.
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
  /** How many feet touch the floor. */
  legCount: 2 | 4;
  /** The seat seen from above, inches, y up. */
  seat: Pt[] | null;
  /** One leg piece seen square-on, inches: x across, y up from the floor. */
  leg: Pt[] | null;
}

export type Arrangement = 'parallel' | 'cross' | 'sides4';
export interface Layout {
  arrangement: Arrangement;
  /** Turn the whole base a quarter turn under the seat. */
  turn: boolean;
  /** Centre of the base under the seat, inches, in the seat drawing's frame. */
  cx: number; cy: number;
  /** parallel: distance between the two pieces; sides4: between the two pairs. Inches. */
  spread: number;
  /** sides4: distance between the two legs of a pair. Inches. */
  spread2: number;
  /** parallel: slide both pieces along their length; cross: where the second piece crosses the first. Inches. */
  slide: number;
  /** Mirror the leg drawing (matters only when it is not symmetric). */
  flip: boolean;
  /** A stretcher (shelf) between the pieces: parallel and sides4 only. Inches above the floor. */
  stretcher: {on: boolean; bottom: number; top: number};
  /** Tabs into the seat per stretch of top edge (most). */
  tabs: 1 | 2 | 3;
  /** Uniform scale of the drawn seat (1 = exactly as drawn). */
  seatScale: number;
}

export type Normal = 'x' | 'y' | 'z';
export interface Part {
  id: number;
  name: string;
  role: 'seat' | 'leg' | 'stretcher';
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
  /** The drawing this part was cut from, placed like the part (before tabs and cuts). */
  drawn: Region;
}

export interface Issue {level: 'error' | 'warn'; text: string}
export interface JointInfo {kind: 'tab' | 'tenon' | 'cross-lap'; a: number; b: number; text: string}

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
  t: number;
}

export const DEFAULT_INPUTS: Inputs = {sheetW: 24, sheetH: 48, tMm: 6.0, kerfMm: 0.2, fitMm: 0, heightIn: 17, legCount: 2, seat: null, leg: null};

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
export function prepareLeg(pts: Pt[] | null, seatUnderMm: number): {region: Region; scale: number; cropped: number; note: string | null} | null {
  const raw = drawnRegion(pts);
  if (!raw) return null;
  const a0 = area(raw);
  let r = intersect(raw, rectRegion(-1e5, 0, 1e5, seatUnderMm));
  const cropped = a0 > 0 ? Math.max(0, 1 - area(r) / a0) : 0;
  if (area(r) < 1) r = raw;
  const b = bounds(r), h = b.hi[1] - b.lo[1];
  let scale = 1, note: string | null = cropped > 0.002 ? `Cut ${(cropped * 100).toFixed(1)}% of the drawing at the floor and seat lines.` : null;
  if (b.lo[1] > 0.5 || b.hi[1] < seatUnderMm - 0.5) {
    // It falls short of the floor or the seat: move it down to the floor and scale evenly (shape unchanged) to fit.
    scale = seatUnderMm / h;
    r = r.map(l => l.map(([x, y]) => [x * scale, (y - b.lo[1]) * scale] as V2));
    note = `Scaled the drawing evenly to ${(scale * 100).toFixed(0)}% so it reaches both the floor and the seat.`;
  }
  return {region: region(r), scale, cropped, note};
}

/** Floor contacts of a leg region (intervals along x). Contacts closer than 3 mm count as one. */
export function feetOf(r: Region): [number, number][] {
  const iv = stripIntervals(r, 0, 0, 1);
  const out: [number, number][] = [];
  for (const i of iv) { const last = out[out.length - 1]; if (last && i[0] - last[1] < 3) last[1] = i[1]; else out.push([...i]); }
  return out.filter(([a, b]) => b - a > 2);
}

// ---------------------------------------------------------------- layout

/** Which arrangements make the asked number of feet from pieces with this many feet each. */
export function arrangementsFor(legCount: 2 | 4, feetPerPiece: number): Arrangement[] {
  if (feetPerPiece === 1) return legCount === 2 ? ['parallel', 'cross'] : ['sides4'];
  if (feetPerPiece === 2) return legCount === 4 ? ['cross', 'parallel'] : [];
  return [];
}

export const ARRANGEMENT_LABEL: Record<Arrangement, string> = {
  parallel: 'Two pieces side by side, joined by a stretcher',
  cross: 'Two pieces slotted into a cross',
  sides4: 'Four pieces in two pairs, each pair joined by a stretcher',
};

/** A sensible starting layout, used before the agent answers and whenever there is no agent. */
export function defaultLayout(inp: Inputs): Layout {
  const seat = drawnRegion(inp.seat), H = inp.heightIn * IN, under = H - inp.tMm;
  const leg = prepareLeg(inp.leg, under);
  const feet = leg ? feetOf(leg.region).length : 1;
  const arr = arrangementsFor(inp.legCount, feet)[0] ?? (inp.legCount === 2 ? 'parallel' : 'cross');
  const sb = seat ? bounds(seat) : {lo: [-6 * IN, -6 * IN] as V2, hi: [6 * IN, 6 * IN] as V2};
  const sw = (sb.hi[0] - sb.lo[0]) / IN, sh = (sb.hi[1] - sb.lo[1]) / IN;
  const cx = (sb.lo[0] + sb.hi[0]) / 2 / IN, cy = (sb.lo[1] + sb.hi[1]) / 2 / IN;
  const lb = leg ? bounds(leg.region) : {lo: [-4 * IN, 0] as V2, hi: [4 * IN, under] as V2};
  const legW = (lb.hi[0] - lb.lo[0]) / IN;
  // Pieces stand across the seat's shorter side, so they spread along the longer one.
  const turn = sw < sh;
  const along = turn ? sh : sw, across = turn ? sw : sh;
  const base: Layout = {arrangement: arr, turn, cx: round(cx), cy: round(cy), spread: 0, spread2: 0, slide: 0, flip: false, stretcher: {on: arr !== 'cross', bottom: round(inp.heightIn * 0.35), top: round(inp.heightIn * 0.35 + 3)}, tabs: 2, seatScale: 1};
  if (arr === 'parallel') base.spread = round(Math.max(3, along * 0.62));
  if (arr === 'sides4') { base.spread = round(Math.max(3, across * 0.6)); base.spread2 = round(Math.max(legW + 1, along * 0.6)); }
  return base;
}

const round = (v: number, q = 0.25) => Math.round(v / q) * q;

// ---------------------------------------------------------------- build

interface Upright {name: string; role: 'leg' | 'stretcher'; normal: 'x' | 'y'; offset: number; body: Region}

const mirrorU = (r: Region): Region => r.map(l => l.map(([u, z]) => [-u, z] as V2).reverse());
const shiftU = (r: Region, du: number): Region => r.map(l => l.map(([u, z]) => [u + du, z] as V2));

export function build(inp: Inputs, lay: Layout): Build {
  const issues: Issue[] = [], joints: JointInfo[] = [];
  const t = inp.tMm, H = inp.heightIn * IN, under = H - t;
  if (inp.heightIn < HEIGHT_MIN - 1e-9 || inp.heightIn > HEIGHT_MAX + 1e-9) issues.push({level: 'error', text: `Height ${inp.heightIn} in is outside ${HEIGHT_MIN}–${HEIGHT_MAX} in.`});
  const seatRaw = drawnRegion(inp.seat, IN * lay.seatScale);
  const leg = prepareLeg(inp.leg, under);
  const fidelity: Fidelity = {seatScale: lay.seatScale, legScale: leg?.scale ?? 1, legCropped: leg?.cropped ?? 0, legNote: leg?.note ?? null};
  const empty: Build = {parts: [], joints, issues, fidelity, feet: [], feetCount: 0, feetPerPiece: 0, seat: seatRaw ?? [], heightMm: H, t};
  if (!seatRaw) { issues.push({level: 'error', text: 'Draw the seat first.'}); return empty; }
  if (!leg) { issues.push({level: 'error', text: 'Draw the leg first.'}); return empty; }
  const seat = seatRaw;
  const feetPer = feetOf(leg.region).length;
  if (feetPer === 0) { issues.push({level: 'error', text: 'The leg drawing never touches the floor.'}); return {...empty, feetPerPiece: 0}; }
  const fits = arrangementsFor(inp.legCount, feetPer);
  if (!fits.length) issues.push({level: 'error', text: feetPer === 2 && inp.legCount === 2 ? 'Your leg piece has two feet, so two of them make four legs. Pick 4 legs, or draw a piece with one foot.' : `Your leg piece touches the floor in ${feetPer} places; draw it with one or two feet.`});
  else if (!fits.includes(lay.arrangement)) issues.push({level: 'error', text: `"${ARRANGEMENT_LABEL[lay.arrangement]}" does not give ${inp.legCount} feet with a ${feetPer}-foot piece.`});

  // The base: N is the normal of the main pieces; a quarter turn swaps the axes.
  const N: 'x' | 'y' = lay.turn ? 'y' : 'x', M: 'x' | 'y' = lay.turn ? 'x' : 'y';
  const cx = lay.cx * IN, cy = lay.cy * IN;
  const cN = N === 'x' ? cx : cy, cU = N === 'x' ? cy : cx; // centre along N's normal, and along its plane
  const legBase = lay.flip ? mirrorU(leg.region) : leg.region;
  const ups: Upright[] = [];
  const S = lay.spread * IN, S2 = lay.spread2 * IN, slide = lay.slide * IN;
  const st = lay.stretcher;
  const stretcherBody = (n0: number, n1: number): Region | null => {
    const z0 = Math.max(0, st.bottom * IN), z1 = st.top * IN >= under - 3 ? under : Math.min(under, st.top * IN);
    if (z1 - z0 < 20) { issues.push({level: 'error', text: 'The stretcher is less than 3/4 in tall.'}); return null; }
    return rectRegion(n0, z0, n1, z1);
  };
  if (lay.arrangement === 'parallel') {
    const body = shiftU(legBase, cU + slide);
    ups.push({name: 'Leg A', role: 'leg', normal: N, offset: cN - S / 2, body}, {name: 'Leg B', role: 'leg', normal: N, offset: cN + S / 2, body});
    if (S < t + 20) issues.push({level: 'error', text: 'The two pieces are too close together.'});
    if (st.on) { const b = stretcherBody(cN - S / 2 - t / 2, cN + S / 2 + t / 2); if (b) ups.push({name: 'Stretcher', role: 'stretcher', normal: M, offset: cU + slide, body: b}); }
    else issues.push({level: 'warn', text: 'Without a stretcher the two pieces can rock sideways: only the seat tabs hold them square.'});
  } else if (lay.arrangement === 'cross') {
    ups.push({name: 'Leg A', role: 'leg', normal: N, offset: cN, body: shiftU(legBase, cU)});
    ups.push({name: 'Leg B', role: 'leg', normal: M, offset: cU + slide, body: shiftU(legBase, cN)});
  } else {
    for (const [k, sN] of [[0, -1], [1, 1]] as const) for (const [j, sU] of [[0, -1], [1, 1]] as const) {
      const body = shiftU(sU < 0 ? mirrorU(legBase) : legBase, cU + (sU * S2) / 2);
      ups.push({name: `Leg ${'AB'[k]}${j + 1}`, role: 'leg', normal: N, offset: cN + (sN * S) / 2, body});
    }
    if (S < t + 20) issues.push({level: 'error', text: 'The two pairs are too close together.'});
    if (st.on) for (const sU of [-1, 1]) { const b = stretcherBody(cN - S / 2 - t / 2, cN + S / 2 + t / 2); if (b) ups.push({name: `Stretcher ${sU < 0 ? 1 : 2}`, role: 'stretcher', normal: M, offset: cU + (sU * S2) / 2, body: b}); }
    else issues.push({level: 'warn', text: 'Without stretchers the four legs can fold over: only the seat tabs hold them.'});
    const lw = bounds(leg.region);
    if (S2 < (lw.hi[0] - lw.lo[0]) + 6) issues.push({level: 'error', text: 'The two legs of a pair overlap.'});
  }

  const parts: Part[] = [{id: 0, name: 'Seat', role: 'seat', normal: 'z', offset: H - t / 2, body: seat, cuts: [], grain: 'any', drawn: seat}];
  ups.forEach((u, i) => parts.push({id: i + 1, name: u.name, role: u.role, normal: u.normal, offset: u.offset, body: u.body, cuts: [], grain: 1, drawn: u.body}));
  const P = (i: number) => parts[i + 1];
  const keepTabsOff = new Map<number, [number, number][]>();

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
    const eA = endOf(A, uA), eB = endOf(B, uB);
    const tenon = (X: Part, Y: Part, uX: number, uY: number, side: 1 | -1) => {
      const sh = Math.max(6, (z1 - z0) * 0.2), lo = z0 + sh, hi = z1 - sh;
      const colLo = side > 0 ? uX - t / 2 : uX - t / 2 - 2, colHi = side > 0 ? uX + t / 2 + 2 : uX + t / 2;
      X.body = difference(X.body, rectRegion(colLo, z0 - 1, colHi, lo), rectRegion(colLo, hi, colHi, z1 + 1));
      const mort = rectRegion(uY - t / 2, lo, uY + t / 2, hi);
      Y.cuts.push(mort);
      if (area(difference(offset(mort, EDGE), Y.body)) > 1) issues.push({level: 'error', text: `${Y.name} has too little material round the mortise for ${X.name} (${(lo / IN).toFixed(1)}–${(hi / IN).toFixed(1)} in up). Move the stretcher to where the leg is solid.`});
      joints.push({kind: 'tenon', a: X.id, b: Y.id, text: `${X.name} → ${Y.name}`});
    };
    if (eA && !eB) { tenon(A, B, uA, uB, eA); continue; }
    if (eB && !eA) { tenon(B, A, uB, uA, eB); continue; }
    // Cross-lap: the leg seen first is slotted from below, the other from above.
    const colA = zA.find(([lo, hi]) => lo <= zm && hi >= zm)!, colB = zB.find(([lo, hi]) => lo <= zm && hi >= zm)!;
    A.cuts.push(rectRegion(uA - t / 2, colA[0] - 1, uA + t / 2, zm));
    B.cuts.push(rectRegion(uB - t / 2, zm, uB + t / 2, colB[1] + 1));
    for (const [X, u] of [[A, uA], [B, uB]] as const) keepTabsOff.set(X.id, [...(keepTabsOff.get(X.id) ?? []), [u - t / 2 - EDGE - 3, u + t / 2 + EDGE + 3]]);
    joints.push({kind: 'cross-lap', a: A.id, b: B.id, text: `${A.name} × ${B.name}`});
    if (z1 - z0 < 0.4 * under) issues.push({level: 'warn', text: `${A.name} and ${B.name} overlap only ${((z1 - z0) / IN).toFixed(1)} in where they cross, so the cross is loose.`});
  }

  // Uprights × seat: tabs through the seat.
  for (let i = 0; i < ups.length; i++) {
    const X = P(i);
    let contacts = stripIntervals(X.body, 0, under - 1, under);
    for (const [k0, k1] of keepTabsOff.get(X.id) ?? []) contacts = contacts.flatMap(([a, b]) => [[a, Math.min(b, k0)], [Math.max(a, k1), b]] as [number, number][]).filter(([a, b]) => b - a > 12);
    let placed = 0, outside = 0;
    for (const [a, b] of contacts) {
      const L = b - a, n = Math.max(1, Math.min(lay.tabs, Math.floor(L / 55)));
      const w = Math.min(28, Math.max(10, (L * 0.55) / n));
      for (let k = 0; k < n; k++) {
        const c = a + (L * (k + 0.5)) / n;
        const mort = X.normal === 'x' ? rectRegion(X.offset - t / 2, c - w / 2, X.offset + t / 2, c + w / 2) : rectRegion(c - w / 2, X.offset - t / 2, c + w / 2, X.offset + t / 2);
        if (area(difference(offset(mort, EDGE), seat)) > 1) { outside++; continue; }
        X.body = union(X.body, rectRegion(c - w / 2, under - 1, c + w / 2, H));
        parts[0].cuts.push(mort);
        placed++;
      }
    }
    if (placed) joints.push({kind: 'tab', a: X.id, b: 0, text: `${X.name} → Seat, ${placed} tab${placed === 1 ? '' : 's'}`});
    if (!placed && contacts.length) issues.push({level: 'error', text: `${X.name} is not under the seat: its tabs would come out past the seat's edge.`});
    else if (outside) issues.push({level: 'warn', text: `${outside} of ${X.name}'s tabs would be too near the seat's edge, so they were left off.`});
    if (X.role === 'leg' && !contacts.length) issues.push({level: 'error', text: `${X.name} does not reach the seat.`});
    if (X.role === 'stretcher' && !joints.some(j => j.kind === 'tenon' && j.a === X.id)) issues.push({level: 'error', text: `${X.name} does not meet the legs: move it to where they are solid.`});
  }

  // Feet and footing.
  const feet: [V2, V2][] = [];
  for (const X of parts) if (X.role === 'leg') for (const [a, b] of feetOf(X.body)) {
    feet.push(X.normal === 'x' ? [[X.offset, a], [X.offset, b]] : [[a, X.offset], [b, X.offset]]);
  }
  const feetCount = feet.length;
  if (fits.length && feetCount !== inp.legCount) issues.push({level: 'warn', text: `This makes ${feetCount} feet on the floor, not ${inp.legCount}.`});
  const hull = convexHull(feet.flatMap(([p, q]) => [p, q, [p[0] + t / 2, p[1] + t / 2] as V2, [q[0] - t / 2, q[1] - t / 2] as V2]));
  const sc = centroid(seat);
  if (hull.length >= 3) {
    const m = hullMargin(hull, sc);
    if (m < 0) issues.push({level: 'error', text: 'The seat\'s middle is outside the feet: it would tip over.'});
    else if (m < 1.5 * IN) issues.push({level: 'warn', text: `The feet are only ${(m / IN).toFixed(1)} in from under the seat's middle in one direction, so it tips easily that way.`});
    const over = Math.max(...seat.flat().map(q => -hullMargin(hull, q)));
    if (over > 4 * IN) issues.push({level: 'warn', text: `The seat reaches ${(over / IN).toFixed(1)} in past the feet; sitting on that edge would tip it.`});
  } else if (feetCount) issues.push({level: 'error', text: 'All the feet are in a line: it would fall over.'});
  return {parts, joints, issues, fidelity, feet, feetCount, feetPerPiece: feetPer, seat, heightMm: H, t};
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
