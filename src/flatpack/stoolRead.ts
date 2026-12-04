/**
 * A stool traced from one picture, for Match: a like-for-like replica, so the read is geometry, not adjectives. The
 * top's outline seen from directly above, each leg's silhouette seen square-on to its face, where each leg meets the
 * top and which way its face runs, the height against the top's length, the top's thickness and edge, and the
 * material. What the vision model answers, and the cleaned copy the page builds from. Shared by the page and the
 * server, so both read one schema.
 *
 * Units: the top's frame, x along its long axis and y across it, both in top-lengths (the top runs x = -0.5 to 0.5).
 * A photo has no scale, so the one size in millimetres (the height) is a guess, and treated as one.
 */
import {z} from 'zod';

export const EDGE_PROFILES = ['square', 'rounded', 'chamfered', 'other'] as const;
/** How the legs stand to each other seen from above; the model reads this more reliably than exact angles. */
export const STANCES = ['parallel', 'square', 'crossing', 'radial', 'single'] as const;
export type Stance = (typeof STANCES)[number];
export const LEG_KINDS = ['slab', 'post'] as const;
export type LegKind = (typeof LEG_KINDS)[number];
export const USES = ['stool', 'side-table', 'plant-stand', 'bench', 'other'] as const;

const XY = z.object({x: z.number(), y: z.number()});
const UV = z.object({u: z.number(), v: z.number()});

/** What the vision model answers. Numbers carry no limits here (structured output ignores them); cleanRead clamps. */
export const ReadProposal = z.object({
  isStool: z.boolean().describe('True when the picture shows a stool, side table, plant stand or similar small piece with a top on legs.'),
  top: z.object({
    outline: z.array(XY).describe('16 to 24 points tracing the top’s outline once round, as seen from directly above (undo the perspective). x runs along the top’s longest direction from -0.5 to 0.5; y across it in the same units, so a top twice as long as wide spans y = -0.25 to 0.25. Put the fuller end, if any, where it is in the picture.'),
    thickness: z.number().describe('The top’s thickness at its edge ÷ the overall height.'),
    edge: z.enum(EDGE_PROFILES).describe('The edge profile: square-cut, rounded over, or chamfered.'),
    note: z.string().describe('A few words on the top.'),
  }),
  stance: z.enum(STANCES).describe('How the legs stand to each other seen from above: parallel (all faces the same way); square (two or more at right angles, not crossing, e.g. an L or T); crossing (they cross through each other, an X); radial (three or more spread round the centre); single (one central support).'),
  legs: z.array(z.object({
    kind: z.enum(LEG_KINDS).describe('slab: a flat panel much wider than it is thick; post: a narrow leg, round or square.'),
    x: z.number().describe('Where the middle of the leg’s top meets the underside of the top: x in the top’s frame.'),
    y: z.number().describe('The same, y.'),
    angle: z.number().describe('Seen from above, the direction the leg’s broad face runs, in degrees from the top’s x axis: 0 along the top’s length, 90 across it. For a round leg, 0.'),
    outline: z.array(UV).describe('6 to 16 points tracing the leg’s silhouette once round, seen square-on to its broad face. u across its width in top-lengths, 0 at the middle of its top edge, positive toward the top’s +x or +y; v up, 0 at the floor and 1 where it meets the top. Keep curves in the edges.'),
    note: z.string().describe('A few words on this leg.'),
  })).describe('Every leg or support that stands on the floor, one entry each.'),
  proportions: z.object({
    height: z.number().describe('Overall height ÷ the top’s length.'),
    heightMm: z.number().describe('Your best guess at the real overall height in mm, from the kind of piece and cues in the picture.'),
    use: z.enum(USES),
  }),
  material: z.object({
    wood: z.string().describe('The wood or material, e.g. walnut; empty if you cannot tell.'),
    finish: z.string().describe('The finish, e.g. oiled satin; empty if you cannot tell.'),
    color: z.string().describe('The main colour as a #rrggbb hex.'),
  }),
  features: z.array(z.string()).describe('Up to 6 other details a replica must keep (cut-outs, joinery, stretchers). Empty if none.'),
  summary: z.string().describe('One or two sentences describing the piece.'),
});
export type ReadProposal = z.infer<typeof ReadProposal>;

export type Pt = [number, number];
/** kind is missing on reads recorded before it was asked for: see kindOf. */
export interface ReadLeg {kind?: LegKind; x: number; y: number; angle: number; outline: Pt[]; note: string}
/** The cleaned read: outlines as point pairs, the top normalised to its frame, every number in range. */
export interface StoolRead {
  isStool: boolean;
  top: {outline: Pt[]; thickness: number; edge: (typeof EDGE_PROFILES)[number]; note: string};
  /** Missing on reads recorded before it was asked for: see stanceOf. */
  stance?: Stance;
  legs: ReadLeg[];
  proportions: {height: number; heightMm: number; use: (typeof USES)[number]};
  material: {wood: string; finish: string; color: string};
  features: string[];
  summary: string;
}

const clamp = (v: number, lo: number, hi: number, fallback: number) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback);
const text = (s: string, n: number) => s.replace(/\s+/g, ' ').trim().slice(0, n);
const ellipse = (aspect: number): Pt[] => Array.from({length: 20}, (_, i) => [0.5 * Math.cos((i / 20) * 2 * Math.PI), (0.5 / aspect) * Math.sin((i / 20) * 2 * Math.PI)]);
const area = (l: Pt[]) => l.reduce((s, p, i) => { const q = l[(i + 1) % l.length]; return s + p[0] * q[1] - q[0] * p[1]; }, 0) / 2;

/**
 * Keep what can be built from: the top re-centred and scaled so it runs exactly x = -0.5 to 0.5 (legs moved with
 * it), outlines with enough points, legs inside sensible bounds. A broken top outline becomes an ellipse.
 */
export function cleanRead(p: ReadProposal): StoolRead {
  let top: Pt[] = p.top.outline.filter(q => Number.isFinite(q.x) && Number.isFinite(q.y)).map(q => [clamp(q.x, -1, 1, 0), clamp(q.y, -1, 1, 0)]);
  if (top.length < 6 || Math.abs(area(top)) < 0.02) top = ellipse(1.4);
  const xs = top.map(q => q[0]), ys = top.map(q => q[1]);
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2, k = 1 / (Math.max(...xs) - Math.min(...xs));
  const frame = (x: number, y: number): Pt => [(x - cx) * k, (y - cy) * k];
  top = top.map(q => frame(q[0], q[1]));
  if (area(top) < 0) top.reverse();
  const legs: ReadLeg[] = p.legs.flatMap(l => {
    const outline: Pt[] = l.outline.filter(q => Number.isFinite(q.u) && Number.isFinite(q.v)).map(q => [clamp(q.u * k, -1.2, 1.2, 0), clamp(q.v, 0, 1, 0)]);
    if (outline.length < 3 || !Number.isFinite(l.x) || !Number.isFinite(l.y)) return [];
    const us = outline.map(q => q[0]), vs = outline.map(q => q[1]);
    if (Math.max(...us) - Math.min(...us) < 0.01 || Math.max(...vs) - Math.min(...vs) < 0.5) return [];
    const [x, y] = frame(l.x, l.y);
    return [{kind: l.kind, x: clamp(x, -0.7, 0.7, 0), y: clamp(y, -0.7, 0.7, 0), angle: ((clamp(l.angle, -360, 360, 0) % 180) + 180) % 180, outline, note: text(l.note, 200)}];
  }).slice(0, 8);
  const pr = p.proportions, m = p.material;
  return {
    isStool: p.isStool,
    top: {outline: top, thickness: clamp(p.top.thickness, 0.005, 0.25, 0.05), edge: p.top.edge, note: text(p.top.note, 200)},
    stance: p.stance,
    legs,
    proportions: {height: clamp(pr.height, 0.3, 3, 1), heightMm: clamp(pr.heightMm, 150, 1100, 450), use: pr.use},
    material: {wood: text(m.wood, 60), finish: text(m.finish, 80), color: /^#[0-9a-f]{6}$/i.test(m.color.trim()) ? m.color.trim().toLowerCase() : ''},
    features: p.features.map(f => text(f, 120)).filter(Boolean).slice(0, 6),
    summary: text(p.summary, 400),
  };
}

/** The top's width ÷ its length. */
export const aspectOf = (r: Pick<StoolRead, 'top'>) => { const ys = r.top.outline.map(q => q[1]); return Math.max(...ys) - Math.min(...ys); };

/** Degrees between two leg directions (0 to 90). */
export const apart = (a: number, b: number) => { const d = Math.abs(a - b) % 180; return Math.min(d, 180 - d); };

/** A leg's kind: as read, or for older reads, a post when its top edge is under an eighth of the top's length. */
export function kindOf(l: ReadLeg): LegKind {
  if (l.kind) return l.kind;
  const us = l.outline.filter(q => q[1] >= 0.85).map(q => q[0]), w = us.length > 1 ? Math.max(...us) - Math.min(...us) : Math.max(...l.outline.map(q => q[0])) - Math.min(...l.outline.map(q => q[0]));
  return w < 0.125 ? 'post' : 'slab';
}

/** How the legs stand: as read, or for older reads, from the count and the traced angles. */
export function stanceOf(r: Pick<StoolRead, 'stance' | 'legs'>): Stance {
  if (r.stance) return r.legs.length <= 1 ? 'single' : r.stance;
  if (r.legs.length <= 1) return 'single';
  if (r.legs.length === 2) return apart(r.legs[0].angle, r.legs[1].angle) < 20 ? 'parallel' : 'square';
  return r.legs.every(l => apart(l.angle, r.legs[0].angle) < 20) ? 'parallel' : 'radial';
}
