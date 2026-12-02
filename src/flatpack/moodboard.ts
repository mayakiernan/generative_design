/**
 * The moodboard: pictures, and boxes drawn on them around the exact parts that inspire, each with a note.
 * Each region says what kind of thing it points at (aspect), whether it is wanted or to be avoided, and whether the
 * shape should be traced (used as an outline) or only interpreted.
 *
 * Region boxes are stored in the stored image's pixels. Images are downscaled to at most MAX_EDGE on the long side
 * before they are kept, so a moodboard of several pictures stays well under request-size limits.
 */
import {z} from 'zod';
import {Motif, Synthesis} from './motif-schema.js';

export const MAX_EDGE = 1568;
/** Long edge of the pictures sent to read a region: the whole picture with the box drawn on it, and the crop. */
export const READ_EDGE = 1024, CROP_EDGE = 768, THUMB_EDGE = 512;
/** Largest request body the page sends (a Vercel Function takes at most 4.5 MB). */
export const MAX_REQUEST_BYTES = 4_400_000;

export const ASPECTS = ['silhouette', 'cutout', 'pattern', 'proportion', 'joint', 'other'] as const;
export const ASPECT_LABEL: Record<(typeof ASPECTS)[number], string> = {
  silhouette: 'Silhouette / outline',
  cutout: 'Cutout / opening',
  pattern: 'Pattern / ornament',
  proportion: 'Proportion / stance',
  joint: 'Joint / connection',
  other: 'Something else',
};

export const RegionShape = z.union([
  z.object({kind: z.literal('rect'), x: z.number(), y: z.number(), w: z.number().positive(), h: z.number().positive()}),
  z.object({kind: z.literal('mask'), contour: z.array(z.array(z.tuple([z.number(), z.number()])))}),
]);

export const MoodRegion = z.object({
  id: z.string(),
  imageId: z.string(),
  shape: RegionShape,
  note: z.string().default(''),
  aspect: z.enum(ASPECTS).default('silhouette'),
  polarity: z.enum(['like', 'avoid']).default('like'),
  trace: z.boolean().default(false),
});

export const MoodImage = z.object({id: z.string(), name: z.string(), w: z.number().positive(), h: z.number().positive(), fileId: z.string().optional()});

export const Moodboard = z.object({
  images: z.array(MoodImage),
  regions: z.array(MoodRegion),
  /** Read from the regions by Claude and edited on the page. */
  motifs: z.array(Motif).default([]),
  synthesis: Synthesis.nullable().default(null),
});
export type Moodboard = z.infer<typeof Moodboard>;
export type MoodRegion = z.infer<typeof MoodRegion>;
export type MoodImage = z.infer<typeof MoodImage>;

/** A bundle that travels between the page and the CLI: the moodboard plus each image as a data URL. */
export const MoodBundle = z.object({version: z.literal(1), moodboard: Moodboard, images: z.record(z.string(), z.string())});
export type MoodBundle = z.infer<typeof MoodBundle>;

export const emptyMoodboard = (): Moodboard => ({images: [], regions: [], motifs: [], synthesis: null});

/** Bounding box of a region in image pixels. */
export function regionBox(r: MoodRegion): {x: number; y: number; w: number; h: number} {
  if (r.shape.kind === 'rect') return {x: r.shape.x, y: r.shape.y, w: r.shape.w, h: r.shape.h};
  const pts = r.shape.contour.flat(), xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
  const x = Math.min(...xs), y = Math.min(...ys);
  return {x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y};
}

/** Problems that would make a moodboard unusable (dangling regions, boxes off the picture). */
export function moodboardIssues(m: Moodboard): string[] {
  const out: string[] = [], byId = new Map(m.images.map(i => [i.id, i]));
  for (const r of m.regions) {
    const im = byId.get(r.imageId);
    if (!im) { out.push(`region ${r.id} points at a missing picture`); continue; }
    const b = regionBox(r);
    if (b.x < -1 || b.y < -1 || b.x + b.w > im.w + 1 || b.y + b.h > im.h + 1) out.push(`region ${r.id} runs off its picture`);
  }
  return out;
}
