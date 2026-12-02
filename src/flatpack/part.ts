/**
 * Flat parts: square-on plates cut from one sheet.
 *
 * Every plate lies in an axis plane, named by its normal: 'z' (horizontal, drawn in world x,y), 'y' (upright, drawn
 * in world x,z) or 'x' (upright, drawn in world y,z). A plate's outline is drawn directly in those two world
 * coordinates, and `offset` is the world coordinate of its mid-plane along the normal. Thickness t is centred on the
 * mid-plane. So an upright plate's outline uses height above the floor as its second coordinate.
 *
 * Material = (outline ∪ added) − joint cuts − ornament cuts. The proxy used for collision and assembly checks fills
 * ornament holes back in: removing material never creates a collision, so a clear proxy is a sound pass.
 */
import type {V2, V3} from '../slots/math.js';
import type {Frame, Panel, Role} from '../slots/panel.js';
import {convexPieces, difference, holes, outers, region, union, type Region} from './region.js';

export type Axis = 'x' | 'y' | 'z';
export const AX: Record<Axis, 0 | 1 | 2> = {x: 0, y: 1, z: 2};
/** The two in-plane world axes of a plate with this normal, in drawing order (first is the outline's x). */
export const PLANE: Record<Axis, [Axis, Axis]> = {z: ['x', 'y'], y: ['x', 'z'], x: ['y', 'z']};
export const unit = (a: Axis): V3 => (a === 'x' ? [1, 0, 0] : a === 'y' ? [0, 1, 0] : [0, 0, 1]);
export const third = (a: Axis, b: Axis): Axis => (['x', 'y', 'z'] as Axis[]).find(c => c !== a && c !== b)!;

/** World point of local (q) on the mid-plane (h = offset along the normal from it). */
export function toWorld(normal: Axis, offset: number, q: V2, h = 0): V3 {
  const p: V3 = [0, 0, 0], [a, b] = PLANE[normal];
  p[AX[a]] = q[0]; p[AX[b]] = q[1]; p[AX[normal]] = offset + h;
  return p;
}
export const toPlane = (normal: Axis, p: V3): V2 => { const [a, b] = PLANE[normal]; return [p[AX[a]], p[AX[b]]]; };

/** Which local coordinate (0 or 1) of a plate with this normal runs along world axis w. */
export const localIndex = (normal: Axis, w: Axis): 0 | 1 => { const i = PLANE[normal].indexOf(w); if (i < 0) throw new Error(`axis ${w} is not in the plane of a ${normal}-normal plate`); return i as 0 | 1; };

export function frameOf(normal: Axis, offset: number): Frame {
  const [a, b] = PLANE[normal], u = unit(a), v = unit(b);
  const n: V3 = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  return {o: toWorld(normal, offset, [0, 0]), u, v, n};
}

export type CutKind = 'slit' | 'hole' | 'shoulder' | 'wedge-hole';
export type PartRole = 'seat' | 'support' | 'base' | 'stretcher' | 'wedge' | 'other';
/** Which local axis the face grain runs along ('any': strong enough either way, free to turn when nesting). */
export type Grain = 0 | 1 | 'any';

export interface FlatPart {
  id: number;
  name: string;
  role: PartRole;
  normal: Axis;
  offset: number;
  t: number;
  outline: Region;
  added: Region[];
  /** Material removed by joints. 'slit' and 'hole' receive another part (fit widens them at export); 'shoulder'
   * shapes this part's own tabs; 'wedge-hole' receives a wedge. */
  jointCuts: {joint: number; region: Region; kind: CutKind}[];
  ornament: Region[];
  grain: Grain;
  /** Bumped on every geometry change; caches key on it. */
  version: number;
  /** Test cuts only: added to the machine's fit on this part's joint cuts, and its own router relief. */
  fitDelta?: number;
  relief?: 'dogbone' | 'tbone';
}

const cache = new WeakMap<FlatPart, {version: number; exact?: Region; proxy?: Region; pieces?: {exact?: V2[][]; proxy?: V2[][]}}>();
function entry(p: FlatPart) {
  let e = cache.get(p);
  if (!e || e.version !== p.version) { e = {version: p.version, pieces: {}}; cache.set(p, e); }
  return e;
}

export const touch = (p: FlatPart) => { p.version++; };

/** The part's material. 'proxy' fills ornament holes (outline ∪ added − joint cuts); 'exact' removes ornament too. */
export function material(p: FlatPart, mode: 'exact' | 'proxy' = 'exact'): Region {
  const e = entry(p);
  if (mode === 'proxy') {
    if (!e.proxy) e.proxy = difference(union(p.outline, ...p.added), ...p.jointCuts.map(c => c.region));
    return e.proxy;
  }
  if (!e.exact) e.exact = p.ornament.length ? difference(material(p, 'proxy'), ...p.ornament) : material(p, 'proxy');
  return e.exact;
}

export function pieces(p: FlatPart, mode: 'exact' | 'proxy' = 'exact'): V2[][] {
  const e = entry(p);
  const hit = e.pieces![mode];
  if (hit) return hit;
  const out = convexPieces(material(p, mode));
  e.pieces![mode] = out;
  return out;
}

const ROLE: Record<PartRole, Role> = {seat: 'top', support: 'leg', base: 'plate', stretcher: 'beam', wedge: 'fin', other: 'plate'};

/** The part as a panel of the existing slot engine (collision, assembly planning, stability), with the same id. */
export function toPanel(p: FlatPart, mode: 'exact' | 'proxy' = 'proxy'): Panel {
  const m = material(p, mode), out = outers(m)[0] ?? [];
  return {id: p.id, name: p.name, role: ROLE[p.role], outline: out, frame: frameOf(p.normal, p.offset), t: p.t, cuts: [], pieces: pieces(p, mode)};
}

/** Material loops of a part, outer boundaries first. */
export function loopsOf(p: FlatPart, mode: 'exact' | 'proxy' = 'exact'): Region {
  const m = material(p, mode);
  return [...outers(m), ...holes(m)];
}

export const normaliseOutline = (r: Region) => region(r);
