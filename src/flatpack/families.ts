/**
 * Style families: named looks a stool must belong to, read from the project's Figma moodboard (frames Float, Legs,
 * Geometry, Irregular, Balance). A family leads the design; theme pictures the person adds only lend details.
 *
 * Each family is fixed text, shared by the page and the server, so nothing about it comes from a model:
 *   traits  what a render must show to belong to the family; each becomes a criterion the critic checks, quoting it
 *   avoid   what would take the stool out of the family; each becomes an "avoid" criterion
 *   build   how the family's look carries onto flat plates joined by slots, said honestly where it cannot carry over
 *           as photographed (bent tube, carved wood, leaning slabs)
 *
 * The brief keeps only the family's id, so the text cannot be changed from outside and a changed family changes the
 * brief (old designs are then tagged "earlier brief", and a checklist that quoted the old family goes stale).
 */
import type {Criterion} from './criteria.js';
import {refById} from './familyRefs.js';

export const FAMILY_IDS = ['float', 'legs', 'geometry', 'irregular', 'balance'] as const;
export type FamilyId = (typeof FAMILY_IDS)[number];

type View = Criterion['views'][number];
export interface Trait {text: string; weight: 'must' | 'should'; views: View[]}

export interface StyleFamily {
  id: FamilyId;
  name: string;
  /** One line for the picker. */
  summary: string;
  traits: Trait[];
  avoid: Trait[];
  /** How the look carries onto flat plywood plates. */
  build: string;
  /** Motif helpers that suit the family, for theme pictures. */
  helpers: string[];
}

export const FAMILIES: Record<FamilyId, StyleFamily> = {
  float: {
    id: 'float',
    name: 'Float',
    summary: 'The seat hovers: held from one side by a continuous profile, open underneath.',
    traits: [
      {text: 'the seat is carried from one side only, by a C or Z shaped side profile, with no support under its free edge', weight: 'must', views: ['side', 'iso', 'front']},
      {text: 'seen from the side, the support runs as one continuous line: a foot along the floor that rises and turns back under the seat', weight: 'must', views: ['side']},
      {text: 'most of the space under the seat is open', weight: 'should', views: ['front', 'side', 'low']},
    ],
    avoid: [
      {text: 'legs at the corners of the seat', weight: 'should', views: ['front', 'iso']},
      {text: 'a closed box under the seat', weight: 'should', views: ['iso', 'low']},
    ],
    build: 'The pictures are bent tube; in plywood the bend becomes the outline of a side plate. Cut two matching C or Z side plates, stand them parallel, and tie them with the seat and a cross plate (a stretcher or a back) slotted through both. The floor foot must reach well past the seat\'s centre under the free edge, or the stool tips when the free edge is loaded; the strength check will say so.',
    helpers: ['profile', 'traced', 'proportion'],
  },
  legs: {
    id: 'legs',
    name: 'Legs',
    summary: 'The legs are the character: wide sculpted slabs under a simple top.',
    traits: [
      {text: 'each leg\'s outline is shaped (waves, scallops, arches, lobes or rounded feet), not a plain rectangle', weight: 'must', views: ['front', 'side', 'iso']},
      {text: 'the legs are wide flat slabs that cross or fan out under the top and read as one sculpted base', weight: 'must', views: ['top', 'iso']},
      {text: 'the top stays simple, round or softly square, so the legs lead', weight: 'should', views: ['top', 'iso']},
    ],
    avoid: [
      {text: 'plain rectangular legs', weight: 'should', views: ['front', 'side']},
      {text: 'a busy top that competes with the legs', weight: 'should', views: ['top', 'iso']},
    ],
    build: 'Slab legs cross-lapped at the centre (two crossing, or three or more fanned round it with a shared hub) suit plates well; put the character in each slab\'s outline. Deep waves or scallops thin the slab between them: keep enough width at the narrowest point for the load, and keep the cross-lap slot clear of the cut edge.',
    helpers: ['profile', 'arches', 'proportion', 'stepped'],
  },
  geometry: {
    id: 'geometry',
    name: 'Geometry',
    summary: 'Primitive shapes: slabs with bold arcs, half circles and U cuts.',
    traits: [
      {text: 'bold primitive cut-outs (half circles, U shaped slots, arcs, quarter circles) taken out of the slabs, large against the slab', weight: 'must', views: ['front', 'side', 'iso']},
      {text: 'every edge is a straight line or a true arc', weight: 'must', views: ['front', 'side', 'top']},
      {text: 'the slabs meet in a plain cross or tee seen from above', weight: 'should', views: ['top']},
    ],
    avoid: [
      {text: 'freeform wavy outlines', weight: 'should', views: ['front', 'side']},
      {text: 'small decorative holes', weight: 'should', views: ['front', 'iso']},
    ],
    build: 'Cross-lapped slabs under a round or circle-segment top. The look is in large cuts: a half circle out of a slab\'s side, a U slot from its top, an arch from its foot. A large cut near the cross-lap or a tab weakens the slab there; keep a solid band of material round every joint.',
    helpers: ['arches', 'holes-grid', 'holes-ring', 'stepped'],
  },
  irregular: {
    id: 'irregular',
    name: 'Irregular',
    summary: 'Organic and asymmetric: pebble tops and supports that differ.',
    traits: [
      {text: 'the top is an organic, asymmetric outline (pebble, kidney or bean), not a circle or a rectangle', weight: 'must', views: ['top', 'iso']},
      {text: 'the supports differ from each other in width or shape and sit off-centre', weight: 'must', views: ['front', 'iso', 'top']},
      {text: 'nothing is mirror symmetric when seen from above', weight: 'should', views: ['top']},
    ],
    avoid: [
      {text: 'a perfectly round or rectangular top', weight: 'should', views: ['top']},
      {text: 'identical legs spaced evenly', weight: 'should', views: ['front', 'iso']},
    ],
    build: 'Pebble and kidney tops are plate outlines and cut well. Carved, rounded legs in the pictures become flat slabs whose outlines carry the softness: rounded corners, swelling or tapering sides, slabs of different widths set at different places under the top. Off-centre supports move the weight: check the load stays inside the footprint.',
    helpers: ['profile', 'traced', 'proportion'],
  },
  balance: {
    id: 'balance',
    name: 'Balance',
    summary: 'Poised, not planted: a sweeping support that looks like it leans.',
    traits: [
      {text: 'one dominant support whose outline sweeps or leans to one side, so the stool looks poised rather than planted', weight: 'must', views: ['front', 'side', 'iso']},
      {text: 'a large curved cut (a crescent or quarter circle) where the support meets the floor or the top', weight: 'must', views: ['front', 'side']},
      {text: 'a round top that looks off balance over its base yet stands', weight: 'should', views: ['iso', 'front']},
    ],
    avoid: [
      {text: 'a symmetric stance of matching legs', weight: 'should', views: ['front', 'iso']},
      {text: 'a support that is a plain rectangle', weight: 'should', views: ['front', 'side']},
    ],
    build: 'Plates stand square-on, so the lean is drawn into an outline, not tilted: a slab whose sides slope or sweep to one side, crossed by a second, smaller slab that steadies it, with a large curved cut opening one side. Keep the floor contacts wide enough that the round top, loaded at its edge, stays inside them.',
    helpers: ['profile', 'proportion', 'arches'],
  },
};

export const familyOf = (id: FamilyId | null | undefined): StyleFamily | null => (id ? FAMILIES[id] ?? null : null);

/** The descriptions of the priority references (ids already cleaned with cleanRefs). */
const refTexts = (refs: readonly string[] = []) => refs.map(id => refById(id)?.text).filter((t): t is string => !!t);

/** The family's words a criterion may quote, with its priority references': one line each, so a quote cannot splice two together. */
export const familyLines = (f: StyleFamily, refs: readonly string[] = []) => [f.name, ...f.traits.map(t => t.text), ...f.avoid.map(t => t.text), ...refTexts(refs)];

/**
 * The family's own criteria, fixed (no model call): its traits as wants (f1, f2…), then each priority reference the
 * person double-clicked as a must (p1, p2…, the critic sees its picture), then what the family avoids.
 */
export function familyCriteria(f: StyleFamily, refs: readonly string[] = []): Criterion[] {
  const one = (t: Trait, polarity: 'want' | 'avoid'): Criterion => ({id: '', text: cap(t.text), polarity, weight: t.weight, source: {kind: 'text', quote: t.text}, views: t.views});
  const wants = f.traits.map(t => one(t, 'want')), avoids = f.avoid.map(t => one(t, 'avoid'));
  wants.forEach((c, i) => { c.id = `f${i + 1}`; });
  avoids.forEach((c, i) => { c.id = `f${wants.length + i + 1}`; });
  const picks: Criterion[] = refTexts(refs).map((t, i) => ({id: `p${i + 1}`, text: `Takes after the priority reference: ${t}`, polarity: 'want', weight: 'must', source: {kind: 'text', quote: t}, views: ['iso', 'front', 'side']}));
  return [...wants, ...picks, ...avoids];
}

const cap = (s: string) => s[0].toUpperCase() + s.slice(1);

/** The family as the agent and the directions planner read it. */
export function familyText(f: StyleFamily, refs: readonly string[] = []): string {
  const picks = refTexts(refs);
  return [
    `Style family: ${f.name}. ${f.summary} The family leads: every design must clearly belong to it.`,
    `It must show: ${f.traits.map(t => `${t.text} (${t.weight})`).join('; ')}.`,
    picks.length ? `Priority reference${picks.length === 1 ? '' : 's'} the person picked from the family's pictures, to style after first (must; interpret in flat plates where a picture relies on carving or bent tube): ${picks.map(t => `"${t}"`).join('; ')}.` : '',
    `It must not show: ${f.avoid.map(t => t.text).join('; ')}.`,
    `In plywood plates: ${f.build}`,
  ].filter(Boolean).join('\n');
}

/** Said wherever theme pictures are read or used next to a family. */
export const THEME_NOTE = 'Theme pictures (moodboard motifs) are secondary: they lend details, proportions or ornament, and may not show furniture at all (a building, a plant, a pattern). Use a theme only where it fits the family; when the two pull apart, the family wins.';
