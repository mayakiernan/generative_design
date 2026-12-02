/**
 * How a stool goes together, and whether it stays together.
 *
 * Every joint says which way its guest slides out of its host (the reverse of its insertion); a tusk tenon cannot
 * slide out while its wedge is in. A set of parts can come away from the rest along an axis d when every joint
 * between the set and the rest lets the set's part move along d (Schwartzburg & Pauly's "parallel cut"). Starting
 * from one part, everything a joint drags along is added until the set is closed. The geometry then has the last
 * word: every part of the set must slide clear of the rest along d (an exact swept test).
 *
 * Disassembly removes such sets one at a time, smallest first, wedges first, lifting off before sliding out, and
 * plans each removed set and what is left the same way. Read backwards, that is the build: each set is put
 * together (off to one side if it has several parts) and moved in as a unit. A set that no cut splits is locked:
 * no order of straight moves assembles it.
 *
 * The finished stool is then searched for every set that could still come away. Lifting straight off is fine
 * (gravity holds it: 'seated'); anything that could slide out sideways ('friction-only') or drop out ('loose')
 * fails the locked-state check. A wedge that goes in sideways is the common case.
 */
import type {V3} from '../slots/math.js';
import {exitDistance, pathBlocker} from '../slots/collide.js';
import type {Panel} from '../slots/panel.js';
import type {Gate} from './gates.js';
import type {Joint} from './joints.js';
import {toPanel, type FlatPart} from './part.js';
import type {Design} from './sdk.js';

/** A pair of parts joined so that `a` may slide away from `b` only along `free` (unit axes), unless `lockedBy` is present. */
export interface Relation {a: number; b: number; free: V3[]; lockedBy?: number; joint?: number}

export const AXES: V3[] = [[0, 0, 1], [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, -1]];
const neg = (v: V3): V3 => [-v[0] || 0, -v[1] || 0, -v[2] || 0];

/** How to move a part into place, in words (plates are square-on, so travel is along an axis). */
export function travelWords(v: V3): string {
  if (v[2] < -0.5) return 'lower it in from above';
  if (v[2] > 0.5) return 'push it up from below';
  const ax = Math.abs(v[0]) > 0.5 ? 'x' : 'y', sign = (Math.abs(v[0]) > 0.5 ? v[0] : v[1]) > 0 ? '+' : '−';
  return `slide it in sideways, along ${sign}${ax}`;
}
const same = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2] > 0.999;

/** Both directions of each joint (and wedge) as relations. */
export function relations(d: Design): Relation[] {
  const out: Relation[] = [];
  for (const j of d.joints) {
    const out1 = neg(j.insertion); // the guest slides out this way
    const lock = j.type === 'tusk-tenon' ? j.wedge : undefined;
    out.push({a: j.guest, b: j.host, free: [out1], lockedBy: lock, joint: j.id}, {a: j.host, b: j.guest, free: [j.insertion], lockedBy: lock, joint: j.id});
    if (j.wedge !== undefined && j.wedgeInsertion) {
      // The wedge lifts back out of the tenon, and slides along the host's face it bears on.
      const up = neg(j.wedgeInsertion);
      for (const other of [j.guest, j.host]) out.push({a: j.wedge, b: other, free: [up]}, {a: other, b: j.wedge, free: [j.wedgeInsertion]});
    }
  }
  return out;
}

/** Parts that must move with `seed` along d, within `set`. */
export function closure(set: Set<number>, rels: Relation[], seed: number, d: V3): Set<number> {
  const moving = new Set([seed]), queue = [seed];
  while (queue.length) {
    const u = queue.pop()!;
    for (const r of rels) {
      if (r.a !== u || !set.has(r.b) || moving.has(r.b)) continue;
      const locked = r.lockedBy !== undefined && set.has(r.lockedBy) && !moving.has(r.lockedBy);
      if (!locked && r.free.some(f => same(f, d))) continue;
      moving.add(r.b);
      queue.push(r.b);
    }
  }
  return moving;
}

export interface Cut {moving: number[]; d: V3; distance: number}

/** Every set of parts (with the direction it leaves along) that can come away from the rest of `set`. */
export function cuts(set: Set<number>, rels: Relation[], panels: Map<number, Panel>, exact: Map<number, Panel>): Cut[] {
  const out: Cut[] = [], seen = new Set<string>();
  for (const seed of set) for (const d of AXES) {
    const m = closure(set, rels, seed, d);
    if (m.size === set.size) continue;
    const key = [...m].sort((a, b) => a - b).join(',') + '|' + d.join(',');
    if (seen.has(key)) continue;
    seen.add(key);
    const moving = [...m], rest = [...set].filter(p => !m.has(p));
    const clear = (pm: Map<number, Panel>) => {
      const others = rest.map(p => pm.get(p)!);
      const dist = Math.max(...moving.map(p => exitDistance(pm.get(p)!, others, d)));
      return moving.every(p => pathBlocker(pm.get(p)!, [d[0] * dist, d[1] * dist, d[2] * dist], others) === null) ? dist : null;
    };
    // The proxy fills ornament holes; if it blocks, the real outline gets a second look.
    const dist = clear(panels) ?? clear(exact);
    if (dist !== null) out.push({moving, d, distance: dist});
  }
  return out;
}

export interface Step {
  /** Parts moved in this step (several: a unit built first, off to one side). */
  parts: number[];
  /** Direction of travel into place. */
  travel: V3;
  /** Parts already in place it joins. */
  onto: number[];
  text: string;
}

export interface AssemblyPlan {
  ok: boolean;
  steps: Step[];
  /** Sets no cut could split: they lock each other. */
  locked: number[][];
  /** In the finished stool: sets that could still come away, and how. */
  loose: {parts: number[]; d: V3; hold: 'seated' | 'friction-only' | 'loose'}[];
}

/**
 * Where each part goes in an exploded view: the first parts stay put, and every later step backs its parts out the way
 * they travel in, from the furthest-moved part they join. Parts no step places (a locked set) get no entry.
 */
export function explodeShifts(steps: Step[], distance: number): Record<number, V3> {
  const at: Record<number, V3> = {};
  for (const s of steps) {
    if (!s.onto.length) { for (const p of s.parts) at[p] = [0, 0, 0]; continue; }
    const l = Math.hypot(...s.travel) || 1, back: V3 = [-s.travel[0] / l, -s.travel[1] / l, -s.travel[2] / l];
    const along = (v: V3) => v[0] * back[0] + v[1] * back[1] + v[2] * back[2];
    const from = s.onto.map(i => at[i]).filter(Boolean), base = from.reduce<V3>((b, v) => (along(v) > along(b) ? v : b), from[0] ?? [0, 0, 0]);
    for (const p of s.parts) at[p] = [base[0] + back[0] * distance, base[1] + back[1] * distance, base[2] + back[2] * distance];
  }
  return at;
}

/** Exploded-view shifts for a built design, following its assembly plan. */
export const assemblyShifts = (d: Design, distance: number) => explodeShifts(planAssembly(d).steps, distance);

export function planAssembly(d: Design): AssemblyPlan {
  const rels = relations(d), byId = new Map(d.parts.map(p => [p.id, p]));
  const panels = new Map(d.parts.map(p => [p.id, toPanel(p, 'proxy')])), exact = new Map(d.parts.map(p => [p.id, toPanel(p, 'exact')]));
  const name = (i: number) => byId.get(i)!.name;
  const isWedge = (i: number) => byId.get(i)!.role === 'wedge';
  const lowZ = (i: number) => panels.get(i)!.pieces.length ? Math.min(...panels.get(i)!.pieces.flat().map(q => {
    const f = panels.get(i)!.frame;
    return f.o[2] + f.u[2] * q[0] + f.v[2] * q[1] - Math.abs(f.n[2]) * byId.get(i)!.t / 2;
  })) : 0;
  const locked: number[][] = [];

  // Disassemble `set`; returns the build steps for it (in build order).
  const build = (set: Set<number>): Step[] => {
    if (set.size <= 1) return [];
    const options = cuts(set, rels, panels, exact);
    if (!options.length) { locked.push([...set]); return []; }
    // Take the stool apart top down, one part at a time where possible: smallest set, lifting off before sliding out,
    // wedges before the parts they lock, highest first. Read backwards that is a bottom-up build, wedges last.
    const rank = (c: Cut) => [
      c.moving.length,
      c.d[2] > 0.5 ? 0 : c.d[2] < -0.5 ? 2 : 1,
      c.moving.some(isWedge) ? 0 : 1,
      -Math.min(...c.moving.map(lowZ)),
    ];
    options.sort((a, b) => { const ra = rank(a), rb = rank(b); for (let k = 0; k < ra.length; k++) if (ra[k] !== rb[k]) return ra[k] - rb[k]; return 0; });
    const c = options[0], moving = new Set(c.moving), rest = new Set([...set].filter(p => !moving.has(p)));
    const travel = neg(c.d);
    const onto = [...rest].filter(r => rels.some(x => moving.has(x.a) && x.b === r));
    const who = c.moving.length === 1 ? name(c.moving[0]) : `the unit of ${c.moving.map(name).join(', ')}`;
    const step: Step = {parts: c.moving, travel, onto, text: `${who}: ${travelWords(travel)}${onto.length ? `, into ${onto.map(name).join(' and ')}` : ''}`};
    return [...build(rest), ...build(moving), step];
  };
  const all = new Set(d.parts.map(p => p.id));
  const steps = build(all);
  // The first part placed: whatever no step moves.
  const moved = new Set(steps.flatMap(s => s.parts));
  const first = d.parts.filter(p => !moved.has(p.id)).map(p => p.id);
  if (first.length && !locked.length) steps.unshift({parts: first, travel: [0, 0, -1], onto: [], text: `${first.map(name).join(', ')}: stand it where the stool will be built`});

  // Locked-state check on the finished stool. A separation has two sides; the floor holds whatever stands on it,
  // so judge the side that does not (moving the other way). Two sides both on the floor can only slide apart.
  const onFloor = (ids: number[]) => ids.some(i => Math.abs(lowZ(i)) < 0.05);
  const loose: AssemblyPlan['loose'] = [], seenSplit = new Set<string>();
  for (const c of cuts(all, rels, panels, exact)) {
    let parts = c.moving, dir = c.d;
    const other = [...all].filter(i => !c.moving.includes(i));
    if (onFloor(parts) && !onFloor(other)) { parts = other; dir = neg(c.d); }
    const key = [...parts].sort((a, b) => a - b).join(',') + '|' + dir.join(',');
    if (seenSplit.has(key)) continue;
    seenSplit.add(key);
    const both = onFloor(parts) && onFloor(other);
    if (both && Math.abs(dir[2]) > 0.5) continue; // one side lifting off the other: gravity
    loose.push({parts, d: dir, hold: dir[2] > 0.5 ? 'seated' : dir[2] < -0.5 ? 'loose' : 'friction-only'});
  }
  return {ok: !locked.length, steps, locked, loose};
}

const dirWord = (d: V3) => (d[2] > 0.5 ? 'lifts straight off' : d[2] < -0.5 ? 'drops out' : `slides out ${d[0] > 0.5 ? 'toward +x' : d[0] < -0.5 ? 'toward −x' : d[1] > 0.5 ? 'toward +y' : 'toward −y'}`);

/** Assembly gates: a sequence exists; once built, nothing slides or drops out (lifting off under gravity is allowed). */
export function assemblyGates(d: Design, plan: AssemblyPlan): Gate[] {
  const byId = new Map(d.parts.map(p => [p.id, p.name])), names = (ids: number[]) => ids.map(i => byId.get(i)!);
  const gates: Gate[] = [];
  gates.push(plan.ok
    ? {stage: 'assembly', name: 'assembly sequence', passed: true, value: plan.steps.length, detail: `${plan.steps.length} steps${plan.steps.some(s => s.parts.length > 1) ? `, ${plan.steps.filter(s => s.parts.length > 1).length} of them a unit built first and moved in together` : ''}`, calibrated: true}
    : {stage: 'assembly', name: 'assembly sequence', passed: false, offenders: names(plan.locked[0]).slice(0, 8), detail: `${plan.locked.map(l => names(l).join(', ')).join('; ')} lock each other: no order of straight moves puts them together. Change a joint so they share a direction to slide in`, calibrated: true});
  const bad = plan.loose.filter(l => l.hold !== 'seated');
  for (const l of bad) gates.push({stage: 'assembly', name: `${l.hold === 'loose' ? 'loose' : 'not locked (friction-only)'}: ${names(l.parts).join(', ')}`, passed: false, offenders: names(l.parts).slice(0, 8), detail: `once built, ${names(l.parts).join(', ')} ${dirWord(l.d)}${l.hold === 'friction-only' ? ' with only friction to stop it' : ''}${d.parts.some(p => l.parts.includes(p.id) && p.role === 'wedge') ? '; a wedge that goes in sideways is held only by friction: lay its tenon plate flat so the wedge drops in' : ''}`, calibrated: true});
  if (!bad.length) gates.push({stage: 'assembly', name: 'locked when built', passed: true, detail: plan.loose.length ? `only ${[...new Set(plan.loose.flatMap(l => names(l.parts)))].join(', ')} can come away, and only by lifting straight off` : 'nothing can come away', calibrated: true});
  return gates;
}

export {toPanel};
export type {FlatPart, Joint};
