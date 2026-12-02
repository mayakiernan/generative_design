/**
 * The strength model's spine: rigid plates joined by springs.
 *
 * Every plate (wedges aside) is a rigid body with six degrees of freedom about its centroid. Each joint becomes six
 * springs at its centre, one per relative motion, with the stiffness and sense its inventory entry declares: some
 * act both ways, some only in compression (a shoulder bearing, a slit bottom), and the rotation about the crossing
 * line is a weak hinge. The floor is found from the geometry, not declared: every plate edge, vertex or face lying
 * on z = 0 is a contact, sampled into compression-only springs with friction springs beside them. Any number of
 * feet, any layout.
 *
 * One-sided springs are solved by an active set: solve, drop contacts that pull, add ones that press, repeat.
 * Mechanisms come from the null space of the stiffness with the weak hinges left out (and edge contacts reduced to
 * their mid-plane line, which resists no turning about itself either): any motion left there is a way the stool
 * can fold. Forces then come from the full model, hinges included, so a design that relies on them shows up as
 * hinge moments against the joints' small capacity.
 *
 * Units: N, mm, N·mm. Rotations are scaled by LC inside the matrices so they condition like translations.
 */
import {add, cross, scale, sub, type V2, type V3} from '../slots/math.js';
import {convexHull} from '../slots/poly2d.js';
import type {DOF, Joint} from './joints.js';
import {dot as vdot, nullSpaceSym, solveSPD, zeros, type Mat} from './linalg.js';
import type {JointTypeId} from './machine.js';
import {PLANE, frameOf, material, toWorld, type FlatPart} from './part.js';
import {contains, holes, outers, type Region} from './region.js';
import type {Design} from './sdk.js';

export const RHO = 6e-7; // kg/mm³, plywood ≈ 600 kg/m³
export const GRAVITY = 9.81;
/** Floor contact stiffness per sample, N/mm. */
export const K_GROUND = 2e4;
export const MU = 0.4;
const LC = 300;
const FLOOR_TOL = 0.05;

export interface Body {idx: number; part: FlatPart; c: V3; mass: number; area: number}
export interface Contact {body: number; p: V3; mid: boolean; face: boolean; foot: number}
export interface Foot {id: number; bodies: number[]; samples: number; center: V2; extent: number; kind: 'point' | 'edge' | 'face'}

export interface Spring {
  i: number; // host body, −1 for the floor
  j: number; // guest body
  gi: Float64Array | null;
  gj: Float64Array;
  k: number;
  sense: 'both' | 'pos' | 'neg';
  weak: boolean;
  e: V3;
  p: V3;
  rot: boolean;
  /** For friction: the vertical floor spring it rides on. */
  linked: number | null;
  src: {kind: 'joint'; joint: number; dof: DOF} | {kind: 'floor'; contact: number; axis: 'x' | 'y' | 'z'};
}

export interface Model {bodies: Body[]; springs: Spring[]; contacts: Contact[]; feet: Foot[]; byPart: Map<number, number>; n: number}

export interface PointLoad {body: number; p: V3; f: V3; m?: V3; label?: string}

const AXV: Record<'x' | 'y' | 'z', V3> = {x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1]};

function areaCentroid(r: Region): {a: number; c: V2} {
  let a = 0, x = 0, y = 0;
  for (const l of r) for (let i = 0; i < l.length; i++) {
    const p = l[i], q = l[(i + 1) % l.length], w = p[0] * q[1] - q[0] * p[1];
    a += w; x += (p[0] + q[0]) * w; y += (p[1] + q[1]) * w;
  }
  a /= 2;
  return {a, c: a ? [x / (6 * a), y / (6 * a)] : [0, 0]};
}

function gTrans(b: Body, p: V3, e: V3): Float64Array {
  const r = sub(p, b.c), m = cross(r, e);
  return Float64Array.of(e[0], e[1], e[2], m[0] / LC, m[1] / LC, m[2] / LC);
}
const gRot = (e: V3) => Float64Array.of(0, 0, 0, e[0] / LC, e[1] / LC, e[2] / LC);

/** Every place a plate meets the floor, sampled. Edges give a line on each face (and one mid-plane line). */
export function floorContacts(parts: FlatPart[], byPart: Map<number, number>, spacing = 10): {contacts: Contact[]; feet: Foot[]} {
  const raw: Contact[] = [];
  for (const p of parts) {
    const bi = byPart.get(p.id);
    if (bi === undefined) continue;
    const m = material(p);
    if (p.normal === 'z') {
      if (Math.abs(p.offset - p.t / 2) > FLOOR_TOL) continue;
      // A plate lying on the floor: its outline and a grid inside it.
      const pts: V2[] = [];
      for (const l of outers(m).concat(holes(m))) for (let i = 0; i < l.length; i++) {
        const a = l[i], b = l[(i + 1) % l.length], n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / (spacing * 1.5)));
        for (let k = 0; k < n; k++) pts.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
      }
      const xs = m.flat().map(q => q[0]), ys = m.flat().map(q => q[1]), g = spacing * 2;
      for (let x = Math.min(...xs) + g / 2; x < Math.max(...xs); x += g) for (let y = Math.min(...ys) + g / 2; y < Math.max(...ys); y += g) if (contains(m, [x, y])) pts.push([x, y]);
      for (const q of pts) raw.push({body: bi, p: [q[0], q[1], 0], mid: true, face: true, foot: -1});
      continue;
    }
    // An upright plate: edges and vertices of its outline at height 0 (local y is height).
    const segs: [number, number][] = [];
    for (const l of m) for (let i = 0; i < l.length; i++) {
      const a = l[i], b = l[(i + 1) % l.length];
      const aOn = Math.abs(a[1]) < FLOOR_TOL, bOn = Math.abs(b[1]) < FLOOR_TOL;
      if (aOn && bOn) segs.push([Math.min(a[0], b[0]), Math.max(a[0], b[0])]);
      else if (aOn) segs.push([a[0], a[0]]);
    }
    segs.sort((x, y) => x[0] - y[0]);
    const merged: [number, number][] = [];
    for (const s of segs) { const last = merged[merged.length - 1]; if (last && s[0] <= last[1] + 1e-6) last[1] = Math.max(last[1], s[1]); else merged.push([...s] as [number, number]); }
    for (const [a0, a1] of merged) {
      const n = Math.max(1, Math.ceil((a1 - a0) / spacing));
      for (let k = 0; k <= (a1 > a0 ? n : 0); k++) {
        const a = a0 + ((a1 - a0) * k) / n;
        for (const h of [-p.t / 2, 0, p.t / 2]) raw.push({body: bi, p: toWorld(p.normal, p.offset, [a, 0], h), mid: h === 0, face: false, foot: -1});
      }
    }
  }
  // An upright's tab end flush with the floor inside the holes of a plate lying on the floor is carried by that plate,
  // not by its own friction on the floor.
  const lying = parts.filter(p => p.normal === 'z' && Math.abs(p.offset - p.t / 2) <= FLOOR_TOL).map(p => ({id: byPart.get(p.id)!, outline: outers(material(p))}));
  for (let i = raw.length - 1; i >= 0; i--) {
    const c = raw[i];
    if (c.face) continue;
    if (lying.some(l => l.id !== c.body && contains(l.outline, [c.p[0], c.p[1]]))) raw.splice(i, 1);
  }
  // Feet: samples within a couple of sheet thicknesses of each other, across plates.
  const parent = raw.map((_, i) => i), find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const join = 15;
  // A plate lying on the floor is one foot however far apart its samples are.
  const firstFace = new Map<number, number>();
  raw.forEach((c, i) => { if (!c.face) return; const f = firstFace.get(c.body); if (f === undefined) firstFace.set(c.body, i); else parent[find(i)] = find(f); });
  for (let i = 0; i < raw.length; i++) for (let j = i + 1; j < raw.length; j++) {
    if (Math.hypot(raw[i].p[0] - raw[j].p[0], raw[i].p[1] - raw[j].p[1]) <= join) parent[find(i)] = find(j);
  }
  const groups = new Map<number, number[]>();
  raw.forEach((_, i) => { const r = find(i); if (!groups.has(r)) groups.set(r, []); groups.get(r)!.push(i); });
  const contacts: Contact[] = [], feet: Foot[] = [];
  for (const idx of groups.values()) {
    const pts = idx.map(i => raw[i]), xs = pts.map(c => c.p[0]), ys = pts.map(c => c.p[1]);
    const extent = Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
    const center: V2 = [xs.reduce((s, x) => s + x, 0) / xs.length, ys.reduce((s, y) => s + y, 0) / ys.length];
    const bodies = [...new Set(pts.map(c => c.body))];
    const id = feet.length, face = pts.some(c => c.face);
    const t = Math.max(...bodies.map(b => parts.find(pp => byPart.get(pp.id) === b)!.t));
    if (!face && bodies.length === 1 && extent <= 2 * t) {
      // A point foot: one contact at its centre, for both the strength solve and the mechanism check.
      contacts.push({body: bodies[0], p: [center[0], center[1], 0], mid: true, face: false, foot: id});
      feet.push({id, bodies, samples: 1, center, extent, kind: 'point'});
      continue;
    }
    for (const c of pts) contacts.push({...c, foot: id});
    feet.push({id, bodies, samples: pts.length, center, extent, kind: face ? 'face' : 'edge'});
  }
  return {contacts, feet};
}

export interface ModelOpts {
  /** Multiply each joint type's stiffness (the envelope runs ×0.3 and ×3). */
  jointScale?: Partial<Record<JointTypeId, number>>;
  /** Mechanism check: no weak hinges, edge contacts on their mid-plane line only. */
  strict?: boolean;
}

export function buildModel(d: Design, opts: ModelOpts = {}): Model {
  const parts = d.parts.filter(p => p.role !== 'wedge');
  const bodies: Body[] = [], byPart = new Map<number, number>();
  for (const p of parts) {
    const {a, c} = areaCentroid(material(p));
    byPart.set(p.id, bodies.length);
    bodies.push({idx: bodies.length, part: p, c: toWorld(p.normal, p.offset, c), mass: a * p.t * RHO, area: a});
  }
  const {contacts, feet} = floorContacts(parts, byPart);
  const springs: Spring[] = [];
  for (const j of d.joints) {
    const i = byPart.get(j.host), k = byPart.get(j.guest);
    if (i === undefined || k === undefined) continue;
    const sc = opts.jointScale?.[j.type] ?? 1;
    // The joint bears along its line, so its contact springs are spread along the span: turning about an axis
    // across the line is resisted by how they are spread (and one end can lift); turning about the line itself
    // only by the weak hinge. A cross-lap's slit bottoms meet at one point, the crossing.
    const li = {x: 0, y: 1, z: 2}[j.l], n = Math.max(2, Math.min(9, Math.round((j.span[1] - j.span[0]) / 15) + 1));
    // Springs at even stations over the whole line; the two end ones stand for half a stretch each (trapezoid rule),
    // so the line keeps its full length without loading the very ends with a full share.
    const pts = Array.from({length: n}, (_, q) => { const p: V3 = [...j.center] as V3; p[li] = j.span[0] + ((j.span[1] - j.span[0]) * q) / (n - 1); return p; });
    const share = (q: number) => (q === 0 || q === n - 1 ? 0.5 : 1) / (n - 1);
    for (const r of j.restrains) {
      const rot = r.dof[0] === 'r', ax = r.dof[1] as 'x' | 'y' | 'z', e = AXV[ax];
      const base = {i, j: k, sense: (r.sense === 'weak' ? 'both' : r.sense) as Spring['sense'], weak: r.sense === 'weak', e, linked: null, src: {kind: 'joint' as const, joint: j.id, dof: r.dof}};
      if (rot) {
        if (r.sense !== 'weak' || opts.strict) continue; // stiff rotations come from the spread; hinges dropped when strict
        springs.push({...base, gi: gRot(e), gj: gRot(e), k: r.k * sc, p: j.center, rot: true});
        continue;
      }
      if (j.type === 'cross-lap' && ax === j.l) { springs.push({...base, gi: gTrans(bodies[i], j.center, e), gj: gTrans(bodies[k], j.center, e), k: r.k * sc, p: j.center, rot: false}); continue; }
      pts.forEach((p, q) => springs.push({...base, gi: gTrans(bodies[i], p, e), gj: gTrans(bodies[k], p, e), k: r.k * sc * share(q), p, rot: false}));
    }
  }
  contacts.forEach((c, ci) => {
    if (opts.strict && !c.mid) return;
    if (!opts.strict && c.mid && !c.face && contacts.some(o => o.foot === c.foot && !o.mid)) return; // solve on the faces, not the mid line
    const b = bodies[c.body], v = springs.length;
    springs.push({i: -1, j: c.body, gi: null, gj: gTrans(b, c.p, AXV.z), k: K_GROUND, sense: 'neg', weak: false, e: AXV.z, p: c.p, rot: false, linked: null, src: {kind: 'floor', contact: ci, axis: 'z'}});
    for (const ax of ['x', 'y'] as const) springs.push({i: -1, j: c.body, gi: null, gj: gTrans(b, c.p, AXV[ax]), k: K_GROUND, sense: 'both', weak: false, e: AXV[ax], p: c.p, rot: false, linked: v, src: {kind: 'floor', contact: ci, axis: ax}});
  });
  return {bodies, springs, contacts, feet, byPart, n: bodies.length * 6};
}

function assemble(m: Model, on: boolean[]): Mat {
  const K = zeros(m.n);
  m.springs.forEach((s, si) => {
    if (!on[si]) return;
    const blocks: [number, Float64Array, number][] = [[s.j, s.gj, 1]];
    if (s.i >= 0 && s.gi) blocks.push([s.i, s.gi, -1]);
    for (const [bi, gi, si1] of blocks) for (const [bj, gj, sj] of blocks) {
      const ro = bi * 6, co = bj * 6, w = s.k * si1 * sj;
      for (let a = 0; a < 6; a++) { const ga = gi[a]; if (!ga) continue; for (let b = 0; b < 6; b++) if (gj[b]) K.a[(ro + a) * m.n + co + b] += w * ga * gj[b]; }
    }
  });
  return K;
}

/** Spring elongation: the guest's motion along e relative to the host (floor fixed). */
export function stretch(m: Model, s: Spring, u: Float64Array): number {
  let v = 0;
  for (let a = 0; a < 6; a++) v += s.gj[a] * u[s.j * 6 + a];
  if (s.i >= 0 && s.gi) for (let a = 0; a < 6; a++) v -= s.gi[a] * u[s.i * 6 + a];
  return v;
}

export function loadVector(m: Model, loads: PointLoad[]): Float64Array {
  const F = new Float64Array(m.n);
  const push = (b: number, p: V3, f: V3, mo: V3 = [0, 0, 0]) => {
    const r = sub(p, m.bodies[b].c), t = add(cross(r, f), mo);
    F[b * 6] += f[0]; F[b * 6 + 1] += f[1]; F[b * 6 + 2] += f[2];
    F[b * 6 + 3] += t[0] / LC; F[b * 6 + 4] += t[1] / LC; F[b * 6 + 5] += t[2] / LC;
  };
  for (const b of m.bodies) push(b.idx, b.c, [0, 0, -b.mass * GRAVITY]);
  for (const l of loads) push(l.body, l.p, l.f, l.m);
  return F;
}

export interface Solution {
  ok: boolean;
  reason: 'settled' | 'unstable' | 'no-settle';
  /** For 'unstable': parts left with no pressing support (they lift off or tip with the rest). */
  loose?: string[];
  /** Scaled generalised displacements (rotations × LC). */
  u: Float64Array | null;
  on: boolean[];
  /** Force in each spring: positive pulls the guest back along −e (a pressing contact or a stretched spring). */
  force: number[];
  rounds: number;
}

/**
 * Solve with one-sided springs by active set. Each round first releases contacts that pull; only when none pulls
 * does it engage contacts that press through. Releasing many at once can drop too many (the system goes singular):
 * then it steps back and releases only the one that pulls hardest. If the states start to cycle it changes to one
 * contact per round. 'unstable' means even that leaves the loads unheld: it tips, or a part lifts free.
 */
export function solve(m: Model, loads: PointLoad[], maxRounds = 200): Solution {
  const F = loadVector(m, loads);
  const scale = Math.max(1, ...Array.from(F).map(Math.abs));
  let on = m.springs.map(() => true);
  const seen = new Set<string>();
  const tol = 1e-7;
  let single = false, prev: boolean[] | null = null, lastRelease: {springs: number[]; worst: number} | null = null;
  let best: {on: boolean[]; u: Float64Array; violation: number} | null = null;
  const sync = (o: boolean[]) => { m.springs.forEach((s, si) => { if (s.linked !== null) o[si] = o[s.linked]; }); return o; };
  const done = (o: boolean[], u: Float64Array, round: number): Solution => ({ok: true, reason: 'settled', u, on: o, force: m.springs.map((s, si) => (o[si] ? s.k * stretch(m, s, u) : 0)), rounds: round});
  const looseParts = (o: boolean[]) => m.bodies.filter(b => !m.springs.some((s, si) => o[si] && s.sense !== 'both' && (s.j === b.idx || s.i === b.idx))).map(b => b.part.name);
  for (let round = 1; round <= maxRounds; round++) {
    sync(on);
    const key = on.map(b => (b ? 1 : 0)).join('');
    if (seen.has(key)) {
      // Cycling between contact states that differ by a contact carrying almost nothing: take the best seen.
      if (single) return best && best.violation <= 1e-3 * scale ? done(best.on, best.u, round) : {ok: false, reason: 'no-settle', u: null, on, force: [], rounds: round};
      single = true; seen.clear();
    }
    seen.add(key);
    const u = solveSPD(assemble(m, on), F);
    if (!u) {
      if (prev && lastRelease && lastRelease.springs.length > 1) {
        on = prev.slice(); on[lastRelease.worst] = false; prev = null; lastRelease = null; single = true;
        continue;
      }
      return {ok: false, reason: 'unstable', u: null, on, force: [], rounds: round, loose: looseParts(on)};
    }
    const pulling: [number, number][] = [], pressing: [number, number][] = [];
    m.springs.forEach((s, si) => {
      if (s.linked !== null || s.sense === 'both') return;
      const d = stretch(m, s, u), push = (s.sense === 'pos' ? d : -d) * s.k;
      if (on[si] && push < -tol * s.k) pulling.push([si, push]);
      if (!on[si] && push > tol * s.k) pressing.push([si, push]);
    });
    const violation = Math.max(0, ...pulling.map(x => -x[1]), ...pressing.map(x => x[1]));
    if (!best || violation < best.violation) best = {on: on.slice(), u, violation};
    if (pulling.length) {
      pulling.sort((a, b) => a[1] - b[1]);
      prev = on.slice();
      const go = single ? [pulling[0][0]] : pulling.map(x => x[0]);
      for (const si of go) on[si] = false;
      lastRelease = {springs: go, worst: pulling[0][0]};
      continue;
    }
    if (pressing.length) {
      pressing.sort((a, b) => b[1] - a[1]);
      for (const si of single ? [pressing[0][0]] : pressing.map(x => x[0])) on[si] = true;
      prev = null; lastRelease = null;
      continue;
    }
    return done(on, u, round);
  }
  return best && best.violation <= 1e-3 * scale ? done(best.on, best.u, maxRounds) : {ok: false, reason: 'no-settle', u: null, on, force: [], rounds: maxRounds};
}

/** Floor reactions of a solution: vertical and horizontal force at each contact. */
export function reactions(m: Model, sol: Solution): {contact: number; fz: number; fx: number; fy: number}[] {
  const out = m.contacts.map((_, ci) => ({contact: ci, fz: 0, fx: 0, fy: 0}));
  m.springs.forEach((s, si) => {
    if (s.src.kind !== 'floor') return;
    const f = -sol.force[si]; // force on the body along e
    const r = out[s.src.contact];
    if (s.src.axis === 'z') r.fz += f; else if (s.src.axis === 'x') r.fx += f; else r.fy += f;
  });
  return out;
}

/** Forces and moments each spring puts on each body, as point actions in world coordinates. */
export function actions(m: Model, sol: Solution): {body: number; p: V3; f: V3; mo: V3}[] {
  const out: {body: number; p: V3; f: V3; mo: V3}[] = [], z: V3 = [0, 0, 0];
  m.springs.forEach((s, si) => {
    const v = sol.force[si];
    if (!v) return;
    const onGuest = scale(s.e, -v), onHost = scale(s.e, v);
    out.push({body: s.j, p: s.p, f: s.rot ? z : onGuest, mo: s.rot ? onGuest : z});
    if (s.i >= 0) out.push({body: s.i, p: s.p, f: s.rot ? z : onHost, mo: s.rot ? onHost : z});
  });
  return out;
}

/** Resultant of all external loads, gravity and floor reactions: force and moment about the origin. */
export function residual(m: Model, sol: Solution, loads: PointLoad[]): {force: number; moment: number; scale: number} {
  let f: V3 = [0, 0, 0], mo: V3 = [0, 0, 0], mag = 0;
  const addF = (p: V3, v: V3) => { f = add(f, v); mo = add(mo, cross(p, v)); mag += Math.hypot(...v); };
  for (const b of m.bodies) addF(b.c, [0, 0, -b.mass * GRAVITY]);
  for (const l of loads) { addF(l.p, l.f); if (l.m) mo = add(mo, l.m); }
  const R = reactions(m, sol);
  for (const r of R) addF(m.contacts[r.contact].p, [r.fx, r.fy, r.fz]);
  return {force: Math.hypot(...f), moment: Math.hypot(...mo), scale: mag};
}

export interface Mechanism {
  /** Parts that move in this mode. */
  parts: string[];
  /** Joints that turn about their crossing line in it (acting as hinges). */
  hinges: {joint: number; between: string; axis: string}[];
  /** Does any load case do work through it (it folds under load) or not (it balances, then folds when pushed)? */
  driven: boolean;
  text: string;
}

/**
 * Ways the stool can move with its weak hinges left out. `loadSets` are the load vectors of every case; a mode any
 * of them does work through is driven.
 */
export function mechanisms(d: Design, loadSets: PointLoad[][]): {modes: Mechanism[]; free: string[]} {
  const full = buildModel(d), strict = buildModel(d, {strict: true});
  const on = (m: Model) => m.springs.map(() => true);
  const name = (m: Model, b: number) => m.bodies[b].part.name;
  // Parts that move even with the hinges in: nothing holds them at all.
  const freeModes = nullSpaceSym(assemble(full, on(full)));
  const moving = (m: Model, u: Float64Array) => {
    const mag = m.bodies.map(b => Math.hypot(u[b.idx * 6], u[b.idx * 6 + 1], u[b.idx * 6 + 2], u[b.idx * 6 + 3], u[b.idx * 6 + 4], u[b.idx * 6 + 5]));
    const top = Math.max(...mag, 1e-300);
    return m.bodies.filter(b => mag[b.idx] > 0.05 * top).map(b => b.idx);
  };
  const free = [...new Set(freeModes.flatMap(u => moving(full, u).map(b => name(full, b))))];
  const modes: Mechanism[] = [];
  if (freeModes.length) return {modes, free};
  const nulls = nullSpaceSym(assemble(strict, on(strict)));
  const vecs = loadSets.map(ls => loadVector(strict, ls));
  for (const u of nulls) {
    const parts = moving(strict, u).map(b => name(strict, b));
    const hinges: Mechanism['hinges'] = [];
    for (const j of d.joints) {
      const hi = strict.byPart.get(j.host), gi = strict.byPart.get(j.guest);
      if (hi === undefined || gi === undefined) continue;
      const ax = {x: 0, y: 1, z: 2}[j.l];
      const rel = u[gi * 6 + 3 + ax] - u[hi * 6 + 3 + ax];
      if (Math.abs(rel) > 0.05 * Math.max(...Array.from(u).map(Math.abs))) hinges.push({joint: j.id, between: `${name(strict, hi)}–${name(strict, gi)}`, axis: j.l});
    }
    const driven = vecs.some(F => Math.abs(vdot(F, u)) > 1e-6 * Math.max(1, Math.hypot(...Array.from(F))));
    const axes = [...new Set(hinges.map(h => h.axis))];
    const text = hinges.length
      ? `${parts.join(', ')} can fold: the joints ${hinges.map(h => h.between).join(', ')} all turn about ${axes.join('/')}, and slot joints barely resist turning about their own line`
      : `${parts.join(', ')} can move together with nothing stopping them`;
    modes.push({parts, hinges, driven, text});
  }
  return {modes, free};
}

/** Support polygon (convex hull of floor contacts, plan view) and the self-weight centre. */
export function support(m: Model): {hull: V2[]; mass: number; com: V3} {
  const hull = convexHull(m.contacts.map(c => [c.p[0], c.p[1]] as V2));
  const mass = m.bodies.reduce((s, b) => s + b.mass, 0);
  const com = m.bodies.reduce((s, b) => add(s, scale(b.c, b.mass / mass)), [0, 0, 0] as V3);
  return {hull, mass, com};
}

/** Least force at height h, pushing along unit d, that tips a stool of weight W (N) whose weight acts at c. */
export function tipForce(hull: V2[], c: V2, W: number, h: number, d: V2): number {
  let best = Infinity;
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i], b = hull[(i + 1) % hull.length], ex = b[0] - a[0], ey = b[1] - a[1], l = Math.hypot(ex, ey);
    if (l < 1e-9) continue;
    const n: V2 = [ey / l, -ex / l]; // outward for a counter-clockwise hull
    const lever = (c[0] - a[0]) * -n[0] + (c[1] - a[1]) * -n[1]; // distance inside the edge
    const along = d[0] * n[0] + d[1] * n[1];
    if (along <= 1e-9) continue;
    best = Math.min(best, (W * lever) / (h * along));
  }
  return best;
}

/** Signed distance from c to the hull boundary, positive inside. */
export function hullMargin(hull: V2[], c: V2): number {
  if (hull.length < 3) return -Infinity;
  let best = Infinity;
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i], b = hull[(i + 1) % hull.length], ex = b[0] - a[0], ey = b[1] - a[1], l = Math.hypot(ex, ey);
    if (l < 1e-9) continue;
    best = Math.min(best, (ex * (c[1] - a[1]) - ey * (c[0] - a[0])) / l);
  }
  return best;
}

export {frameOf, PLANE};
export type {Joint};
