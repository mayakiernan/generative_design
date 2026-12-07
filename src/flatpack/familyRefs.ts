/**
 * The reference pictures of each style family, from the project's Figma moodboard, and what each one shows in words a
 * flat-pack design can follow (outlines of slabs, cuts, how they cross). Fixed text, shared by the page and the server:
 * a priority reference becomes a criterion quoting its description, and the critic sees its picture beside the
 * renders. The pictures themselves live with the page (src/studio/stools/families/<id>.jpg).
 */
import type {FamilyId} from './families.js';

export interface FamilyRef {id: string; family: FamilyId; text: string}

/** Most references a stool may put first; each adds a criterion and a picture the critic compares with. */
export const MAX_REFS = 3;

const R = (family: FamilyId, texts: string[]): FamilyRef[] => texts.map((text, i) => ({id: `${family}-${String(i + 1).padStart(2, '0')}`, family, text}));

export const FAMILY_REFS: FamilyRef[] = [
  ...R('float', [
    'a seat held only from its front edge: one continuous line runs down to the floor and back along it, leaving no legs under the back of the seat',
    'a thin cantilever frame under a flat seat: the line drops from the seat front, turns along the floor and loops back, open underneath',
    'a thick seat pad on a cantilever: the support curves down from the seat front and runs back along the floor as a runner',
    'a sling seat on a cantilever with squarer bends: the side line drops from the seat front, turns sharply along the floor and back',
    'a seat on a spiral: the support coils down from the seat in loops to a round ring on the floor',
    'a Z-shaped stand: a slanted upright rises from a floor runner to a top that reaches back over it, with a crossbar low down',
  ]),
  ...R('legs', [
    'round tops on slabs with U-shaped arches cut up from the floor, leaving rounded legs',
    'a square top on two crossing slabs with zigzag, faceted outlines',
    'a round top on crossing slabs shaped like arches, rounded at the top with a narrow gap at the floor',
    'a round top on wide slabs whose outlines swell out and curve back in like a vase, crossing at the centre',
    'a round top on one slab with a stack of rounded lumps for an outline beside a tall leaf-shaped slab',
    'a square top on two crossing slabs with deep V notches cut up from the floor and pointed feet',
    'a scalloped round top on crossing slabs with scalloped outlines all round',
    'a round top on two crossing slabs with a deep V cut up from the floor',
    'a squarish top on two crossing slabs with wavy outlines on both sides',
    'a round top on crossing slabs shaped as tall rounded arches with a half circle cut from the foot',
    'a small round top on three wide lobed slabs, each a bulb narrowing to a thin neck under the top, round a central post',
    'a round top on curved slab legs that arch outward to splayed feet, crossing under the centre',
    'a rounded triangle top on three thick legs that bow outward to the floor',
  ]),
  ...R('geometry', [
    'a round top on two crossed slabs: one with a deep U slot cut down from its top, the other with a large quarter circle taken from its side',
    'a round top on slabs with tall narrow U slots cut down from the top edge, so each slab reads as two legs joined at the floor',
    'a round top with a quarter cut away, on a plain cross of slabs lined up with the cut',
    'a round top on slabs where one slab has a large curved notch taken from its side',
    'a round top on a cross of slabs with rounded shoulders, crossed at the foot by a smaller half-disc slab',
  ]),
  ...R('irregular', [
    'a squarish top with notches and holes cut into its edge, on three slabs of different widths set at different places',
    'a top with one rounded corner over an upright slab, crossed by a large disc standing on its edge',
    'a kidney-shaped top on two plain slabs set in a V under it',
    'a pebble top on two slabs of different widths, one tapering toward the floor, set apart under one side',
    'a thick pebble top on two slabs crossing at an angle, their outer edges sloping in toward the top',
    'a round top on two slabs set at an angle, each narrowing toward the floor with one sloped edge',
    'soft, rounded forms: a cloud-shaped top on thick legs with fully rounded ends, one leg rising above the top',
    'a wide flat top on two crossing slabs: one a triangle with a round hole, the other with a wavy, lobed foot',
    'a soft rectangular top on two crossing slabs with lobed, curving outlines that flare at the feet',
  ]),
  ...R('balance', [
    'a round top on one tall slab whose outline sweeps to one side, crossed by a second slab, with a large crescent cut from the base',
  ]),
];

const BY_ID = new Map(FAMILY_REFS.map(r => [r.id, r]));
export const refById = (id: string) => BY_ID.get(id) ?? null;
export const refsOf = (family: FamilyId) => FAMILY_REFS.filter(r => r.family === family);
/** The ids that are real references of this family, in order, at most MAX_REFS, duplicates dropped. */
export const cleanRefs = (family: FamilyId | null | undefined, ids: readonly string[] | null | undefined): string[] =>
  family ? [...new Set(ids ?? [])].filter(id => BY_ID.get(id)?.family === family).slice(0, MAX_REFS) : [];
