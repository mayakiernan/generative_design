/**
 * Match: a like-for-like replica of the stool in a picture, built from the vision model's tracing (stoolRead.ts) as
 * a design file the judge can check.
 *
 *   planMatch    the traced read → the replica's numbers as traced, and the ways to try it, closest first
 *   matchSource  the numbers → build.mjs, an ordinary design file (it runs in a builder like any agent's file)
 *   variantsFor  the smallest changes to try when a replica does not pass, least visible first
 *   fitMatch     (matchFit.ts) tries them in a builder until one passes the judge's checks
 *   matchNotes   what is as traced, what had to change and why, and what flat sheet always changes
 *
 * The replica keeps the traced top outline, the traced leg silhouettes and where the legs stand. What flat sheet and
 * slot joints cannot keep, the notes say: plates are square-on (each leg turns to the nearest 0° or 90°), a rounded
 * edge becomes a cut edge, the top is one layer thick, and legs that meet only the top get joined (slot joints hold
 * nothing against lifting). Two legs are built from their tracings; any other count goes to the nearest family of
 * square-on plates, and the notes say so. Nothing assumes a number of legs.
 */
import {IN, type Brief} from './brief.js';
import {apart, aspectOf, kindOf, stanceOf, type Pt, type ReadLeg, type Stance, type StoolRead} from './stoolRead.js';

export type MatchLayout = 'legs' | 'cross' | 'pedestal';

/** One traced leg as built: its plane, where it stands (top frame, unit), its silhouette, and changes made to it. */
export interface MatchLeg {
  /** 'yz': the face runs across the top (along y); 'xz': along it (along x). */
  plane: 'yz' | 'xz';
  /** Where the middle of its top edge meets the top: x as a share of the top's length, y of its width, from the centre. */
  x: number; y: number;
  /** Silhouette: u across in top-lengths (0 at the middle of its top edge), v up from 0 (floor) to 1 (under the top). */
  outline: Pt[];
  /** How much its silhouette flares toward the floor (0 as traced), and how much wider it is overall (1 as traced). */
  spread: number; widen: number;
  /** Two posts made one slab: the opening between them (half-width in top-lengths, height as a share of the height). */
  arch?: {hw: number; h: number};
  /** A single post standing in as a plate: when it reaches over to slot into another, the reach is arched out. */
  post?: boolean;
  /** The traced legs it is built from (indices into the read). */
  from: number[];
}

/** The replica's numbers, mm. Every size scales together when the sheet is too small. */
export interface MatchParams {
  layout: MatchLayout;
  /** Floor to the top surface. */
  height: number;
  topL: number; topW: number;
  /** The top's outline from above, x and y each running -0.5 to 0.5. */
  top: Pt[];
  /** layout 'legs': the traced legs. */
  legs: MatchLeg[];
  /** How far every leg moves from where it was traced toward the top's nearer end or side, as a share of the way (0 as traced). */
  out: number;
  /**
   * Two legs square to each other (an L): how far both move toward the top's centre line, as a share of the way (0 as
   * traced), and whether one slots into the other (false: each stands on its own, held by its tabs in the top).
   */
  centre: number; join: boolean;
  /** cross / pedestal: a plate's width where it meets the top and at the floor (mm), and the base's share of the top. */
  legTop: number; legFoot: number; base: number;
  /** cross: an arch cut from each plate's bottom edge, leaving four feet. */
  arches: boolean;
  /** Depth of the web that joins two parallel legs under the top (mm). */
  web: number;
  /** Tabs from each leg into the top. */
  tabs: number;
}

export interface MatchCandidate {label: string; params: Partial<MatchParams>}
export interface MatchPlan {
  /** The numbers as traced, before anything is changed to pass. */
  start: MatchParams;
  /** Ways to build it, closest to the picture first. */
  candidates: MatchCandidate[];
  /** Feet the picture shows. */
  feetWanted: number;
  /** For each plate (layout 'legs'), how many degrees it turned to be square-on. */
  turned: number[];
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const r1 = (v: number) => Math.round(v * 10) / 10;
const r3 = (v: number) => Math.round(v * 1000) / 1000;

/** The tallest stool that makes sense, and the shortest worth calling one. */
const HEIGHT_RANGE: [number, number] = [220, 760];

/** Corner cutting (Chaikin): a traced polygon of a few points becomes a smooth outline. */
export function smooth(l: Pt[], rounds = 2): Pt[] {
  let out = l;
  for (let k = 0; k < rounds; k++) out = out.flatMap((p, i) => { const q = out[(i + 1) % out.length]; return [[0.75 * p[0] + 0.25 * q[0], 0.75 * p[1] + 0.25 * q[1]], [0.25 * p[0] + 0.75 * q[0], 0.25 * p[1] + 0.75 * q[1]]] as Pt[]; });
  return out;
}

/** A leg's width at its top edge and at the floor, in top-lengths, from its silhouette. */
export function legWidths(outline: Pt[]): {top: number; foot: number} {
  const at = (v0: number, v1: number) => { const us = outline.filter(q => q[1] >= v0 && q[1] <= v1).map(q => q[0]); return us.length > 1 ? Math.max(...us) - Math.min(...us) : 0; };
  const all = Math.max(...outline.map(q => q[0])) - Math.min(...outline.map(q => q[0]));
  return {top: at(0.85, 1) || all, foot: at(0, 0.15) || all};
}

/**
 * Both legs turned to one plane. They stand where traced along that plane's normal, but on opposite sides of the
 * middle: two legs on one side would collide or leave the other end bare.
 */
function parallelLegs(legs: MatchLeg[], plane: 'yz' | 'xz'): MatchLeg[] {
  const key = plane === 'yz' ? 'x' : 'y', [a, b] = legs[0][key] <= legs[1][key] ? [0, 1] : [1, 0];
  // A post turned parallel stands on its own like any slab: it no longer reaches over to another.
  const out = legs.map(l => ({...l, plane, post: false}));
  const gap = Math.max(0.2, Math.abs(legs[b][key] - legs[a][key])), mid = (legs[a][key] + legs[b][key]) / 2;
  if (legs[b][key] - legs[a][key] < 0.2) { out[a] = {...out[a], [key]: r3(mid - gap / 2)}; out[b] = {...out[b], [key]: r3(mid + gap / 2)}; }
  return out;
}

/** Square-on: the face runs along x within 45° of 0°, else across. */
const snap = (angle: number): {plane: 'yz' | 'xz'; off: number} => {
  const a = ((angle % 180) + 180) % 180, along = a < 45 || a > 135;
  return {plane: along ? 'xz' : 'yz', off: along ? Math.min(a, 180 - a) : Math.abs(90 - a)};
};
/** Legs further apart than this in the picture are not parallel; square-on, the nearest to that is square to each other. */
export const NOT_PARALLEL = 20;

/**
 * Snap the legs together, keeping how they stand to each other (the read's stance, which survives perspective better
 * than raw angles): legs read as parallel all take one plane; two legs square to each other or crossing take one
 * plane each (the one nearer an axis keeps it). Any other stance snaps each leg on its own.
 */
export function snapLegs(legs: {angle: number}[], stance: Stance): {plane: 'yz' | 'xz'; off: number}[] {
  const each = legs.map(l => snap(l.angle));
  if (legs.length < 2) return each;
  if (stance === 'parallel') {
    const cost = (plane: 'yz' | 'xz') => legs.reduce((sum, l) => sum + apart(l.angle, plane === 'yz' ? 90 : 0), 0);
    const plane = cost('yz') <= cost('xz') ? 'yz' : 'xz';
    return legs.map(l => ({plane, off: apart(l.angle, plane === 'yz' ? 90 : 0)}));
  }
  if (legs.length === 2 && (stance === 'square' || stance === 'crossing') && each[0].plane === each[1].plane) {
    const keep = each[0].off <= each[1].off ? 0 : 1, other = 1 - keep, plane = each[keep].plane === 'yz' ? 'xz' : 'yz';
    each[other] = {plane, off: apart(legs[other].angle, plane === 'yz' ? 90 : 0)};
  }
  return each;
}

/** True when two square-on legs touch in plan: each one's line reaches the other's traced top edge. */
function meet(read: StoolRead, legs: MatchLeg[]): boolean {
  const span = (l: MatchLeg) => { const us = l.outline.map(q => q[0]), c = l.plane === 'yz' ? read.legs[l.from[0]].y : l.x; return [c + Math.min(...us) - 0.02, c + Math.max(...us) + 0.02]; };
  const line = (l: MatchLeg) => (l.plane === 'yz' ? l.x : read.legs[l.from[0]].y);
  const [a, b] = legs, [a0, a1] = span(a), [b0, b1] = span(b);
  return line(b) >= a0 && line(b) <= a1 && line(a) >= b0 && line(a) <= b1;
}

/** Two posts made one slab, standing on the line through them, with an arch between them. */
function pairSlab(a: ReadLeg, b: ReadLeg, ia: number, ib: number, aspect: number): {leg: MatchLeg; off: number; misfit: number} {
  const dx = Math.abs(b.x - a.x), dy = Math.abs(b.y - a.y), across = dx < dy;
  const span = across ? dy : dx, wa = legWidths(a.outline), wb = legWidths(b.outline);
  const tw = Math.max(wa.top, wb.top) / 2, fw = Math.max(wa.foot, wb.foot) / 2, half = span / 2;
  const outline: Pt[] = [[-half - fw, 0], [half + fw, 0], [half + tw, 1], [-half - tw, 1]].map(([u, v]) => [r3(u), v] as Pt);
  const gap = half - Math.max(tw, fw);
  return {
    leg: {plane: across ? 'yz' : 'xz', x: r3((a.x + b.x) / 2), y: r3((a.y + b.y) / 2 / aspect), outline, spread: 0, widen: 1, ...(gap > 0.03 ? {arch: {hw: r3(gap), h: 0.72}} : {}), from: [ia, ib]},
    off: r1((Math.atan2(across ? dx : dy, Math.max(1e-6, span)) * 180) / Math.PI), misfit: (across ? dx : dy) / Math.max(0.05, span),
  };
}

/**
 * The plates for a read: each slab as traced, and posts paired into slabs (a post alone cannot lock into the top with
 * slots), at most two plates in all. Three posts: the two that line up best make a slab, and the third reaches over
 * and slots into it. Four: two parallel slabs, paired the way the posts line up best. Null when more plates remain.
 */
function platesFor(read: StoolRead, aspect: number): {legs: MatchLeg[]; turned: number[]; join: boolean} | null {
  const stance = stanceOf(read), snapped = snapLegs(read.legs, stance);
  const asTraced = (i: number): MatchLeg => { const l = read.legs[i]; return {plane: snapped[i].plane, x: r3(l.x), y: r3(l.y / aspect), outline: l.outline.map(([u, v]) => [r3(u), r3(v)] as Pt), spread: 0, widen: 1, from: [i]}; };
  const posts = read.legs.map((l, i) => i).filter(i => kindOf(read.legs[i]) === 'post');
  const slabs = read.legs.map((l, i) => i).filter(i => kindOf(read.legs[i]) !== 'post');
  if (read.legs.length === 2 && posts.length < 2) {
    // Two slabs square to each other that already meet in the picture (a T or an L) slot together; apart, they stand
    // apart. (Crossing ones cross-lap in the design file.)
    const legs = [0, 1].map(asTraced);
    return {legs, turned: [0, 1].map(i => snapped[i].off), join: legs[0].plane !== legs[1].plane && meet(read, legs)};
  }
  const L = read.legs;
  if (slabs.length === 0 && posts.length === 4) {
    const ways = [[[0, 1], [2, 3]], [[0, 2], [1, 3]], [[0, 3], [1, 2]]].map(w => w.map(([i, j]) => pairSlab(L[posts[i]], L[posts[j]], posts[i], posts[j], aspect)));
    const ok = ways.filter(w => w[0].leg.plane === w[1].leg.plane).sort((a, b) => (a[0].misfit + a[1].misfit) - (b[0].misfit + b[1].misfit));
    if (!ok.length) return null;
    return {legs: ok[0].map(x => x.leg), turned: ok[0].map(x => x.off), join: false};
  }
  if (posts.length === 3 && slabs.length === 0 || posts.length === 2 && slabs.length === 1) {
    // Pair the two posts that line up best (or the only two); the rest is the other plate, which slots into the pair.
    const pairs = posts.length === 3 ? [[0, 1], [0, 2], [1, 2]] : [[0, 1]];
    const best = pairs.map(([i, j]) => ({ij: [posts[i], posts[j]], p: pairSlab(L[posts[i]], L[posts[j]], posts[i], posts[j], aspect)})).sort((a, b) => a.p.misfit - b.p.misfit)[0];
    const rest = read.legs.map((l, i) => i).find(i => !best.ij.includes(i))!;
    const plane = best.p.leg.plane === 'yz' ? 'xz' : 'yz', l = L[rest];
    const other: MatchLeg = {...asTraced(rest), plane, ...(kindOf(l) === 'post' ? {post: true} : {})};
    return {legs: [best.p.leg, other], turned: [best.p.off, apart(l.angle, plane === 'yz' ? 90 : 0)], join: true};
  }
  return null;
}

export function planMatch(read: StoolRead, brief: Pick<Brief, 'machine'>): MatchPlan {
  const {proportions: pr} = read, aspect = aspectOf(read);
  const height = clamp(pr.heightMm, HEIGHT_RANGE[0], HEIGHT_RANGE[1]);
  const topL = clamp(height / pr.height, 200, 900), topW = topL * aspect;
  const t = brief.machine === 'cnc-12.7' ? 12.7 : 6.35;
  const top = smooth(read.top.outline).map(([x, y]) => [r3(x), r3(y / aspect)] as Pt);
  const widths = read.legs.map(l => legWidths(l.outline));
  const avg = (f: (w: {top: number; foot: number}) => number) => (widths.length ? widths.reduce((s, w) => s + f(w), 0) / widths.length : 0.3);
  const built = platesFor(read, aspect), legs = built?.legs ?? [];
  const start: MatchParams = {
    layout: 'legs', height: r1(height), topL: r1(topL), topW: r1(topW), top, legs, out: 0, centre: 0, join: built?.join ?? false,
    legTop: r1(clamp(avg(w => w.top) * topL, 3 * t, topL)), legFoot: r1(clamp(avg(w => w.foot) * topL, 3 * t, topL * 1.4)), base: 0.8, arches: false,
    web: r1(clamp(height * 0.22, 50, 120)), tabs: 2,
  };
  const c = (label: string, params: Partial<MatchParams>): MatchCandidate => ({label, params});
  const n = read.legs.length;
  let candidates: MatchCandidate[];
  if (built && legs.length === 2) {
    const label = n === 2 ? 'the two legs as traced' : `the ${n} legs as traced, ${legs.some(l => l.arch) ? 'posts paired into slabs' : 'as two plates'}`;
    candidates = [c(label, {})];
    if (legs[0].plane !== legs[1].plane && !start.join) candidates.push(c(`${label}, one slotted into the other`, {join: true}));
    // Second choices turn legs so both run the same way, across or along the top: two parallel legs joined by a web.
    // Legs already parallel get the other way too.
    // The first plate's way first.
    const ways = (legs[0].plane === 'xz' ? ['xz', 'yz'] : ['yz', 'xz']) as ('yz' | 'xz')[];
    for (const plane of ways) if (!legs.every(l => l.plane === plane)) candidates.push(c(`both legs ${dir(plane)} the top, joined by a web`, {legs: parallelLegs(legs, plane)}));
  } else if (n <= 1) {
    candidates = [c('a pedestal of two crossed plates on a base plate', {layout: 'pedestal', legTop: Math.min(start.legTop, topW * 0.6)}), c('two crossed plates', {layout: 'cross'})];
  } else {
    candidates = [c('two crossed plates with arches (four feet)', {layout: 'cross', arches: true}), c('two crossed plates', {layout: 'cross', arches: false})];
  }
  // Last resorts for any picture, so every one ends with the closest thing that passes: crossed plates with arches,
  // and two slabs across the top joined by a web, at the picture's leg widths. Their notes say the legs are not as traced.
  const have = new Set(candidates.map(x => x.label));
  const half = (w: number) => r3(w / start.topL / 2), slabLeg = (x: number): MatchLeg => ({plane: 'yz', x, y: 0, outline: [[-half(start.legFoot), 0], [half(start.legFoot), 0], [half(start.legTop), 1], [-half(start.legTop), 1]], spread: 0, widen: 1, from: []});
  const last: MatchCandidate[] = [
    c('two crossed plates with arches (four feet)', {layout: 'cross', arches: true}),
    c('two slabs across the top, joined by a web', {layout: 'legs', join: false, legs: [slabLeg(-0.3), slabLeg(0.3)]}),
  ];
  for (const x of last) if (!have.has(x.label) && !(n === 2 && x.params.layout === 'legs')) candidates.push(x);
  return {start, candidates, feetWanted: Math.max(1, n), turned: built ? built.turned.map(r1) : []};
}

/** The changes to try on a candidate when it does not pass, least visible first. Each builds on the one before. */
export function variantsFor(start: MatchParams, c: MatchCandidate): {label: string; p: MatchParams}[] {
  const p: MatchParams = {...start, ...c.params};
  if (p.layout === 'legs') {
    const legs = (spread: number, widen: number) => p.legs.map(l => ({...l, spread, widen}));
    // An L stands on a triangle: the leg along the top goes onto the middle line of the other, the two move apart, and
    // the feet flare, until the triangle holds the top's edge.
    if (p.legs.length === 2 && p.legs[0].plane !== p.legs[1].plane && p.join) return [
      {label: 'as traced', p},
      {label: 'legs further apart', p: {...p, out: 0.5}},
      {label: 'legs apart, feet flared', p: {...p, out: 0.7, legs: legs(0.6, 1)}},
      {label: 'legs apart, feet flared more', p: {...p, out: 0.7, legs: legs(0.9, 1)}},
      {label: 'legs apart, wide flared feet', p: {...p, out: 0.85, legs: legs(1.2, 1)}},
      {label: 'stronger', p: {...p, out: 0.85, legs: legs(1.2, 1.15), tabs: 3}},
    ];
    if (p.legs.length === 2 && p.legs[0].plane !== p.legs[1].plane) return [
      {label: 'as traced', p},
      {label: 'legs centred on the top', p: {...p, centre: 1}},
      {label: 'legs further apart', p: {...p, centre: 1, out: 0.5}},
      {label: 'legs apart, feet flared', p: {...p, centre: 1, out: 0.7, legs: legs(0.6, 1)}},
      {label: 'legs apart, feet flared more', p: {...p, centre: 1, out: 0.7, legs: legs(0.9, 1)}},
      {label: 'legs apart, wide flared feet', p: {...p, centre: 1, out: 0.7, legs: legs(1.1, 1)}},
      {label: 'stronger', p: {...p, centre: 1, out: 0.7, legs: legs(1.1, 1.15), tabs: 3}},
      {label: 'stronger still: wider legs, more tabs', p: {...p, centre: 1, out: 0.8, legs: legs(1.3, 1.3), tabs: 4}},
    ];
    return [
      {label: 'as traced', p},
      {label: 'legs a little further out', p: {...p, out: 0.3}},
      {label: 'legs further out', p: {...p, out: 0.6}},
      {label: 'legs further out, feet flared', p: {...p, out: 0.6, legs: legs(0.4, 1)}},
      {label: 'legs near the edge, feet flared', p: {...p, out: 0.85, legs: legs(0.6, 1)}},
      {label: 'legs near the edge, wide flared feet', p: {...p, out: 0.85, legs: legs(1, 1.2)}},
      {label: 'stronger', p: {...p, out: 0.85, legs: legs(1, 1.35), web: p.web * 1.5, tabs: 4}},
      {label: 'the top’s ends filled out', p: {...p, top: fillTop(p.top, 0.6), out: 0.85, legs: legs(0.6, 1)}},
    ];
  }
  const widest = Math.max(p.legFoot, p.legTop);
  const out = [
    {label: 'as read', p},
    {label: 'feet as wide as the tops', p: {...p, legFoot: widest}},
    {label: 'wide feet', p: {...p, legFoot: widest * 1.5, legTop: Math.max(p.legTop, p.topW * 0.8)}},
  ];
  if (p.layout === 'pedestal') out.push({label: 'a bigger base', p: {...p, base: 0.95}});
  if (p.layout === 'cross') out.push({label: 'feet reach past the top', p: {...p, legFoot: p.topL * 1.25}});
  return out;
}

/** Feet a layout stands on. */
export function feetOf(p: Pick<MatchParams, 'layout' | 'arches' | 'legs'>): number {
  if (p.layout === 'pedestal') return 1;
  if (p.layout === 'cross') return p.arches ? 4 : 2;
  return p.legs.length;
}

/**
 * The traced top blended toward a superellipse of the same length and width (fuller ends), by f: the last resort when
 * the top's narrow end leaves no room for a leg wide enough under it.
 */
export function fillTop(top: Pt[], f: number): Pt[] {
  return top.map(([x, y]) => {
    const a = Math.atan2(y, x), c = Math.cos(a), s = Math.sin(a), e = 2 / 2.8;
    const sx = 0.5 * Math.sign(c) * Math.abs(c) ** e, sy = 0.5 * Math.sign(s) * Math.abs(s) ** e;
    // Out along the same direction to the superellipse, then blended.
    const r = Math.hypot(x, y), R = Math.hypot(sx, sy), k = r > 1e-6 ? (1 - f) + f * (R / r) : 1;
    return [r3(x * k), r3(y * k)] as Pt;
  });
}

/** Every size multiplied by k (proportions kept). Leg silhouettes are in top-lengths, so they follow the top. */
export function scaleParams(p: MatchParams, k: number): MatchParams {
  return {...p, height: r1(p.height * k), topL: r1(p.topL * k), topW: r1(p.topW * k), legTop: r1(p.legTop * k), legFoot: r1(p.legFoot * k), web: r1(p.web * k)};
}

// The design file. Plain JavaScript: it runs in a builder worker like any agent's build.mjs, gets the SDK as fp, and
// may not contain the word the loader refuses (the keyword that loads a module), so nothing here mentions it.
const BODY = String.raw`export function build(fp) {
  const {shape: s, region: rg, t} = fp;
  const range = (v, lo, hi) => ({min: Math.round(Math.min(v, v * lo)), max: Math.round(Math.max(v, v * hi))});
  const H = fp.param('height', P.height, range(P.height, 0.6, 1.3));
  const L = fp.param('top-length', P.topL, range(P.topL, 0.6, 1.4));
  const W = fp.param('top-width', P.topW, range(P.topW, 0.6, 1.4));

  // The top: the traced outline, L long and W wide.
  const outline = P.top.map(([x, y]) => [x * L, y * W]);
  const top = fp.plate('top', {plane: 'xy', at: H - t / 2, outline: s.poly(outline), role: 'seat'});

  // Where the line x = c (axis 0) or y = c (axis 1) crosses the top: the other coordinate's [low, high].
  const span = (axis, c) => {
    const o = 1 - axis, hits = [];
    for (let i = 0; i < outline.length; i++) {
      const p = outline[i], q = outline[(i + 1) % outline.length];
      if ((p[axis] > c) !== (q[axis] > c)) hits.push(p[o] + ((c - p[axis]) * (q[o] - p[o])) / (q[axis] - p[axis]));
    }
    return hits.length ? [Math.min(...hits), Math.max(...hits)] : [0, 0];
  };
  // Tab holes keep this far inside the top's edge.
  const m = t + 6;
  // True when a leg's top edge on the line x = c (axis 0) or y = c (axis 1), from u0 to u1, stays m inside the top.
  const inside = (axis, c, u0, u1) => {
    const [lo, hi] = span(axis, c);
    return u0 >= lo + m && u1 <= hi - m && [u0, u1].every(u => { const [l, h] = span(1 - axis, u); return c - l >= m && h - c >= m; });
  };

  if (P.layout === 'legs') {
    const legs = P.legs.map((g, i) => {
      const axis = g.plane === 'yz' ? 0 : 1;
      // P.out moves it that share of the way from where it was traced toward the top's nearer end or side.
      const at0 = axis === 0 ? g.x * L : g.y * W, edge = Math.sign(at0 || 1) * (axis === 0 ? L : W) / 2;
      // Two legs square to each other. Standing apart (an L), P.centre brings both toward the top's centre line (the
      // leg along the top onto it, the leg across the top centred on it), so the triangle they stand on is square to
      // the top, and P.out carries the leg along the top toward the far end. Joined (a T), each moves out toward its
      // own side, and the one that reaches over reaches further. Legs at the middle stay there.
      const other = P.legs.length === 2 && P.legs[1 - i].plane !== g.plane ? P.legs[1 - i] : null;
      let at, c = axis === 0 ? g.y * W : g.x * L;
      const ext = axis === 0 ? L / 2 : W / 2, cext = axis === 0 ? W / 2 : L / 2;
      if (other && !P.join) {
        at = axis === 1 ? at0 * (1 - P.centre) : at0 + P.out * (edge - at0);
        if (axis === 0) c *= 1 - P.centre;
        if (axis === 1) { const far = (g.x >= other.x ? 1 : -1) * L / 2; c += P.out * (far - c) * 0.5; }
      } else {
        at = Math.abs(at0) > 0.08 * ext ? at0 + P.out * (edge - at0) : at0;
        if (other && Math.abs(c) > 0.08 * cext) c += P.out * (Math.sign(c) * cext - c) * 0.5;
      }
      // The traced silhouette in mm: flared toward the floor by g.spread, wider overall by g.widen. The flare starts
      // high (a square-root curve), so a flared foot keeps a full section rather than a thin tip.
      const pts = g.outline.map(([u, v]) => [u * L * g.widen * (1 + g.spread * Math.sqrt(Math.max(0, 1 - v))), v >= 0.92 ? H : v <= 0.06 ? 0 : v * H]);
      const tops = pts.filter(q => q[1] >= H).map(q => q[0]), top0 = tops.length > 1 ? Math.min(...tops) : -L * 0.05, top1 = tops.length > 1 ? Math.max(...tops) : L * 0.05;
      // Its top edge must sit inside the top with room for tab holes: slide it along its line and narrow it as little
      // as fits, but never below room for one tab (6t); only when even that does not fit does it step back inward.
      const fit = () => { const [lo, hi] = span(axis, at); c = Math.max(lo + m - top0 * k, Math.min(hi - m - top1 * k, c)); return inside(axis, at, c + top0 * k, c + top1 * k); };
      const floor = Math.min(1, (6 * t + 4) / Math.max(1, top1 - top0));
      let k = 1;
      for (let n = 0; n < 120 && !fit(); n++) { if (k * 0.97 >= floor) k *= 0.97; else at = at0 + (at - at0) * 0.9 - Math.sign(at || 1) * (Math.abs(at - at0) < 1 ? 3 : 0); }
      // Narrowing applies at the top edge and fades out toward the floor, so the feet keep their traced width.
      const shape = s.poly(pts.map(([u, z]) => [c + u * (k + (1 - k) * (1 - z / H)), z]));
      // Two posts made one slab: the opening between them, so they read as two legs.
      const arch = g.arch ? s.arch(c, g.arch.hw * L * g.widen, g.arch.h * H) : null;
      return {g, axis, at, c, shape, arch, top0: c + top0 * k, top1: c + top1 * k, name: 'leg-' + (i + 1)};
    });
    // Square to each other: when they are to be joined, one leg reaches over and slots into the other's face. The guest
    // is the leg whose line crosses the other's top edge; if neither does, the nearer one moves onto the other's end.
    // (Decided before any plate is made: a plate exists as soon as it is drawn.)
    let join = null, cross = null;
    if (legs.length === 2 && legs[0].axis !== legs[1].axis) {
      // Legs that cross through each other's middles lock with a cross-lap, whatever else is asked.
      const A = legs[0].axis === 0 ? 0 : 1, B = 1 - A, inside2 = (g, h) => g.at > h.top0 + t + 10 && g.at < h.top1 - t - 10;
      if (inside2(legs[A], legs[B]) && inside2(legs[B], legs[A])) cross = [A, B];
    }
    if (legs.length === 2 && legs[0].axis !== legs[1].axis && P.join && !cross) {
      const crosses = (g, h) => g.at > h.top0 + t + 10 && g.at < h.top1 - t - 10;
      const gi = crosses(legs[0], legs[1]) ? 0 : crosses(legs[1], legs[0]) ? 1 : Math.abs(legs[0].at) <= Math.abs(legs[1].at) ? 0 : 1;
      const guest = legs[gi], host = legs[1 - gi];
      if (!crosses(guest, host)) guest.at = Math.max(host.top0 + t + 12, Math.min(host.top1 - t - 12, guest.at));
      const face = host.at + (guest.c > host.at ? -t / 2 : t / 2);
      guest.shape = rg.union(guest.shape, s.rect(Math.min(face, guest.c), 0, Math.max(face, guest.c), H));
      // A post that reaches over keeps reading as a post: the reach is arched out below an apron.
      if (guest.g.post) {
        const inner = face < guest.c ? guest.top0 : guest.top1, hw = Math.abs(inner - face) / 2 - t - 8;
        if (hw > 12) guest.arch = s.arch((inner + face) / 2, hw, 0.72 * H);
      }
      join = [gi, 1 - gi];
    }
    const plates = legs.map(l => fp.plate(l.name, {plane: l.g.plane, at: l.at, outline: l.shape, role: 'support', grain: 1}));
    legs.forEach((l, i) => { if (l.arch) fp.cutOut(plates[i], l.arch); });
    if (join) fp.tab(plates[join[0]], plates[join[1]], {tabs: 2});
    if (cross) fp.crossLap(plates[cross[0]], plates[cross[1]]);
    if (legs.length === 2 && legs[0].axis === legs[1].axis) {
      // Two parallel legs: a web under the top ties them together, crossing both where their top edges overlap.
      const [a, b] = legs[0].at <= legs[1].at ? [0, 1] : [1, 0];
      const lo = Math.max(legs[0].top0, legs[1].top0), hi = Math.min(legs[0].top1, legs[1].top1);
      const mid = lo + 2 * t < hi ? (lo + hi) / 2 : (legs[0].c + legs[1].c) / 2, D = Math.max(6 * t + 4, Math.min(P.web, H * 0.45));
      const web = fp.plate('web', {plane: legs[0].axis === 0 ? 'xz' : 'yz', at: mid, outline: s.rect(legs[a].at - t / 2, H - D, legs[b].at + t / 2, H), role: 'support', grain: 0});
      fp.tab(web, plates[0]); fp.tab(web, plates[1]);
      fp.tab(web, top, {tabs: P.tabs + 2});
    }
    for (const p of plates) fp.tab(p, top, {tabs: P.tabs});
    return;
  }

  // Two plates crossing under the middle of the top (cross), or the same standing in a base plate (pedestal).
  const room = (axis, c, want) => {
    const [lo, hi] = span(axis, c), mid = (lo + hi) / 2;
    let a = Math.min(want, (hi - lo) / 2 - m);
    while (a > 2 * t && !inside(axis, c, mid - a, mid + a)) a -= 2;
    return [mid, Math.max(2 * t, a)];
  };
  const slab = (c, a, b) => s.poly([[c - b, 0], [c + b, 0], [c + a, H], [c - a, H]]);
  const ped = P.layout === 'pedestal';
  const [cx, ax] = room(1, 0, ped ? P.legTop / 2 : L), [cy, ay] = room(0, cx, ped ? P.legTop / 2 : W);
  const fx = ped ? ax * P.base / 0.8 : Math.max(ax * 0.5, P.legFoot / 2), fy = ped ? ay * P.base / 0.8 : Math.max(ay * 0.5, (P.legFoot / 2) * (W / L));
  const A = fp.plate('upright-a', {plane: 'xz', at: cy, outline: slab(cx, ax, fx), role: 'support', grain: 1});
  const B = fp.plate('upright-b', {plane: 'yz', at: cx, outline: slab(cy, ay, fy), role: 'support', grain: 1});
  if (P.arches && !ped) { fp.cutOut(A, s.arch(cx, fx * 0.5, H * 0.22)); fp.cutOut(B, s.arch(cy, fy * 0.5, H * 0.22)); }
  fp.crossLap(A, B);
  if (ped) {
    const base = fp.plate('base', {plane: 'xy', at: t / 2, outline: s.poly(outline.map(([x, y]) => [cx + (x - cx) * P.base, cy + (y - cy) * P.base])), role: 'base'});
    fp.tab(A, base, {tabs: 2});
    fp.tab(B, base, {tabs: 2});
  }
  fp.tab(A, top, {tabs: P.tabs});
  fp.tab(B, top, {tabs: P.tabs});
}
`;

/** The design file for a set of numbers: build.mjs with the numbers written in at the top. */
export function matchSource(p: MatchParams, title = 'Matched stool'): string {
  const keys: (keyof MatchParams)[] = ['layout', 'height', 'topL', 'topW', 'out', 'centre', 'join', 'legTop', 'legFoot', 'base', 'arches', 'web', 'tabs'];
  const lines = keys.map(k => `  ${k}: ${JSON.stringify(p[k])},`);
  const pts = (l: Pt[]) => `[${l.map(q => `[${q[0]}, ${q[1]}]`).join(', ')}]`;
  const legs = p.legs.map(l => `    {plane: '${l.plane}', x: ${l.x}, y: ${l.y}, spread: ${l.spread}, widen: ${l.widen}${l.arch ? `, arch: {hw: ${l.arch.hw}, h: ${l.arch.h}}` : ''}${l.post ? ', post: true' : ''}, outline: ${pts(l.outline)}},`);
  // The loader refuses any file with the keyword that loads a module in it, even in a comment: keep it out of the title.
  const name = title.replace(/\s+/g, ' ').replace(/\bimport\b/gi, 'imp.').slice(0, 120);
  return `// ${name}: a replica of a picture, as Match traced it and fitted it to the sheet, the machine and the load.
// Sizes in mm. The top's outline and each leg's silhouette are as traced (in shares of the top); change any of it,
// or the code below, like any design file.
const P = {
${lines.join('\n')}
  top: ${pts(p.top)},
  legs: [
${legs.join('\n')}
  ],
};

${BODY}`;
}

// ---- notes ----------------------------------------------------------------------------------------------------

/** What the fit did, as matchNotes reads it. */
export interface FitSummary {
  ok: boolean;
  params: MatchParams;
  /** The overall size factor the sheet forced (1 when it fitted as traced). */
  scale: number;
  /** The candidate that passed (or came closest), and the first one tried with the checks it failed. */
  chosen: MatchCandidate;
  first: {candidate: MatchCandidate; failing: string[]} | null;
  /** The chosen layout's tries in order, each with the checks it failed (the last is the chosen one). */
  trail: {label: string; failing: string[]}[];
  /** Why it is smaller than traced: the sheet, or (after the sheet) overloaded joints or plates; and the sheet's own factor. */
  shrunk: 'sheet' | 'strength' | null;
  sheetScale: number;
  /** The design's measured size and feet, from the judge. */
  size: {w: number; d: number; h: number} | null;
  feet: number | null;
}

const mm = (v: number) => `${Math.round(v)} mm`;
const inches = (v: number) => `${(v / IN).toFixed(1).replace(/\.0$/, '')} in`;
const pct = (v: number) => `${Math.round(v * 100)}%`;
const sheetText = (b: Pick<Brief, 'sheet'>) => (b.sheet.outline ? `your ${inches(b.sheet.w)} × ${inches(b.sheet.h)} piece` : `one ${inches(b.sheet.w)} × ${inches(b.sheet.h)} sheet`);
function dir(plane: 'yz' | 'xz') { return plane === 'yz' ? 'across' : 'along'; }

/** Why a try failed, in a few words, from the names of the checks it failed. */
export function failingWords(failing: string[]): string {
  const has = (re: RegExp) => failing.some(f => re.test(f));
  if (has(/tips/) && has(/unstable/)) return 'it tipped, or the top levered off a leg, under a load near the edge of the top';
  if (has(/tips/)) return 'it tipped under a load near the edge of the top';
  if (has(/unstable/)) return 'the top levered off a leg under a load near its edge';
  const out: string[] = [];
  if (has(/folds/)) out.push('it could rack');
  if (has(/hinge|stress|buckl|shear|crush|bearing|settle/)) out.push('a joint or plate was overloaded');
  if (has(/fits the sheet/)) out.push('the parts did not fit the sheet');
  if (!out.length && failing.length) out.push(`it failed ${failing.slice(0, 2).join(' and ')}`);
  return out.join(', and ');
}

/**
 * What is as traced and what had to change, from the read, the numbers as traced and the fitted ones. Short lines,
 * plain words; each change says why.
 */
export function matchNotes(read: StoolRead, plan: MatchPlan, fit: FitSummary, brief: Pick<Brief, 'sheet' | 'machine' | 'load'>): {matched: string[]; changed: string[]; sheet: string[]} {
  const matched: string[] = [], changed: string[] = [], sheet: string[] = [];
  const s0 = plan.start, p = fit.params, k = fit.scale, {top, legs: traced, proportions: pr, material} = read;
  const t = brief.machine === 'cnc-12.7' ? 12.7 : 6.35, tIn = brief.machine === 'cnc-12.7' ? '1/2 in' : '1/4 in';
  // Why each change was made: what the try before it failed.
  const before = (test: (label: string) => boolean) => { const i = fit.trail.findIndex(x => test(x.label)); return i > 0 ? failingWords(fit.trail[i - 1].failing) : ''; };

  const filled = p.top !== s0.top && p.top.some((q, i) => Math.abs(q[0] - s0.top[i][0]) + Math.abs(q[1] - s0.top[i][1]) > 1e-3);
  if (filled) changed.push(`The top's ends filled out toward a fuller oval (up to ${mm(Math.max(...p.top.map((q, i) => Math.hypot((q[0] - s0.top[i][0]) * p.topL, (q[1] - s0.top[i][1]) * p.topW))))}), so the legs can be wide enough under them${before(l => /filled/.test(l)) ? `. As traced, ${before(l => /filled/.test(l))}` : ''}`);
  else matched.push(`Top outline as traced, ${(p.topL / p.topW).toFixed(1)} : 1`);
  const fallback = p.layout !== 'legs' || p.legs.some(l => !l.from.length);
  if (p.layout === 'legs' && !fallback) {
    if (p.legs.every(l => l.spread === 0 && l.widen === 1 && l.from.length === 1 && !l.post)) matched.push(`${p.legs.length === 2 ? 'Both legs’' : 'Every leg’s'} silhouette as traced`);
    const was = s0.legs, turned = p.legs.map((l, i) => l.plane !== was[i].plane);
    const off = plan.turned.map((d, i) => ({d, i})).filter(x => x.d >= 4 && !turned[x.i]);
    const square = p.legs.length === 2 && p.legs[0].plane !== p.legs[1].plane;
    if (off.length) changed.push(`${off.length === p.legs.length ? 'Legs turned' : `Leg ${off[0].i + 1} turned`} ${off.map(x => `${Math.round(x.d)}°`).join(' and ')} to stand square ${square ? 'to each other and to the top' : off.length === 1 ? `${dir(p.legs[off[0].i].plane)} the top` : 'to the top'}: plates are cut square-on`);
    // Legs turned to another plane: say which, and what the legs as traced did.
    const asTraced = failingWords(fit.first?.failing ?? []) || 'it did not pass';
    const heavy = 'The picture\'s stool is solid wood and heavy enough to stay up; one in plywood weighs a fraction of that';
    if (turned.every(Boolean)) changed.push(`Both legs run ${dir(p.legs[0].plane)} the top, not ${dir(was[0].plane)} it. As traced, ${asTraced}: the top overhangs the legs most along its sides. ${heavy}`);
    else turned.forEach((tn, i) => { if (tn) changed.push(`Leg ${i + 1} runs ${dir(p.legs[i].plane)} the top like the other, not ${dir(was[i].plane)} it. Square to each other as traced, ${asTraced}: two legs that way stand on a triangle, and the top overhangs its open side. ${heavy}`); });
    const parallel = p.legs.length === 2 && p.legs[0].plane === p.legs[1].plane;
    if (parallel) {
      const da = Math.abs(traced[0].angle - traced[1].angle) % 180;
      if (Math.min(da, 180 - da) < 12) matched.push('Legs parallel, as in the picture');
      else if (!turned.some(Boolean)) changed.push(`Legs parallel: in the picture they are about ${Math.round(Math.min(da, 180 - da))}° apart, and square-on plates turn each to the nearest 0° or 90°`);
      changed.push(`A web ${mm(Math.max(6 * t + 4, Math.min(p.web, p.height * 0.45)))} deep joins the legs under the top: slot joints hold nothing against lifting or racking, so legs that meet only the top would lever off it or fold`);
    } else if (square) {
      matched.push('Legs square to each other, one across the top and one along it');
      if (p.join && !plan.start.join) changed.push(`One leg reaches over and slots into the other (they stand apart in the picture): standing apart, ${failingWords(fit.first?.failing ?? []) || 'it did not pass'}`);
      else if (p.join) matched.push('One leg slots into the other, where they meet in the picture');
      else if (p.tabs <= 2) matched.push(`The legs stand apart, each held by ${p.tabs} tabs in the top`);
      else changed.push(`The legs stand apart, each held by ${p.tabs} tabs in the top: two each were not enough for the load`);
    }
    for (const l of p.legs) if (l.from.length === 2) changed.push(`Legs ${l.from[0] + 1} and ${l.from[1] + 1} are one slab with an arch between them, so they read as two legs: a post alone cannot lock into the top with slots`);
    for (const l of p.legs) if (l.post) changed.push(`Leg ${l.from[0] + 1} reaches over to the slab beside it and slots in, with the reach arched out so it still reads as a leg`);
    // How far each leg moved from where it was traced (mm), as the design file moves it.
    const moves = p.legs.map((l, i) => {
      const across = l.plane === 'yz', at0 = across ? l.x * p.topL : l.y * p.topW, c0 = across ? l.y * p.topW : l.x * p.topL;
      if (!square) return p.out * ((across ? p.topL : p.topW) / 2 - Math.abs(at0));
      if (across) return Math.hypot(p.out * (Math.sign(at0 || 1) * p.topL / 2 - at0), p.centre * c0);
      const far = (l.x >= p.legs[1 - i].x ? 1 : -1) * p.topL / 2;
      return Math.hypot(p.centre * at0, p.out * (far - c0) * 0.5);
    });
    const whyOut = failingWords(fit.trail[0]?.failing ?? []), most = Math.max(...moves);
    if (most > 2) changed.push(`${square ? `Legs moved to stand square to the middle of the top and further apart (${moves.map((m, i) => `leg ${i + 1} by ${mm(m)}`).join(', ')}), so the triangle they stand on reaches the top's edge` : `Legs moved up to ${mm(most)} out toward the edge of the top, so it overhangs less`}${whyOut ? `. Where traced, ${whyOut}` : ''}`);
    else matched.push('Legs stand where the picture has them');
    const spread = Math.max(...p.legs.map(l => l.spread)), widen = Math.max(...p.legs.map(l => l.widen));
    if (spread > 0 || widen > 1) {
      const w0 = legWidths(p.legs[0].outline), foot = w0.foot * p.topL * p.legs[0].widen * (1 + p.legs[0].spread), footWas = w0.foot * s0.topL * k;
      const whyFlare = before(l => /flared|wide/.test(l)), first = p.legs[0].from.length === 1 ? `leg ${p.legs[0].from[0] + 1}` : `the slab of legs ${p.legs[0].from.map(i => i + 1).join(' and ')}`;
      changed.push(`Legs ${widen > 1 ? `${pct(widen - 1)} wider and ` : ''}flared toward the floor: ${first} is ${mm(foot)} across at the floor, not ${mm(footWas)}${whyFlare ? `. Without that, ${whyFlare}` : ''}`);
    }
  } else {
    changed.push(`Built as ${fit.chosen.label}, not the legs as traced: ${traced.length > 2 ? `${traced.length} legs cannot each be a plate of their own and still lock together with slots` : traced.length === 2 ? 'the two traced legs did not pass' : 'one support becomes crossed plates'}, so the legs are not as traced`);
    if (fit.first && fit.first.candidate.label !== fit.chosen.label) changed.push(`${fit.first.candidate.label[0].toUpperCase()}${fit.first.candidate.label.slice(1)} did not pass: ${failingWords(fit.first.failing)}`);
    const feet = fit.feet ?? feetOf(p);
    if (feet !== plan.feetWanted) changed.push(`${feet === 1 ? 'One base' : `${feet} feet`} instead of ${plan.feetWanted}`);
  }

  // Size and proportions.
  const h = fit.size?.h ?? p.height;
  if (k < 0.97) changed.push(`Smaller: ${mm(h)} tall, not about ${mm(pr.heightMm)} (everything scaled to ${pct(k)}, proportions kept), ${fit.shrunk === 'strength' ? `${fit.sheetScale < 0.97 ? `to fit ${sheetText(brief)} and then ` : ''}so its joints and plates carry the load in ${tIn} sheet` : `so every part fits ${sheetText(brief)}`}`);
  else matched.push(`About ${mm(h)} tall, as the picture suggests`);
  matched.push(`Height ${(p.height / p.topL).toFixed(2)} × the top's length, as traced`);
  if (h < 380 && brief.load.kind === 'seated-adult') changed.push('Low for sitting: a bigger sheet would let it stand taller');

  // What flat sheet and slots never carry over, whatever the picture: kept apart, since every replica has them.
  const thick = top.thickness * pr.heightMm * k;
  if (top.edge !== 'square') sheet.push(`Square ${tIn} edge, not ${top.edge === 'rounded' ? 'rounded' : top.edge === 'chamfered' ? 'chamfered' : 'shaped'}: cuts go straight through flat sheet. Sand or rout a small round-over afterwards to soften it`);
  if (thick > t * 1.6) sheet.push(`The top is one layer of ${tIn} sheet; the picture's is about ${mm(thick)} thick at this size`);
  sheet.push('Tabs from the legs show through the top as small rectangles: the legs lock into slots cut through it');
  const wood = material.wood.replace(/\s*\(.*?\)\s*/g, ' ').trim();
  if (wood) sheet.push(`${wood[0].toUpperCase()}${wood.slice(1)}${material.finish ? `, ${material.finish}` : ''} → plywood: use ${wood}-faced plywood, or stain and oil it, for the same look`);
  return {matched, changed, sheet};
}
