/**
 * A design as plain data for a viewer or a report: each part's placement and its exact material as convex pieces
 * (faces) and loops (edges), plus joints, issues and params. Safe to post between a worker and a page.
 */
import type {V2, V3} from '../slots/math.js';
import type {Frame} from '../slots/panel.js';
import type {Issue, Joint} from './joints.js';
import {frameOf, loopsOf, pieces, type FlatPart, type PartRole} from './part.js';
import {bounds} from './region.js';
import type {Design, ParamSpec, TestResult} from './sdk.js';

export interface PartView {id: number; name: string; role: PartRole; frame: Frame; t: number; pieces: V2[][]; loops: V2[][]}
export interface DesignView {
  parts: PartView[];
  joints: {id: number; type: Joint['type']; host: string; guest: string; wedge?: string; gravityLocked?: boolean; insertion: V3}[];
  issues: Issue[];
  params: ParamSpec[];
  tests: TestResult[];
  size: {w: number; d: number; h: number};
  machine: string;
  t: number;
}

export function partView(p: FlatPart): PartView {
  return {id: p.id, name: p.name, role: p.role, frame: frameOf(p.normal, p.offset), t: p.t, pieces: pieces(p, 'exact'), loops: loopsOf(p, 'exact')};
}

export function designView(d: Design): DesignView {
  const name = new Map(d.parts.map(p => [p.id, p.name]));
  const lo: V3 = [Infinity, Infinity, Infinity], hi: V3 = [-Infinity, -Infinity, -Infinity];
  for (const p of d.parts) {
    const b = bounds(p.outline.concat(...p.added));
    for (const q of [b.lo, b.hi] as V2[]) for (const h of [-p.t / 2, p.t / 2]) {
      const f = frameOf(p.normal, p.offset);
      const w: V3 = [f.o[0] + f.u[0] * q[0] + f.v[0] * q[1] + f.n[0] * h, f.o[1] + f.u[1] * q[0] + f.v[1] * q[1] + f.n[1] * h, f.o[2] + f.u[2] * q[0] + f.v[2] * q[1] + f.n[2] * h];
      for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], w[k]); hi[k] = Math.max(hi[k], w[k]); }
    }
  }
  return {
    parts: d.parts.map(partView),
    joints: d.joints.map(j => ({id: j.id, type: j.type, host: name.get(j.host)!, guest: name.get(j.guest)!, wedge: j.wedge !== undefined ? name.get(j.wedge) : undefined, gravityLocked: j.gravityLocked, insertion: j.insertion})),
    issues: d.issues, params: d.params, tests: d.tests,
    size: {w: hi[0] - lo[0], d: hi[1] - lo[1], h: hi[2] - lo[2]},
    machine: d.machine.label, t: d.t,
  };
}
