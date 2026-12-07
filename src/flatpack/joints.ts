/**
 * The joint inventory. Plates are drawn overlapping where they meet, as if the stool were carved from solid; a joint
 * resolves one such overlap into interlocking cuts.
 *
 *   cross-lap     two plates pass through each other; each gets a slit half way, from opposite edges. Slides
 *                 together along the line where they cross.
 *   through-tab   the guest ends in (or just past) the host; the guest keeps tabs, the host gets matching holes.
 *                 The guest slides in along the host's normal; its shoulders stop it.
 *   seat-capture  a through-tab whose host is horizontal (a seat above, or a base plate below).
 *   tusk-tenon    a through-tab whose tenon runs past the host and is locked by a wedge cut from the same sheet,
 *                 driven through a hole in the tenon. Cuts are perpendicular to the sheet, so the wedge travels
 *                 along the tenon plate's normal: gravity drives it home only when the tenon plate lies flat.
 *
 * Square-on plates only, so every joint is a 90° crossing and every slit is tight. Each joint also declares which
 * relative motions it stops (with a stiffness), what it can carry, and the inside corners its fit needs sharp (a
 * router puts relief cuts there). Stiffnesses and capacities are estimates marked UNCALIBRATED until coupons.
 *
 * Every plate-to-plate joint here is a hinge about its crossing line: the contacts that resist turning about that
 * line lie within one sheet thickness of it. The strength model treats that rotation as weak, so rigidity has to
 * come from how joints are arranged, never from one joint alone.
 */
import type {V2, V3} from '../slots/math.js';
import {bearingStrength, designShear, plyFor, type JointTypeId, type MachineProfile} from './machine.js';
import {AX, PLANE, localIndex, material, third, toWorld, touch, unit, type Axis, type CutKind, type FlatPart, type PartRole} from './part.js';
import {area, difference, intersect, rectRegion, stripIntervals, type Region} from './region.js';

export type DOF = 'tx' | 'ty' | 'tz' | 'rx' | 'ry' | 'rz';

/** An edge of p crushed by a force along `dir`: along its grain or across it ('any' counts as across). */
export const edgeOf = (p: FlatPart, dir: Axis): 'edge-along' | 'edge-across' => (p.grain !== 'any' && PLANE[p.normal][p.grain] === dir ? 'edge-along' : 'edge-across');
/** 'pos': blocked when the guest moves (or turns) toward + relative to the host; 'neg' the reverse; 'weak': a hinge. */
export type Sense = 'both' | 'pos' | 'neg' | 'weak';
export interface Restraint {dof: DOF; sense: Sense; k: number; kSource: 'coupon' | 'UNCALIBRATED'}
export interface Capacity {mode: string; value: number; units: 'N' | 'N·m'; source: 'coupon' | 'UNCALIBRATED'; basis: string}
export interface Issue {level: 'error' | 'warn'; code: string; text: string; parts?: number[]; joint?: number}

export interface Joint {
  id: number;
  type: JointTypeId;
  /** For a cross-lap, host and guest are just the first and second plate. */
  host: number;
  guest: number;
  wedge?: number;
  l: Axis;
  nH: Axis;
  nG: Axis;
  center: V3;
  span: [number, number];
  /** Tabs (or the crossing, for a cross-lap) along l: centre and width. */
  tabs: {c: number; w: number}[];
  /** Unit motion of the guest relative to the host that seats the joint. */
  insertion: V3;
  /** Unit motion of the wedge relative to the guest. */
  wedgeInsertion?: V3;
  gravityLocked?: boolean;
  restrains: Restraint[];
  capacity: Capacity[];
  /** Inside corners a router must relieve: into is the dogbone's diagonal, along the T-bone's wall direction. */
  fitCorners: FitCorner[];
}

export interface JointOpts {tabs?: number; width?: number; at?: number[]; tusk?: number; wedgeWidth?: number}

/** Effective contact stiffness per mm of contact length, N/mm/mm. UNCALIBRATED. */
export const K_CONTACT = 500;

const EPS = 1e-4;
const BIG = 1e5;

interface Bar {
  l: Axis; lo: number; hi: number;
  /** Intervals along l where host / guest material sits in the other's slab, and their overlap. */
  ih: [number, number][]; ig: [number, number][]; overlap: [number, number][];
}

/** A rectangle in a plate's own drawing coordinates from ranges on world axes (the plate's two in-plane axes). */
function rectIn(p: FlatPart, ranges: Partial<Record<Axis, [number, number]>>): Region {
  const lo: V2 = [-BIG, -BIG], hi: V2 = [BIG, BIG];
  for (const [w, r] of Object.entries(ranges) as [Axis, [number, number]][]) {
    if (w === p.normal) continue;
    const i = localIndex(p.normal, w);
    lo[i] = Math.min(r[0], r[1]); hi[i] = Math.max(r[0], r[1]);
  }
  return rectRegion(lo[0], lo[1], hi[0], hi[1]);
}

const slab = (p: FlatPart): [number, number] => [p.offset - p.t / 2, p.offset + p.t / 2];

function bar(H: FlatPart, G: FlatPart): Bar {
  const l = third(H.normal, G.normal);
  const [gLo, gHi] = slab(G), [hLo, hHi] = slab(H);
  const ih = stripIntervals(material(H), localIndex(H.normal, l), gLo, gHi);
  const ig = stripIntervals(material(G), localIndex(G.normal, l), hLo, hHi);
  const overlap: [number, number][] = [];
  for (const [a0, a1] of ih) for (const [b0, b1] of ig) {
    const lo = Math.max(a0, b0), hi = Math.min(a1, b1);
    if (hi - lo > EPS) overlap.push([lo, hi]);
  }
  return {l, lo: Math.min(...overlap.map(o => o[0])), hi: Math.max(...overlap.map(o => o[1])), ih, ig, overlap};
}

const containing = (iv: [number, number][], o: [number, number]) => iv.find(([a, b]) => a <= o[0] + EPS && b >= o[1] - EPS)!;

function perpendicular(A: FlatPart, B: FlatPart) {
  if (A.normal === B.normal) throw new Error(`${A.name} and ${B.name} are parallel; a joint needs plates at 90°`);
}

const signedUnit = (a: Axis, s: number): V3 => { const u = unit(a); return [u[0] * s || 0, u[1] * s || 0, u[2] * s || 0]; };

/** Stiffness of contact spread along L: translation, the two stiff rotations, and the hinge about the crossing line. */
function stiffness(L: number, t: number) {
  const kt = K_CONTACT * L;
  return {kt, kr: (K_CONTACT * L ** 3) / 12, kh: (K_CONTACT * L * t * t) / 4};
}

function restraints(type: JointTypeId, nH: Axis, nG: Axis, l: Axis, insertion: V3, L: number, t: number): Restraint[] {
  const {kt, kr, kh} = stiffness(L, t), U = 'UNCALIBRATED' as const;
  const into = (a: Axis): Sense => (insertion[AX[a]] > 0 ? 'pos' : 'neg');
  const r: Restraint[] = [];
  if (type === 'cross-lap') {
    // The slit bottoms meet on a t × t patch at the crossing, not along the slit: their spring is that patch's.
    r.push({dof: `t${nH}` as DOF, sense: 'both', k: kt, kSource: U}, {dof: `t${nG}` as DOF, sense: 'both', k: kt, kSource: U}, {dof: `t${l}` as DOF, sense: into(l), k: K_CONTACT * t, kSource: U});
  } else {
    r.push({dof: `t${nH}` as DOF, sense: type === 'tusk-tenon' ? 'both' : into(nH), k: kt, kSource: U}, {dof: `t${nG}` as DOF, sense: 'both', k: kt, kSource: U}, {dof: `t${l}` as DOF, sense: 'both', k: kt, kSource: U});
  }
  r.push({dof: `r${l}` as DOF, sense: 'weak', k: kh, kSource: U}, {dof: `r${nH}` as DOF, sense: 'both', k: kr, kSource: U}, {dof: `r${nG}` as DOF, sense: 'both', k: kr, kSource: U});
  return r;
}

export interface FitCorner {part: number; at: V2; into: V2; along?: V2}

/** Corners of a rectangular cut [lo..hi] in local coords that lie inside the part's material (concave for it). */
function rectCorners(p: FlatPart, cut: Region, before: Region): FitCorner[] {
  const [l] = cut, out: FitCorner[] = [];
  const cx = (l[0][0] + l[2][0]) / 2, cy = (l[0][1] + l[2][1]) / 2, w = Math.abs(l[2][0] - l[0][0]), h = Math.abs(l[2][1] - l[0][1]);
  for (const q of l) {
    // The corner needs relief only if material surrounds it (it is an inside corner of what remains).
    const probe = rectRegion(q[0] - 0.5, q[1] - 0.5, q[0] + 0.5, q[1] + 0.5);
    if (area(intersect(before, probe)) < 0.99) continue;
    const d: V2 = [cx - q[0], cy - q[1]], n = Math.hypot(d[0], d[1]) || 1;
    // A T-bone runs along the cut's long side, so its overcut sits at the ends of the slot.
    const along: V2 = w >= h ? [Math.sign(cx - q[0]) || 1, 0] : [0, Math.sign(cy - q[1]) || 1];
    out.push({part: p.id, at: q, into: [d[0] / n, d[1] / n], along});
  }
  return out;
}

function cut(p: FlatPart, joint: number, r: Region, kind: CutKind) { p.jointCuts.push({joint, region: r, kind}); touch(p); }
function add(p: FlatPart, r: Region) { p.added.push(r); touch(p); }

/** Cross-lap: each plate slit half way from its own edge. */
export function crossLap(id: number, A: FlatPart, B: FlatPart, m: MachineProfile): {joint: Joint; issues: Issue[]} {
  perpendicular(A, B);
  const bb = bar(A, B), issues: Issue[] = [];
  if (!bb.overlap.length) throw new Error(`${A.name} and ${B.name} do not cross: draw them overlapping where the cross-lap goes`);
  if (bb.overlap.length > 1) issues.push({level: 'warn', code: 'cross-lap-split', text: `${A.name} and ${B.name} cross in ${bb.overlap.length} places; one cross-lap covers the longest`, parts: [A.id, B.id], joint: id});
  const o = bb.overlap.reduce((x, y) => (y[1] - y[0] > x[1] - x[0] ? y : x));
  const [l0, l1] = o, lm = (l0 + l1) / 2, l = bb.l;
  const ia = containing(bb.ih, o), ib = containing(bb.ig, o);
  // One plate is slit down from its own high edge, the other up from its own low edge, both to the middle of the
  // crossing. Where a plate's edge lies beyond the crossing, its slit runs through material the other plate never
  // reaches; pick the pairing that wastes least.
  const waste = (hi: [number, number], lo: [number, number]) => (hi[1] - l1) + (l0 - lo[0]);
  const aFromHigh = waste(ia, ib) <= waste(ib, ia);
  const extra = Math.min(waste(ia, ib), waste(ib, ia));
  if (extra > Math.max(2 * Math.min(A.t, B.t), 0.25 * (l1 - l0))) issues.push({level: 'warn', code: 'long-slit', text: `the cross-lap of ${A.name} and ${B.name} runs ${extra.toFixed(0)} mm past the crossing to reach an edge; a tab joint may suit better`, parts: [A.id, B.id], joint: id});
  const [aLoEdge, aHiEdge] = ia, [bLoEdge, bHiEdge] = ib;
  const half = (l1 - l0) / 2;
  if (half < m.minFeature) throw new Error(`the crossing of ${A.name} and ${B.name} is only ${(l1 - l0).toFixed(1)} mm long; too short to cross-lap`);
  const [bLo, bHi] = slab(B), [aLo, aHi] = slab(A);
  const aSlit = rectIn(A, {[B.normal]: [bLo, bHi], [l]: aFromHigh ? [lm, aHiEdge + 1] : [aLoEdge - 1, lm]});
  const bSlit = rectIn(B, {[A.normal]: [aLo, aHi], [l]: aFromHigh ? [bLoEdge - 1, lm] : [lm, bHiEdge + 1]});
  const aBefore = material(A), bBefore = material(B);
  cut(A, id, aSlit, 'slit'); cut(B, id, bSlit, 'slit');
  // B moves toward A's slit: from A's open end. A slit from the high end ⇒ B comes down (−l) onto A.
  const insertion = signedUnit(l, aFromHigh ? -1 : 1);
  const ply = plyFor(m), t = Math.min(A.t, B.t), L = half;
  // Turning and side bearing crush the other plate's face; the slit bottoms bear edge to edge along the crossing.
  const fcd = bearingStrength(ply, 'face'), fcBottom = Math.min(bearingStrength(ply, edgeOf(A, l)), bearingStrength(ply, edgeOf(B, l)));
  const center = toWorld(A.normal, A.offset, [0, 0]);
  center[AX[B.normal]] = B.offset; center[AX[l]] = lm;
  const joint: Joint = {
    id, type: 'cross-lap', host: A.id, guest: B.id, l, nH: A.normal, nG: B.normal, center, span: [l0, l1],
    tabs: [{c: lm, w: l1 - l0}], insertion,
    restrains: restraints('cross-lap', A.normal, B.normal, l, insertion, L, t),
    capacity: [
      {mode: 'hinge moment', value: (fcd * L * t * t) / 4 / 1000, units: 'N·m', source: 'UNCALIBRATED', basis: `fc,d ${fcd.toFixed(1)} MPa × slit ${L.toFixed(0)} mm × t²/4`},
      {mode: 'side bearing', value: fcd * t * L, units: 'N', source: 'UNCALIBRATED', basis: `fc,d × t × slit length`},
      {mode: 'slit-bottom bearing', value: fcBottom * A.t * B.t, units: 'N', source: 'UNCALIBRATED', basis: `fc,d ${fcBottom.toFixed(1)} MPa × the t × t patch where the slit bottoms meet`},
    ],
    fitCorners: [...rectCorners(A, aSlit, aBefore), ...rectCorners(B, bSlit, bBefore)],
  };
  return {joint, issues};
}

/** Where along l the guest fully fills the host's slab (tabs can sit only there). */
function fullIntervals(G: FlatPart, H: FlatPart, l: Axis, o: [number, number]): [number, number][] {
  const [hLo, hHi] = slab(H);
  const band = rectIn(G, {[H.normal]: [hLo, hHi], [l]: o});
  const gaps = stripIntervals(difference(band, material(G)), localIndex(G.normal, l), hLo, hHi);
  let free: [number, number][] = [o];
  for (const [g0, g1] of gaps) free = free.flatMap(([a, b]) => [[a, Math.min(b, g0)], [Math.max(a, g1), b]] as [number, number][]).filter(([a, b]) => b - a > EPS);
  return free;
}

function placeTabs(full: [number, number][], n: number | undefined, w: number, e: number, at?: number[]): {c: number; w: number}[] {
  const fits = (c: number) => full.some(([a, b]) => c - w / 2 >= a + e - EPS && c + w / 2 <= b - e + EPS);
  if (at?.length) return at.filter(fits).map(c => ({c, w}));
  // Ranges where a tab centre may sit.
  const usable = full.map(([a, b]) => [a + e + w / 2, b - e - w / 2] as [number, number]).filter(([a, b]) => b >= a - EPS);
  if (!usable.length) return [];
  const s0 = usable[0][0], s1 = usable[usable.length - 1][1];
  const count = n ?? Math.max(1, Math.min(4, Math.floor((s1 - s0 + w) / (3 * w))));
  const ideal = count === 1 ? [(s0 + s1) / 2] : Array.from({length: count}, (_, j) => s0 + ((s1 - s0) * j) / (count - 1));
  const snap = (c: number) => {
    let best = c, d = Infinity;
    for (const [a, b] of usable) { const x = Math.min(b, Math.max(a, c)); if (Math.abs(x - c) < d) { d = Math.abs(x - c); best = x; } }
    return best;
  };
  const out: {c: number; w: number}[] = [];
  for (const c of ideal.map(snap).sort((x, y) => x - y)) if (!out.length || c - out[out.length - 1].c >= w + e - EPS) out.push({c, w});
  return out;
}

/** Which way the guest's body lies from the host: +1 if on the high side of the host's normal axis. */
function bodySide(G: FlatPart, H: FlatPart, l: Axis, o: [number, number]): number {
  const [hLo, hHi] = slab(H), m = material(G);
  const low = area(intersect(m, rectIn(G, {[H.normal]: [-BIG, hLo], [l]: o})));
  const high = area(intersect(m, rectIn(G, {[H.normal]: [hHi, BIG], [l]: o})));
  if (low < EPS && high < EPS) throw new Error(`${G.name} lies inside ${H.name}'s thickness; nothing to hold a tab`);
  return high > low ? 1 : -1;
}

export interface TabResult {joint: Joint; issues: Issue[]; wedge?: FlatPart}

/** Through-tab, seat-capture or (with wedge) tusk-tenon. `newWedge` makes the wedge part when one is needed. */
export function tabJoint(id: number, G: FlatPart, H: FlatPart, m: MachineProfile, opts: JointOpts, tusk: boolean, newWedge: (name: string, role: PartRole) => FlatPart): TabResult {
  perpendicular(G, H);
  const bb = bar(H, G), issues: Issue[] = [];
  if (!bb.overlap.length) throw new Error(`${G.name} does not reach into ${H.name}: draw it overlapping ${H.name} where the tabs go`);
  const o: [number, number] = [bb.lo, bb.hi], l = bb.l;
  const side = bodySide(G, H, l, o); // body on the high side ⇒ guest moves −nH into the host
  const [hLo, hHi] = slab(H), near = side > 0 ? hHi : hLo, far = side > 0 ? hLo : hHi;
  const type: JointTypeId = tusk ? 'tusk-tenon' : H.normal === 'z' ? 'seat-capture' : 'through-tab';
  const t = m.tMeasured ?? m.tNominal;
  const L = o[1] - o[0];
  const w = opts.width ?? (tusk ? Math.max(3 * t, Math.min(0.5 * L, 80)) : Math.max(4 * t, 20));
  const full = fullIntervals(G, H, l, o);
  const tabs = placeTabs(full, opts.tabs ?? (tusk ? 1 : undefined), w, m.edgeDistance, opts.at);
  if (!tabs.length) throw new Error(`no room for a ${w.toFixed(0)} mm tab where ${G.name} meets ${H.name} (overlap ${L.toFixed(0)} mm, ${m.edgeDistance} mm kept from each end); make the overlap longer or the tab narrower`);
  const gBefore = material(G), hBefore = material(H);
  // Guest: everything at and beyond the host's near face, across the overlap, except the tabs.
  const beyond: [number, number] = side > 0 ? [-BIG, near] : [near, BIG];
  const notTabs: Region[] = [];
  let a = o[0];
  for (const tb of tabs) { if (tb.c - tb.w / 2 - a > EPS) notTabs.push(rectIn(G, {[H.normal]: beyond, [l]: [a, tb.c - tb.w / 2]})); a = tb.c + tb.w / 2; }
  if (o[1] - a > EPS) notTabs.push(rectIn(G, {[H.normal]: beyond, [l]: [a, o[1]]}));
  // Host: a hole per tab.
  const [gLo, gHi] = slab(G);
  const holes = tabs.map(tb => rectIn(H, {[G.normal]: [gLo, gHi], [l]: [tb.c - tb.w / 2, tb.c + tb.w / 2]}));
  for (const r of notTabs) cut(G, id, r, 'shoulder');
  for (const r of holes) cut(H, id, r, 'hole');
  const insertion = signedUnit(H.normal, -side);
  // Shoulders crush the host's face (or the guest's edge, along nH); tabs crush their own face (or the hole's edge, along nG).
  const ply = plyFor(m), fvd = designShear(ply), fcd = bearingStrength(ply, 'face');
  const fcShoulder = Math.min(fcd, bearingStrength(ply, edgeOf(G, H.normal))), fcTab = Math.min(fcd, bearingStrength(ply, edgeOf(H, G.normal)));
  const sumW = tabs.reduce((s, tb) => s + tb.w, 0);
  /** Contact length the joint's stiffness and hinge capacity both rest on: the tabs, and half the shoulders. */
  const Lc = sumW + Math.max(0, L - sumW) / 2;
  const fitCorners = [...holes.flatMap(h => rectCorners(H, h, hBefore))];
  // Tab roots on the guest: the two inside corners where each tab meets the shoulder line.
  for (const tb of tabs) for (const c of [tb.c - tb.w / 2, tb.c + tb.w / 2]) {
    const q = [0, 0] as V2, into = [0, 0] as V2;
    q[localIndex(G.normal, H.normal)] = near; q[localIndex(G.normal, l)] = c;
    into[localIndex(G.normal, H.normal)] = -side * Math.SQRT1_2; into[localIndex(G.normal, l)] = (c < tb.c ? -1 : 1) * Math.SQRT1_2;
    // A tab root's T-bone runs along the shoulder line, away from the tab.
    const along = [0, 0] as V2;
    along[localIndex(G.normal, l)] = c < tb.c ? -1 : 1;
    if (area(intersect(gBefore, rectRegion(q[0] - 0.5, q[1] - 0.5, q[0] + 0.5, q[1] + 0.5))) > 0.99) fitCorners.push({part: G.id, at: q, into, along});
  }
  const center = toWorld(H.normal, H.offset, [0, 0]);
  center[AX[G.normal]] = G.offset; center[AX[l]] = (o[0] + o[1]) / 2;
  const capacity: Capacity[] = [
    {mode: 'shoulder bearing', value: fcShoulder * G.t * Math.max(0, L - sumW), units: 'N', source: 'UNCALIBRATED', basis: `fc,d ${fcShoulder.toFixed(1)} MPa × t × shoulder length ${(L - sumW).toFixed(0)} mm`},
    {mode: 'tab shear', value: fvd * G.t * sumW, units: 'N', source: 'UNCALIBRATED', basis: `fv,d ${fvd.toFixed(1)} MPa × t × tab width ${sumW.toFixed(0)} mm`},
    {mode: 'tab bearing', value: fcTab * H.t * sumW, units: 'N', source: 'UNCALIBRATED', basis: `fc,d ${fcTab.toFixed(1)} MPa × host t × tab width`},
    {mode: 'hinge moment', value: (fcd * Lc * t * t) / 4 / 1000, units: 'N·m', source: 'UNCALIBRATED', basis: `fc,d × contact length ${Lc.toFixed(0)} mm (tabs and half the shoulders, as for its stiffness) × t²/4`},
  ];
  const joint: Joint = {
    id, type, host: H.id, guest: G.id, l, nH: H.normal, nG: G.normal, center, span: o, tabs, insertion,
    restrains: restraints(type, H.normal, G.normal, l, insertion, Lc, t),
    capacity, fitCorners,
  };
  let wedge: FlatPart | undefined;
  if (tusk) {
    if (tabs.length !== 1) issues.push({level: 'warn', code: 'tusk-count', text: `tusk tenon from ${G.name} through ${H.name} has ${tabs.length} tenons; each gets a wedge only in the first`, joint: id});
    const tb = tabs[0];
    if (tb.w < t + 2 * m.minBridge) throw new Error(`a ${tb.w.toFixed(0)} mm tenon is too narrow for a ${t} mm wedge hole with ${m.minBridge} mm each side; widen it to ${(t + 2 * m.minBridge).toFixed(0)} mm`);
    const inboard = m.process === 'laser' ? 1.5 : 2;
    const s = opts.wedgeWidth ?? Math.max(1.5 * t, 12);
    const e = opts.tusk ?? 1.5 * t;
    const dir = -side; // tenon runs from near face, through, past the far face in this direction along nH
    const farFace = far;
    // Tenon past the far face, then the wedge hole through it.
    add(G, rectIn(G, {[H.normal]: [farFace, farFace + dir * (s + e)], [l]: [tb.c - tb.w / 2, tb.c + tb.w / 2]}));
    const hole = rectIn(G, {[H.normal]: [farFace - dir * inboard, farFace + dir * s], [l]: [tb.c - t / 2, tb.c + t / 2]});
    const withTenon = material(G);
    cut(G, id, hole, 'wedge-hole');
    joint.fitCorners.push(...rectCorners(G, hole, withTenon));
    // Wedge: a plate with normal l, in the (nG, nH) plane, its straight edge on the host's far face. It enters
    // the tenon from the +nG side moving −nG, wide end up; at the tenon's entry face it is exactly s wide.
    const W = newWedge(`${G.name}-wedge`, 'wedge');
    W.normal = l; W.offset = tb.c; W.t = t;
    const taper = Math.tan((12 * Math.PI) / 180);
    const entry = gHi, bottom = gLo - t, top = gHi + 2.5 * t;
    const pts: [number, number][] = [];
    const at = (gCoord: number, hCoord: number): V2 => { const q = [0, 0] as V2; q[localIndex(l, G.normal)] = gCoord; q[localIndex(l, H.normal)] = hCoord; return q; };
    const widthAt = (g: number) => s + (g - entry) * taper;
    pts.push(at(bottom, farFace), at(top, farFace), at(top, farFace + dir * widthAt(top)), at(bottom, farFace + dir * widthAt(bottom)));
    W.outline = [pts as V2[]];
    W.grain = localIndex(l, G.normal);
    touch(W);
    wedge = W;
    joint.wedge = W.id;
    joint.wedgeInsertion = signedUnit(G.normal, -1);
    joint.gravityLocked = G.normal === 'z';
    if (!joint.gravityLocked) issues.push({level: 'warn', code: 'wedge-friction-only', text: `the wedge locking ${G.name} into ${H.name} goes in sideways (the tenon plate is upright), so only friction holds it; lay the tenon plate flat for a wedge gravity drives home`, joint: id, parts: [G.id, W.id]});
    joint.capacity.push(
      {mode: 'tusk shear-out', value: 2 * e * G.t * fvd, units: 'N', source: 'UNCALIBRATED', basis: `2 planes × end ${e.toFixed(1)} mm × t × fv,d ${fvd.toFixed(1)} MPa`},
      {mode: 'wedge crush', value: fcd * t * G.t, units: 'N', source: 'UNCALIBRATED', basis: `fc,d × wedge t × tenon t`},
    );
  }
  return {joint, issues, wedge};
}
