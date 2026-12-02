/**
 * The optional GPU vision service (SAM 2 outlines, DINOv2 / SigLIP vectors) as the rest of the code sees it. The
 * service runs as a scale-to-zero RunPod endpoint; jobs are submitted and polled, so a cold start never blocks the
 * page. Without the endpoint everything still works: regions stay boxes and the ranking uses the critic alone.
 */
import {z} from 'zod';

export const SegmentOutput = z.object({contours: z.array(z.array(z.tuple([z.number(), z.number()]))), score: z.number(), w: z.number(), h: z.number()});
export const EmbedOutput = z.object({vectors: z.array(z.array(z.number())), model: z.enum(['dinov2', 'siglip']), dim: z.number().int()});
export type SegmentOutput = z.infer<typeof SegmentOutput>;
export type EmbedOutput = z.infer<typeof EmbedOutput>;

/** A RunPod job's state, as /status returns it. */
export const JobStatus = z.object({
  id: z.string(),
  status: z.enum(['IN_QUEUE', 'IN_PROGRESS', 'COMPLETED', 'FAILED', 'CANCELLED', 'TIMED_OUT']),
  output: z.unknown().optional(),
  error: z.string().optional(),
});
export type JobStatus = z.infer<typeof JobStatus>;

export type VisionJob = {op: 'segment'; image: string; box: [number, number, number, number]} | {op: 'embed'; images: string[]; model: 'dinov2' | 'siglip'};

export interface VisionService {
  available(): Promise<boolean>;
  segment(image: string, box: [number, number, number, number]): Promise<SegmentOutput>;
  embed(images: string[], model?: 'dinov2' | 'siglip'): Promise<EmbedOutput>;
}

export class VisionUnavailable extends Error {}

/** The service when no endpoint is set up. */
export const noVision: VisionService = {
  available: async () => false,
  segment: async () => { throw new VisionUnavailable('the vision service is not set up'); },
  embed: async () => { throw new VisionUnavailable('the vision service is not set up'); },
};

/** Submit a job, then poll until it finishes or `timeoutMs` passes. */
export async function runJob<T>(o: {submit: (job: VisionJob) => Promise<string>; status: (id: string) => Promise<JobStatus>; job: VisionJob; parse: z.ZodType<T>; timeoutMs?: number; everyMs?: number; sleep?: (ms: number) => Promise<void>; signal?: AbortSignal}): Promise<T> {
  const sleep = o.sleep ?? (ms => new Promise(r => setTimeout(r, ms))), t0 = Date.now(), limit = o.timeoutMs ?? 180_000;
  const id = await o.submit(o.job);
  for (let wait = o.everyMs ?? 1500; ; wait = Math.min(wait * 1.5, 5000)) {
    if (o.signal?.aborted) throw new Error('stopped');
    const s = await o.status(id);
    if (s.status === 'COMPLETED') {
      const out = s.output as {error?: string} | undefined;
      if (out && typeof out === 'object' && 'error' in out && out.error) throw new Error(`vision service: ${out.error}`);
      return o.parse.parse(s.output);
    }
    if (s.status === 'FAILED' || s.status === 'CANCELLED' || s.status === 'TIMED_OUT') throw new Error(`vision job ${s.status.toLowerCase()}${s.error ? `: ${s.error}` : ''}`);
    if (Date.now() - t0 > limit) throw new Error(`the vision job was still ${s.status === 'IN_QUEUE' ? 'queued (a cold start?)' : 'running'} after ${Math.round(limit / 1000)} s`);
    await sleep(wait);
  }
}

/** A vision service over submit and status calls (the page's /api/stools ops, or RunPod directly from Node). */
export function pollingVision(o: {available: () => Promise<boolean>; submit: (job: VisionJob) => Promise<string>; status: (id: string) => Promise<JobStatus>; sleep?: (ms: number) => Promise<void>}): VisionService {
  return {
    available: o.available,
    segment: (image, box) => runJob({...o, job: {op: 'segment', image, box}, parse: SegmentOutput}),
    embed: (images, model = 'dinov2') => runJob({...o, job: {op: 'embed', images, model}, parse: EmbedOutput}),
  };
}

export const cosine = (a: number[], b: number[]) => {
  let d = 0, na = 0, nb = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) { d += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return na && nb ? d / Math.sqrt(na * nb) : 0;
};

/**
 * How close each candidate's renders are to the moodboard regions: for each candidate, the mean over regions of the
 * best cosine between that region's crop and any of the candidate's views. A diagnostic and a tie-break, never a gate.
 */
export async function regionSimilarity(svc: VisionService, crops: Record<string, string>, views: Record<string, string[]>): Promise<Record<string, number>> {
  const regionIds = Object.keys(crops), candIds = Object.keys(views);
  if (!regionIds.length || !candIds.length) return {};
  const regionVecs = (await svc.embed(regionIds.map(r => crops[r]))).vectors, out: Record<string, number> = {};
  for (const c of candIds) {
    const vs = (await svc.embed(views[c])).vectors;
    out[c] = regionVecs.reduce((s, rv) => s + Math.max(...vs.map(v => cosine(rv, v))), 0) / regionVecs.length;
  }
  return out;
}
