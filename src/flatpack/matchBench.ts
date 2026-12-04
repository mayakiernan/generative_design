/**
 * A bench of stool traces written by hand, one per kind of stool Match should copy: what "matches any design" is
 * measured against. Each is a StoolRead as the vision model would give it (the top's frame, top-lengths), so the
 * bench costs nothing to run. `jitter` moves angles and positions the way two reads of one photo differ.
 */
import type {Brief} from './brief.js';
import {GOLDEN, IN, parseBrief} from './brief.js';
import type {Pt, ReadLeg, StoolRead} from './stoolRead.js';

const TAU = Math.PI * 2;
/** A superellipse top, length 1, width w, squareness q (0 ellipse, 1 nearly rectangular), fuller at +x by egg. */
const topOf = (w: number, q = 0, egg = 0): Pt[] => Array.from({length: 24}, (_, i) => {
  const a = (i / 24) * TAU, e = 2 / (2 + 6 * q), c = Math.cos(a), s = Math.sin(a);
  const u = Math.sign(c) * Math.abs(c) ** e, v = Math.sign(s) * Math.abs(s) ** e;
  return [0.5 * u, (w / 2) * v * (1 + egg * u) / (1 + egg)];
});
/** A leg's silhouette: half-width a at the top, b at the floor (top-lengths). */
const slab = (a: number, b: number): Pt[] => [[-b, 0], [b, 0], [a, 1], [-a, 1]];
const leg = (kind: 'slab' | 'post', x: number, y: number, angle: number, outline: Pt[], note = ''): ReadLeg => ({kind, x, y, angle, outline, note});
const read = (o: Partial<StoolRead> & Pick<StoolRead, 'top' | 'legs' | 'stance'>, height: number, heightMm: number): StoolRead => ({
  isStool: true, proportions: {height, heightMm, use: 'stool'}, material: {wood: '', finish: '', color: ''}, features: [], summary: '', ...o,
});
const top = (outline: Pt[]) => ({outline, thickness: 0.05, edge: 'square' as const, note: ''});

export interface BenchCase {name: string; read: StoolRead; brief: Brief; note: string}
const DEFAULT = GOLDEN.artDecoLaser;

export const BENCH: BenchCase[] = [
  {name: 'trestle', note: 'two parallel slabs across a rounded-rectangle top', brief: DEFAULT,
    read: read({top: top(topOf(0.62, 0.6)), stance: 'parallel', legs: [leg('slab', -0.33, 0, 90, slab(0.24, 0.27)), leg('slab', 0.33, 0, 90, slab(0.24, 0.27))]}, 1.05, 440)},
  {name: 'x-cross', note: 'two slabs crossing under a round top', brief: DEFAULT,
    read: read({top: top(topOf(1)), stance: 'crossing', legs: [leg('slab', 0, 0, 0, slab(0.36, 0.42)), leg('slab', 0, 0, 90, slab(0.36, 0.42))]}, 1.1, 430)},
  {name: 'tee', note: 'a slab across one end, a second along the top meeting it', brief: DEFAULT,
    read: read({top: top(topOf(0.7)), stance: 'square', legs: [leg('slab', -0.26, 0, 90, slab(0.26, 0.3)), leg('slab', 0.06, 0, 0, [[-0.32, 0], [0.34, 0], [0.3, 1], [-0.32, 1]])]}, 1.0, 430)},
  {name: 'tripod', note: 'three posts round a round top', brief: DEFAULT,
    read: read({top: top(topOf(1)), stance: 'radial', legs: [90, 210, 330].map(d => leg('post', 0.32 * Math.cos((d / 360) * TAU), 0.32 * Math.sin((d / 360) * TAU), d, slab(0.04, 0.05)))}, 1.25, 450)},
  {name: 'four-post', note: 'four posts at the corners of a square top', brief: DEFAULT,
    read: read({top: top(topOf(1, 0.7)), stance: 'parallel', legs: [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([sx, sy]) => leg('post', 0.37 * sx, 0.37 * sy, 0, slab(0.045, 0.045)))}, 1.3, 450)},
  {name: 'pedestal', note: 'one central support under a round top', brief: DEFAULT,
    read: read({top: top(topOf(1)), stance: 'single', legs: [leg('post', 0, 0, 0, slab(0.12, 0.3))]}, 1.15, 460)},
  {name: 'five-leg', note: 'five posts, unevenly placed, under an oval top', brief: DEFAULT,
    read: read({top: top(topOf(0.8, 0.2)), stance: 'radial', legs: [[-0.35, -0.2], [0.05, -0.3], [0.38, -0.12], [0.3, 0.25], [-0.25, 0.27]].map(([x, y]) => leg('post', x, y, 0, slab(0.035, 0.045)))}, 1.1, 430)},
  {name: 'bench', note: 'two slabs across a long top, on a 4 × 4 ft sheet', brief: parseBrief({...DEFAULT, sheet: {w: 48 * IN, h: 48 * IN}}),
    read: read({top: top(topOf(0.32, 0.8)), stance: 'parallel', legs: [leg('slab', -0.4, 0, 90, slab(0.13, 0.15)), leg('slab', 0.4, 0, 90, slab(0.13, 0.15))]}, 0.42, 450)},
];

/** A read moved the way two reads of one photo differ: angles by up to ±deg, positions by up to ±d (seeded). */
export function jitter(r: StoolRead, seed: number, deg = 20, d = 0.03): StoolRead {
  let s = seed;
  const rnd = () => { s = (s * 16807) % 2147483647; return (s / 2147483647) * 2 - 1; };
  return {...r, legs: r.legs.map(l => ({...l, angle: ((l.angle + rnd() * deg) % 180 + 180) % 180, x: l.x + rnd() * d, y: l.y + rnd() * d}))};
}
