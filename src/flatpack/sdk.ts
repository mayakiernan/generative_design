/**
 * The panel SDK: what a design file (written by a person or an agent) calls to make a flat-pack stool.
 *
 *   export function build(fp) {
 *     const H = fp.param('height', 300, {min: 200, max: 460});
 *     const seat = fp.plate('seat', {plane: 'xy', at: H - fp.t / 2, outline: fp.shape.roundedBox(300, 300, 40), role: 'seat'});
 *     const a = fp.plate('a', {plane: 'xz', at: 0, outline: fp.shape.rect(-140, 0, 140, H), role: 'support'});
 *     const b = fp.plate('b', {plane: 'yz', at: 0, outline: fp.shape.rect(-140, 0, 140, H), role: 'support'});
 *     fp.crossLap(a, b);
 *     fp.tab(a, seat, {at: [-90, 90]});
 *     fp.tab(b, seat, {at: [-90, 90]});
 *   }
 *
 * Plates are square-on: 'xy' plates are horizontal and drawn in world (x, y); 'xz' and 'yz' plates are upright and
 * drawn in world (x, z) and (y, z), so their outlines use height above the floor. `at` is the mid-plane coordinate
 * along the plate's normal. Draw plates overlapping where they meet; joints turn each overlap into cuts. Any overlap
 * left without a joint is reported as a collision. Numbers that should be sized by the harness go through
 * fp.param with a range; the harness may override them, the design file never has to.
 */
import type {V2, V3} from '../slots/math.js';
import {collisions} from '../slots/collide.js';
import {minLigament} from '../slots/integrity.js';
import {crossLap, tabJoint, type Issue, type Joint, type JointOpts} from './joints.js';
import {mechanismOf} from './calibration.js';
import {deepFreeze, thickness, type MachineProfile} from './machine.js';
import {motifHandle, type Motif, type MotifHandle} from './motif.js';
import * as shape from './ornament.js';
import {AX, PLANE, localIndex, material, toPanel, toPlane, toWorld, touch, type Axis, type FlatPart, type Grain, type PartRole} from './part.js';
import * as regionOps from './region.js';
import {bounds, components, holes, outers, region as normalise, type Region} from './region.js';

export interface ParamSpec {name: string; value: number; init: number; min: number; max: number; role: 'free' | 'sizing'; setBy: 'code' | 'override'}
export interface TestResult {name: string; passed: boolean; detail: string | null}

export interface Design {
  machine: MachineProfile;
  t: number;
  parts: FlatPart[];
  joints: Joint[];
  params: ParamSpec[];
  issues: Issue[];
  tests: TestResult[];
}

export type Plane = 'xy' | 'xz' | 'yz';
const NORMAL: Record<Plane, Axis> = {xy: 'z', xz: 'y', yz: 'x'};

export interface PlateSpec {
  plane: Plane;
  /** Mid-plane position along the plate's normal (z for 'xy', y for 'xz', x for 'yz'). */
  at: number;
  outline: Region | V2[];
  role?: PartRole;
  /** Face grain along the outline's first (0) or second (1) drawing axis, or 'any'. Default: along the longer side. */
  grain?: Grain;
}

export interface CopyOpts {name?: string; mirror?: 'x' | 'y'; mirrorAt?: number; turn?: 90 | 180 | 270; move?: V3}

const asRegion = (o: Region | V2[]): Region => (o.length && typeof (o as V2[])[0][0] === 'number' ? [o as V2[]] : (o as Region));

/** What a run hands every design besides the machine: the moodboard's motifs, frozen for the run. */
export interface KitContext {motifs?: Motif[]}

export function createKit(machine: MachineProfile, overrides: Record<string, number> = {}, ctx: KitContext = {}) {
  const t = thickness(machine);
  const parts: FlatPart[] = [], joints: Joint[] = [], params: ParamSpec[] = [], issues: Issue[] = [], tests: TestResult[] = [];
  const names = new Set<string>();

  const newPart = (name: string, role: PartRole): FlatPart => {
    let n = name, k = 2;
    while (names.has(n)) n = `${name}-${k++}`;
    names.add(n);
    const p: FlatPart = {id: parts.length, name: n, role, normal: 'z', offset: 0, t, outline: [], added: [], jointCuts: [], ornament: [], grain: 0, version: 0};
    parts.push(p);
    return p;
  };

  const guard = <T,>(what: string, fn: () => T): T | null => {
    try { return fn(); } catch (e) {
      issues.push({level: 'error', code: 'joint', text: `${what}: ${e instanceof Error ? e.message : String(e)}`});
      return null;
    }
  };

  function transformed(p: FlatPart, f: (q: V3) => V3, name: string): FlatPart {
    const o = toWorld(p.normal, p.offset, [0, 0]), nEnd = toWorld(p.normal, p.offset, [0, 0], 1);
    const d = f(nEnd).map((x, i) => x - f(o)[i]);
    const normal = (['x', 'y', 'z'] as Axis[]).find(a => Math.abs(d[AX[a]]) > 0.5)!;
    const offset = f(o)[AX[normal]];
    const mapRegion = (r: Region): Region => r.map(l => l.map(q => toPlane(normal, f(toWorld(p.normal, p.offset, q)))));
    const c = newPart(name, p.role);
    c.normal = normal; c.offset = offset; c.t = p.t;
    c.outline = normalise(mapRegion(p.outline));
    c.added = p.added.map(r => normalise(mapRegion(r)));
    c.ornament = p.ornament.map(r => normalise(mapRegion(r)));
    if (p.grain === 'any') c.grain = 'any';
    else {
      const gAxis = PLANE[p.normal][p.grain], e0 = f(toWorld(p.normal, p.offset, [0, 0])), e1 = f(toWorld(p.normal, p.offset, gAxis === PLANE[p.normal][0] ? [1, 0] : [0, 1]));
      const w = (['x', 'y', 'z'] as Axis[]).find(a => Math.abs(e1[AX[a]] - e0[AX[a]]) > 0.5)!;
      c.grain = localIndex(normal, w);
    }
    if (p.jointCuts.length) issues.push({level: 'warn', code: 'copy-after-join', text: `${p.name} was copied after it was joined; copies take its outline and ornament but not its joint cuts. Copy first, then join each copy`, parts: [p.id, c.id]});
    touch(c);
    return c;
  }

  /** What a design file sees of a joint: a frozen copy, so changing it changes nothing the checks read. */
  const snapshot = (j: Joint | null) => (j ? deepFreeze(structuredClone(j)) : null);

  const kit = {
    /** Sheet thickness, mm. */
    t,
    /** The machine profile, read-only. */
    machine: deepFreeze(structuredClone(machine)) as MachineProfile,
    shape,
    region: regionOps,

    /** A design number with a range. The harness may set it (sizing, repair); the file never needs to. */
    param(name: string, init: number, range: {min: number; max: number; role?: 'free' | 'sizing'}): number {
      if (params.some(p => p.name === name)) throw new Error(`param "${name}" is declared twice`);
      if (!(range.min <= init && init <= range.max)) throw new Error(`param "${name}": ${init} is outside ${range.min}–${range.max}`);
      const o = overrides[name], value = o === undefined ? init : Math.min(range.max, Math.max(range.min, o));
      params.push({name, value, init, min: range.min, max: range.max, role: range.role ?? 'free', setBy: o === undefined ? 'code' : 'override'});
      return value;
    },

    plate(name: string, spec: PlateSpec): FlatPart {
      if (!(spec.plane in NORMAL)) throw new Error(`plate ${name}: plane must be 'xy', 'xz' or 'yz' (square-on plates only)`);
      const p = newPart(name, spec.role ?? 'other');
      p.normal = NORMAL[spec.plane]; p.offset = spec.at;
      p.outline = normalise(asRegion(spec.outline));
      if (!p.outline.length) throw new Error(`plate ${name}: the outline is empty`);
      const b = bounds(p.outline);
      p.grain = spec.grain ?? (b.hi[0] - b.lo[0] >= b.hi[1] - b.lo[1] ? 0 : 1);
      touch(p);
      return p;
    },

    /** Cut ornament out of a plate (holes, notches), in its drawing coordinates. Kept apart from joint cuts. */
    cutOut(p: FlatPart, r: Region | V2[]) { p.ornament.push(normalise(asRegion(r))); touch(p); },

    crossLap(a: FlatPart, b: FlatPart): Joint | null {
      return guard(`cross-lap ${a.name} × ${b.name}`, () => {
        const {joint, issues: is} = crossLap(joints.length, a, b, machine);
        joints.push(calibrateJoint(joint, machine)); issues.push(...is);
        return snapshot(joint)!;
      });
    },

    /** Guest's tabs into holes in the host (seat-capture when the host is horizontal). */
    tab(guest: FlatPart, host: FlatPart, opts: JointOpts = {}): Joint | null {
      return guard(`tab ${guest.name} → ${host.name}`, () => {
        const {joint, issues: is} = tabJoint(joints.length, guest, host, machine, opts, false, newPart);
        joints.push(calibrateJoint(joint, machine)); issues.push(...is);
        return snapshot(joint)!;
      });
    },

    /** Tusk tenon: the guest's tenon runs through the host and a wedge (made here, cut from the sheet) locks it. */
    tusk(guest: FlatPart, host: FlatPart, opts: JointOpts = {}): Joint | null {
      return guard(`tusk ${guest.name} → ${host.name}`, () => {
        const {joint, issues: is} = tabJoint(joints.length, guest, host, machine, opts, true, newPart);
        joints.push(calibrateJoint(joint, machine)); issues.push(...is);
        return snapshot(joint)!;
      });
    },

    /** A copy, mirrored across a vertical plane and/or turned about the vertical axis through the origin. */
    copy(p: FlatPart, o: CopyOpts = {}): FlatPart {
      const at = o.mirrorAt ?? 0, k = (o.turn ?? 0) / 90, mv = o.move ?? [0, 0, 0];
      const f = (q: V3): V3 => {
        let [x, y, z] = q;
        if (o.mirror === 'x') x = 2 * at - x;
        if (o.mirror === 'y') y = 2 * at - y;
        for (let i = 0; i < k; i++) [x, y] = [-y, x];
        return [x + mv[0], y + mv[1], z + mv[2]];
      };
      return transformed(p, f, o.name ?? `${p.name}'`);
    },

    /** Mirror copies of several plates across x = at ('x') or y = at ('y'). */
    mirror(ps: FlatPart[], axis: 'x' | 'y', at = 0): FlatPart[] {
      return ps.map(p => kit.copy(p, {mirror: axis, mirrorAt: at, name: `${p.name}-m${axis}`}));
    },

    /** Three more copies of each plate, turned 90°, 180° and 270° about the vertical axis through the origin. */
    radial4(ps: FlatPart[]): FlatPart[][] {
      return ([90, 180, 270] as const).map(turn => ps.map(p => kit.copy(p, {turn, name: `${p.name}-r${turn}`})));
    },

    /**
     * A motif from the moodboard, by id (or by its region id). place([x0, y0, x1, y1]) draws it in a box of a
     * plate's drawing coordinates: an 'outline' motif to use as (part of) a plate's outline, a 'cutout' motif to
     * pass to cutOut. Motifs from regions marked "avoid" can be read but not placed.
     */
    motif(id: string): MotifHandle {
      const all = ctx.motifs ?? [], m = all.find(x => x.id === id) ?? all.find(x => x.regionId === id);
      if (!m) throw new Error(`no motif "${id}"${all.length ? `; this run has ${all.map(x => x.id).join(', ')}` : '; this run has no moodboard motifs'}`);
      return motifHandle(m);
    },

    /** Every motif this run has, likes and avoids. */
    motifs(): MotifHandle[] { return (ctx.motifs ?? []).map(motifHandle); },

    /** The design's own check; failures are reported with the harness's. */
    test(name: string, ok: boolean, detail?: string) { tests.push({name, passed: !!ok, detail: detail ?? null}); },
    warn(text: string) { issues.push({level: 'warn', code: 'design', text}); },
  };
  return {kit, parts, joints, params, issues, tests, t};
}

export type Kit = ReturnType<typeof createKit>['kit'];

/** Scale a joint's capacities by the machine's measured factors (by failure mechanism); those become 'coupon'. */
export function calibrateJoint(j: Joint, m: MachineProfile): Joint {
  const f = m.calibration.factors;
  if (!f) return j;
  j.capacity = j.capacity.map(c => {
    const mech = mechanismOf(j.type, c.mode), k = mech ? f[mech] : undefined;
    return k ? {...c, value: c.value * k, source: 'coupon', basis: `${c.basis} × ${k.toFixed(2)} (${mech}, measured on test cuts)`} : c;
  });
  return j;
}
export type BuildFn = (fp: Kit) => void;

/** Run a design file and check its geometry (collisions, parts in one piece, thin webs). */
export function buildDesign(build: BuildFn, machine: MachineProfile, overrides: Record<string, number> = {}, ctx: KitContext = {}): Design {
  const {kit, parts, joints, params, issues, tests, t} = createKit(machine, overrides, ctx);
  build(kit);
  const d: Design = {machine, t, parts, joints, params, issues, tests};
  issues.push(...geometryIssues(d));
  return d;
}

/** Overlaps no joint resolved, parts cut in two, webs thinner than the machine can leave. */
export function geometryIssues(d: Design): Issue[] {
  const out: Issue[] = [], byId = new Map(d.parts.map(p => [p.id, p]));
  for (const p of d.parts) {
    const m = material(p, 'exact');
    const n = components(m).length;
    if (n === 0) out.push({level: 'error', code: 'part-empty', text: `${p.name} has no material left`, parts: [p.id]});
    else if (n > 1) out.push({level: 'error', code: 'part-split', text: `${p.name} is cut into ${n} separate pieces`, parts: [p.id]});
    if (n >= 1) {
      const lig = minLigament([...outers(m), ...holes(m)]);
      if (lig.width < d.machine.minFeature) out.push({level: 'error', code: 'thin-web', text: `${p.name} has a web only ${lig.width.toFixed(1)} mm wide near (${lig.at[0].toFixed(0)}, ${lig.at[1].toFixed(0)}); the ${d.machine.label} needs at least ${d.machine.minFeature} mm`, parts: [p.id]});
      else if (lig.width < d.machine.minBridge) out.push({level: 'warn', code: 'thin-web', text: `${p.name} narrows to ${lig.width.toFixed(1)} mm near (${lig.at[0].toFixed(0)}, ${lig.at[1].toFixed(0)}); below the ${d.machine.minBridge} mm bridge this machine profile keeps`, parts: [p.id]});
    }
  }
  const proxies = d.parts.map(p => toPanel(p, 'proxy'));
  for (const h of collisions(proxies)) {
    const A = byId.get(h.a)!, B = byId.get(h.b)!;
    // An ornament hole may make room the proxy fills in: re-check with the exact material.
    const exact = collisions([toPanel(A, 'exact'), toPanel(B, 'exact')]);
    if (!exact.length) continue;
    out.push({level: 'error', code: 'overlap', text: `${A.name} and ${B.name} overlap by ${exact[0].depth.toFixed(1)} mm with no joint between them; join them or move one`, parts: [A.id, B.id]});
  }
  const lowest = Math.min(...d.parts.map(p => {
    const m = material(p, 'proxy');
    if (p.normal === 'z') return p.offset - p.t / 2;
    return bounds(m).lo[1];
  }));
  if (Number.isFinite(lowest) && Math.abs(lowest) > 0.01) out.push({level: 'warn', code: 'floor', text: `the lowest point is at z = ${lowest.toFixed(1)} mm; designs stand on z = 0`});
  return out;
}

export {material, toPanel};
