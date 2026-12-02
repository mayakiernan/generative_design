/**
 * The motif data types, kept apart from the geometry in motif.ts so page code can store and edit motifs without
 * loading the region kernel. motif.ts checks at compile time that its catalog names exactly these helpers.
 */
import {z} from 'zod';

/** Longest description or use kept on a motif (Claude's are clipped to it). */
export const TEXT_MAX = 600;

export const GEOMETRY = ['profile', 'stepped', 'radial', 'cutout-array', 'arch', 'proportion', 'other'] as const;
export const APPLIES_TO = ['seat', 'support', 'base', 'stretcher', 'any'] as const;
export const HELPER_IDS = ['stepped', 'profile', 'proportion', 'traced', 'sunburst', 'chevrons', 'arches', 'holes-grid', 'holes-ring', 'flutes'] as const;
export type HelperId = (typeof HELPER_IDS)[number];

export const Station = z.tuple([z.number(), z.number()]);

/** A motif as stored with the moodboard and handed to designs. */
export const Motif = z.object({
  id: z.string(),
  regionId: z.string(),
  imageId: z.string(),
  polarity: z.enum(['like', 'avoid']),
  /** What the region shows, in plain words. */
  description: z.string().max(TEXT_MAX),
  /** How a design should use it (or, for "avoid", what to stay away from). */
  use: z.string().max(TEXT_MAX).default(''),
  geometry: z.enum(GEOMETRY),
  appliesTo: z.enum(APPLIES_TO),
  helper: z.enum(HELPER_IDS),
  params: z.record(z.string(), z.number()),
  stations: z.array(Station).default([]),
  tracedOutline: z.array(z.array(z.tuple([z.number(), z.number()]))).nullable().default(null),
  userEdited: z.boolean().default(false),
});
export type Motif = z.infer<typeof Motif>;

/**
 * What the vision call returns for one region. Kept flat and free of numeric limits (structured outputs ignore
 * them); motifFromProposal applies the catalog.
 */
export const MotifProposal = z.object({
  description: z.string(),
  use: z.string(),
  geometry: z.enum(GEOMETRY),
  appliesTo: z.enum(APPLIES_TO),
  helper: z.enum(HELPER_IDS),
  params: z.array(z.object({name: z.string(), value: z.number()})),
  stations: z.array(z.object({halfWidth: z.number(), height: z.number()})),
});
export type MotifProposal = z.infer<typeof MotifProposal>;

/** What the synthesis call says about the moodboard as a whole. */
export const Synthesis = z.object({
  /** Two or three sentences: the style these regions add up to. */
  summary: z.string(),
  /** Traits several regions share (a stepped edge, rays, a heavy base). */
  shared: z.array(z.string()),
  /** Regions that pull in different directions, and how. */
  conflicts: z.array(z.object({regionIds: z.array(z.string()), text: z.string()})),
});
export type Synthesis = z.infer<typeof Synthesis>;
