/**
 * Motifs: what a moodboard region turns into once Claude has looked at it. A motif names one helper from a fixed
 * catalog and that helper's parameters, so a design file (or the agent) can place it on any plate with
 * fp.motif(id).place(box). Parameters are fractions of the box it is placed in, so a motif read from a photo
 * carries proportions, not millimetres.
 *
 * The catalog is the contract between the vision call and the geometry. Claude proposes a helper and numbers; the
 * code drops unknown names, clamps every number into its range and fills what is missing, and says what it changed.
 * A motif from a region marked "avoid" can be described and cited, never built.
 */
import type {V2} from '../slots/math.js';
import type {Moodboard} from './moodboard.js';
import {APPLIES_TO, GEOMETRY, HELPER_IDS, Motif, MotifProposal, Station, Synthesis, TEXT_MAX, type HelperId} from './motif-schema.js';
import {arch, chevrons, circle, mirror, pointedArch, polygon, profile, roundedBox, stepped, sunburst, union} from './ornament.js';
import {area, bounds, intersect, rectRegion, region as normalise, type Region} from './region.js';

export {APPLIES_TO, GEOMETRY, HELPER_IDS, Motif, MotifProposal, Station, Synthesis};

export interface Box {x0: number; y0: number; x1: number; y1: number}

interface ParamDef {min: number; max: number; init: number; int?: boolean; help: string}
interface HelperDef {
  /** 'outline': a silhouette filling the box (use as a plate's outline). 'cutout': holes to cut inside the box. */
  kind: 'outline' | 'cutout';
  help: string;
  params: Record<string, ParamDef>;
  /** Uses the motif's stations (profile) or its traced outline. */
  uses?: 'stations' | 'traced';
  build(p: Record<string, number>, b: Box, m: {stations: [number, number][]; tracedOutline: V2[][] | null}): Region;
}

/** How far a cutout may reach past its box (mm), so an opening through an edge stays open. */
const CUT_REACH = 60;

const W = (b: Box) => b.x1 - b.x0, H = (b: Box) => b.y1 - b.y0, CX = (b: Box) => (b.x0 + b.x1) / 2, CY = (b: Box) => (b.y0 + b.y1) / 2;
const hole = (sides: number, r: number, cx: number, cy: number): Region => (sides >= 3 ? polygon(Math.round(sides), r, cx, cy) : circle(r, cx, cy, 32));

/** The catalog. Every parameter is a plain number; flags are 0 or 1. */
export const HELPERS = {
  stepped: {
    kind: 'outline', help: 'Stepped (ziggurat) silhouette, symmetric, set back in equal tiers from the bottom up.',
    params: {
      tiers: {min: 2, max: 7, init: 3, int: true, help: 'number of tiers'},
      topRatio: {min: 0.15, max: 1, init: 0.5, help: 'width of the top tier as a share of the bottom tier'},
      flip: {min: 0, max: 1, init: 0, int: true, help: '1 to put the widest tier at the top'},
    },
    build: (p, b) => {
      const n = p.tiers, tiers: [number, number][] = Array.from({length: n}, (_, i) => {
        const f = n === 1 ? 1 : 1 - ((1 - p.topRatio) * i) / (n - 1);
        return [(W(b) / 2) * f, H(b) / n];
      });
      if (p.flip) tiers.reverse();
      return stepped(tiers, CX(b), b.y0);
    },
  },
  profile: {
    kind: 'outline', uses: 'stations', help: 'Free symmetric silhouette from stations [half-width share 0–0.5 of the box width, height share 0–1], bottom first. Waists, flares, bulges.',
    params: {},
    build: (_p, b, m) => profile(m.stations.map(([w, h]) => [Math.max(0.01, w) * W(b), b.y0 + h * H(b)] as [number, number]), CX(b)),
  },
  proportion: {
    kind: 'outline', help: 'A stance read from the picture: widths at the base, at a waist and at the top. aspect (height ÷ width) is advice for choosing the box; the outline always fills the box it is given.',
    params: {
      baseRatio: {min: 0.2, max: 1, init: 1, help: 'width at the bottom, share of the box width'},
      waistRatio: {min: 0.1, max: 1, init: 0.6, help: 'width at the waist, share of the box width'},
      waistAt: {min: 0.1, max: 0.9, init: 0.5, help: 'height of the waist, share of the box height'},
      topRatio: {min: 0.2, max: 1, init: 0.9, help: 'width at the top, share of the box width'},
      aspect: {min: 0.3, max: 4, init: 1.4, help: 'height ÷ width of the whole piece in the picture'},
    },
    build: (p, b) => profile([[(p.baseRatio * W(b)) / 2, b.y0], [(p.waistRatio * W(b)) / 2, b.y0 + p.waistAt * H(b)], [(p.topRatio * W(b)) / 2, b.y1]], CX(b)),
  },
  traced: {
    kind: 'outline', uses: 'traced', help: 'The region\'s own traced outline, scaled to fit the box and standing on its bottom edge (needs a traced region; approximate, photo perspective).',
    params: {},
    build: (_p, b, m) => {
      if (!m.tracedOutline?.length) throw new Error('this motif has no traced outline');
      const pts = m.tracedOutline.flat(), xs = pts.map(q => q[0]), ys = pts.map(q => q[1]);
      const x0 = Math.min(...xs), y0 = Math.min(...ys), w = Math.max(...xs) - x0 || 1, h = Math.max(...ys) - y0 || 1;
      // Centred across the box and standing on its bottom edge, so a traced upright meets the floor.
      const s = Math.min(W(b) / w, H(b) / h), ox = CX(b) - (w * s) / 2, oy = b.y0;
      return m.tracedOutline.map(l => l.map(([x, y]) => [ox + (x - x0) * s, oy + (y - y0) * s] as V2));
    },
  },
  sunburst: {
    kind: 'cutout', help: 'Rays around a centre: a full sunburst, or a fan rising from an edge.',
    params: {
      rays: {min: 3, max: 40, init: 9, int: true, help: 'number of rays'},
      innerRatio: {min: 0, max: 0.85, init: 0.3, help: 'inner radius as a share of the outer radius'},
      fill: {min: 0.15, max: 0.85, init: 0.5, help: 'share of each ray\'s angular slot that is cut'},
      taper: {min: 0, max: 0.9, init: 0.4, help: 'how much narrower a ray is at its inner end'},
      span: {min: 0.25, max: 1, init: 0.5, help: 'share of a full turn the rays cover (0.5 is a half fan)'},
      centerY: {min: 0, max: 1, init: 0, help: 'height of the centre in the box, 0 bottom edge to 1 top edge'},
    },
    build: (p, b) => {
      // A full sunburst sits at the box centre; a fan's centre is where centerY puts it.
      const full = p.span >= 0.999, cy = full ? CY(b) : b.y0 + p.centerY * H(b);
      const r1 = Math.min(W(b) / 2, full ? H(b) / 2 : Math.max(cy - b.y0, b.y1 - cy)) * 0.98;
      const mid = p.centerY <= 0.5 ? Math.PI / 2 : -Math.PI / 2, a = p.span * Math.PI;
      return sunburst({cx: CX(b), cy, r0: p.innerRatio * r1, r1, rays: p.rays, from: full ? 0 : mid - a, to: full ? Math.PI * 2 : mid + a, fill: p.fill, taper: p.taper});
    },
  },
  chevrons: {
    kind: 'cutout', help: 'Stacked chevrons filling the box: Λ shapes with the point up, or V shapes with flip 1.',
    params: {
      count: {min: 1, max: 8, init: 3, int: true, help: 'number of chevrons'},
      barRatio: {min: 0.03, max: 0.25, init: 0.08, help: 'bar thickness as a share of the box height'},
      gapRatio: {min: 0.03, max: 0.3, init: 0.08, help: 'gap between bars as a share of the box height'},
      flip: {min: 0, max: 1, init: 0, int: true, help: '1 to point the chevrons down (V shapes)'},
    },
    build: (p, b) => {
      const c = chevrons({cx: CX(b), cy: CY(b), w: W(b), h: H(b), count: p.count, bar: p.barRatio * H(b), gap: p.gapRatio * H(b)});
      return p.flip ? mirror(c, 'y', CY(b)) : c;
    },
  },
  arches: {
    kind: 'cutout', help: 'A row of arches cut up from the bottom edge of the box, open through it (place the box on a plate\'s bottom edge to leave legs between the arches), round or pointed.',
    params: {
      count: {min: 1, max: 5, init: 1, int: true, help: 'number of arches side by side'},
      widthRatio: {min: 0.2, max: 0.9, init: 0.6, help: 'each arch\'s width as a share of its slot'},
      heightRatio: {min: 0.15, max: 0.9, init: 0.5, help: 'arch height as a share of the box height'},
      pointed: {min: 0, max: 1, init: 0, int: true, help: '1 for pointed (gothic / deco) arches'},
    },
    build: (p, b) => {
      const slot = W(b) / p.count, hw = (slot * p.widthRatio) / 2, h = p.heightRatio * H(b);
      return union(...Array.from({length: p.count}, (_, i) => {
        const cx = b.x0 + slot * (i + 0.5);
        return p.pointed ? pointedArch(cx, hw, h, b.y0) : arch(cx, hw, h, b.y0);
      }));
    },
  },
  'holes-grid': {
    kind: 'cutout', help: 'A grid of holes (circles or regular polygons): perforation, lattice, checker.',
    params: {
      cols: {min: 1, max: 10, init: 3, int: true, help: 'columns'},
      rows: {min: 1, max: 10, init: 3, int: true, help: 'rows'},
      sizeRatio: {min: 0.15, max: 0.85, init: 0.5, help: 'hole size as a share of its cell'},
      sides: {min: 0, max: 8, init: 0, int: true, help: '0 for circles, 3–8 for polygons'},
    },
    build: (p, b) => {
      const cw = W(b) / p.cols, ch = H(b) / p.rows, r = (Math.min(cw, ch) * p.sizeRatio) / 2, out: Region[] = [];
      for (let i = 0; i < p.cols; i++) for (let j = 0; j < p.rows; j++) out.push(hole(p.sides, r, b.x0 + cw * (i + 0.5), b.y0 + ch * (j + 0.5)));
      return union(...out);
    },
  },
  'holes-ring': {
    kind: 'cutout', help: 'Holes in a ring around the box centre (a rosette).',
    params: {
      count: {min: 3, max: 24, init: 8, int: true, help: 'number of holes'},
      ringRatio: {min: 0.2, max: 0.85, init: 0.6, help: 'ring radius as a share of the half box'},
      sizeRatio: {min: 0.04, max: 0.3, init: 0.12, help: 'hole radius as a share of the half box'},
      sides: {min: 0, max: 8, init: 0, int: true, help: '0 for circles, 3–8 for polygons'},
    },
    build: (p, b) => {
      const R = Math.min(W(b), H(b)) / 2, rr = R * p.ringRatio, r = Math.min(R * p.sizeRatio, (Math.PI * rr) / p.count * 0.9);
      return union(...Array.from({length: p.count}, (_, i) => {
        const a = Math.PI / 2 + (i / p.count) * Math.PI * 2;
        return hole(p.sides, r, CX(b) + rr * Math.cos(a), CY(b) + rr * Math.sin(a));
      }));
    },
  },
  flutes: {
    kind: 'cutout', help: 'Parallel upright slots with rounded ends (fluting, ribs).',
    params: {
      count: {min: 2, max: 14, init: 5, int: true, help: 'number of slots'},
      widthRatio: {min: 0.15, max: 0.7, init: 0.4, help: 'slot width as a share of the pitch'},
      heightRatio: {min: 0.3, max: 1, init: 0.8, help: 'slot length as a share of the box height'},
    },
    build: (p, b) => {
      const pitch = W(b) / p.count, w = pitch * p.widthRatio, h = Math.max(w * 1.05, p.heightRatio * H(b));
      return union(...Array.from({length: p.count}, (_, i) => roundedBox(w, h, w / 2 - 0.01, b.x0 + pitch * (i + 0.5), CY(b))));
    },
  },
} satisfies Record<string, HelperDef>;

export type {HelperId};
// The catalog and the id list in motif-schema.ts must name the same helpers.
const _same: [Exclude<keyof typeof HELPERS, HelperId>, Exclude<HelperId, keyof typeof HELPERS>] extends [never, never] ? true : never = true;
void _same;
const DEF = HELPERS as Record<HelperId, HelperDef>;

/** Clamp parameters into the helper's ranges, fill defaults, drop unknown names; say what changed. */
export function cleanParams(helper: HelperId, given: Record<string, number>): {params: Record<string, number>; notes: string[]} {
  const def = DEF[helper], params: Record<string, number> = {}, notes: string[] = [];
  for (const k of Object.keys(given)) if (!(k in def.params)) notes.push(`dropped unknown parameter "${k}" for ${helper}`);
  for (const [k, d] of Object.entries(def.params)) {
    const raw = given[k];
    if (raw === undefined || !Number.isFinite(raw)) { params[k] = d.init; if (raw !== undefined) notes.push(`${k} was not a number; used ${d.init}`); continue; }
    let v = Math.min(d.max, Math.max(d.min, raw));
    if (d.int) v = Math.round(v);
    if (Math.abs(v - raw) > 1e-9) notes.push(`${k} ${raw} → ${v} (range ${d.min}–${d.max})`);
    params[k] = v;
  }
  return {params, notes};
}

/** Profile stations: clamp into [0, 0.5] × [0, 1], sort bottom to top, at least two. */
export function cleanStations(st: [number, number][]): {stations: [number, number][]; notes: string[]} {
  const notes: string[] = [];
  let out = st.filter(s => Number.isFinite(s[0]) && Number.isFinite(s[1])).map(([w, h]) => [Math.min(0.5, Math.max(0.01, w)), Math.min(1, Math.max(0, h))] as [number, number]);
  out.sort((a, b) => a[1] - b[1]);
  if (out.length < 2) { notes.push('a profile needs at least two stations; used a plain upright'); out = [[0.5, 0], [0.5, 1]]; }
  if (out[0][1] > 0) { out.unshift([out[0][0], 0]); }
  if (out[out.length - 1][1] < 1) out.push([out[out.length - 1][0], 1]);
  return {stations: out, notes};
}

export const motifId = (regionId: string) => `m-${regionId}`;

/** Turn Claude's proposal for a region into a motif, applying the catalog. Notes say what was changed. */
export function motifFromProposal(p: MotifProposal, region: {id: string; imageId: string; polarity: 'like' | 'avoid'; trace?: boolean}, tracedOutline: V2[][] | null = null): {motif: Motif; notes: string[]} {
  const notes: string[] = [];
  let helper = p.helper;
  if (helper === 'traced' && !tracedOutline) { notes.push('no traced outline for this region yet; used a proportion outline instead'); helper = 'proportion'; }
  const given: Record<string, number> = {};
  for (const {name, value} of p.params) given[name] = value;
  const cp = cleanParams(helper, given);
  notes.push(...cp.notes);
  let stations: [number, number][] = [];
  if (DEF[helper].uses === 'stations') { const cs = cleanStations(p.stations.map(s => [s.halfWidth, s.height])); stations = cs.stations; notes.push(...cs.notes); }
  const motif = Motif.parse({
    id: motifId(region.id), regionId: region.id, imageId: region.imageId, polarity: region.polarity,
    description: p.description.trim().slice(0, TEXT_MAX), use: p.use.trim().slice(0, TEXT_MAX), geometry: p.geometry, appliesTo: p.appliesTo,
    helper, params: cp.params, stations, tracedOutline, userEdited: false,
  });
  return {motif, notes};
}

/** Build a motif's shape inside a box (plate drawing coordinates, mm). Outlines fill the box; cutouts sit inside it. */
export function buildMotif(m: Motif, box: Box): Region {
  if (!(box.x1 - box.x0 > 1 && box.y1 - box.y0 > 1)) throw new Error(`motif ${m.id}: the box must be at least 1 mm each way`);
  const def = DEF[m.helper];
  if (!def) throw new Error(`motif ${m.id}: unknown helper "${m.helper}"`);
  const {params} = cleanParams(m.helper, m.params);
  const raw = def.build(params, box, {stations: m.stations.length ? m.stations : cleanStations([]).stations, tracedOutline: m.tracedOutline});
  // Outlines are the box's shape and stay inside it. Cutouts may run out through an edge on purpose (arches open
  // through the bottom of a plate), so they are only kept near the box, not trimmed flush to it: a trim at the edge
  // would leave a sliver of plate along it.
  const pad = def.kind === 'cutout' ? CUT_REACH : 0;
  const r = normalise(intersect(normalise(raw), rectRegion(box.x0 - pad, box.y0 - pad, box.x1 + pad, box.y1 + pad)));
  if (!r.length || area(r) < 1) throw new Error(`motif ${m.id} (${m.helper}) left nothing inside the box`);
  return r;
}

export const helperKind = (h: HelperId) => DEF[h].kind;

/** Problems with a motif list against its moodboard: unknown regions, duplicates, polarity that does not match. */
export function motifIssues(motifs: Motif[], mb: Moodboard): string[] {
  const out: string[] = [], regions = new Map(mb.regions.map(r => [r.id, r])), seen = new Set<string>();
  for (const m of motifs) {
    if (seen.has(m.id)) out.push(`motif ${m.id} appears twice`);
    seen.add(m.id);
    const r = regions.get(m.regionId);
    if (!r) { out.push(`motif ${m.id} points at region ${m.regionId}, which is not on the moodboard`); continue; }
    if (r.imageId !== m.imageId) out.push(`motif ${m.id} names picture ${m.imageId}, but region ${m.regionId} is on ${r.imageId}`);
    if (r.polarity !== m.polarity) out.push(`motif ${m.id} is marked ${m.polarity}, but its region is marked ${r.polarity}`);
  }
  return out;
}

/** The catalog as prompt text: helper ids, what each draws, and every parameter's range. */
export function catalogText(): string {
  return HELPER_IDS.map(id => {
    const d = DEF[id], ps = Object.entries(d.params).map(([k, p]) => `    - ${k}: ${p.min}–${p.max}${p.int ? ' (whole number)' : ''}, default ${p.init}. ${p.help}`);
    const extra = d.uses === 'stations' ? ['    - uses "stations" (halfWidth 0–0.5 of the box width, height 0–1), bottom first'] : d.uses === 'traced' ? ['    - only when the region is marked "trace" and has a traced outline'] : [];
    return [`- ${id} (${d.kind}): ${d.help}`, ...ps, ...extra].join('\n');
  }).join('\n');
}

/** The SDK's view of a motif: fp.motif(id). */
export interface MotifHandle {
  id: string; regionId: string; helper: HelperId; kind: 'outline' | 'cutout'; polarity: 'like' | 'avoid';
  description: string; use: string; appliesTo: Motif['appliesTo']; params: Record<string, number>; aspect: number | null;
  /** The motif's shape in a box of the plate's drawing coordinates. */
  place(box: Box | [number, number, number, number]): Region;
}

/** Height / width the motif wants: a proportion's aspect, or a traced outline's own; null when any box will do. */
function aspectOf(m: Motif): number | null {
  if (m.helper === 'proportion') return cleanParams('proportion', m.params).params.aspect;
  if (m.helper === 'traced' && m.tracedOutline?.length) {
    const pts = m.tracedOutline.flat(), w = Math.max(...pts.map(p => p[0])) - Math.min(...pts.map(p => p[0])), h = Math.max(...pts.map(p => p[1])) - Math.min(...pts.map(p => p[1]));
    return w > 0 ? h / w : null;
  }
  return null;
}

export function motifHandle(m: Motif): MotifHandle {
  const kind = helperKind(m.helper);
  return {
    id: m.id, regionId: m.regionId, helper: m.helper, kind, polarity: m.polarity, description: m.description, use: m.use, appliesTo: m.appliesTo,
    params: cleanParams(m.helper, m.params).params, aspect: aspectOf(m),
    place(box) {
      if (m.polarity === 'avoid') throw new Error(`motif ${m.id} is from a region marked "avoid": it says what not to make, so it cannot be placed`);
      const b = Array.isArray(box) ? {x0: box[0], y0: box[1], x1: box[2], y1: box[3]} : box;
      return buildMotif(m, b);
    },
  };
}

/** The area of a box a motif's cutout takes, 0–1: a quick check that ornament is not eating the plate. */
export function cutShare(m: Motif, box: Box): number {
  const b = bounds(rectRegion(box.x0, box.y0, box.x1, box.y1));
  return area(buildMotif(m, box)) / ((b.hi[0] - b.lo[0]) * (b.hi[1] - b.lo[1]));
}
