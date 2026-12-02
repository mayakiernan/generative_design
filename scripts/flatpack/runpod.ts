// The vision service on RunPod serverless, called from Node (the command line, and the server behind
// POST /api/stools ops vision-submit / vision-status). The RunPod key and endpoint id stay on the server.
import {z} from 'zod';
import {JobStatus, pollingVision, type VisionJob, type VisionService} from '../../src/flatpack/visionService.js';

const BASE = 'https://api.runpod.ai/v2';
const Submitted = z.object({id: z.string(), status: z.string().optional()});

export interface RunpodConfig {apiKey?: string; endpoint?: string; fetch?: typeof fetch}

export const visionConfigured = (c: RunpodConfig) => !!(c.apiKey && c.endpoint && /^[a-z0-9-]+$/i.test(c.endpoint));

async function call(c: RunpodConfig, path: string, init: RequestInit = {}): Promise<unknown> {
  const res = await (c.fetch ?? fetch)(`${BASE}/${c.endpoint}${path}`, {...init, headers: {'Content-Type': 'application/json', Authorization: `Bearer ${c.apiKey}`, ...(init.headers ?? {})}});
  const text = await res.text();
  if (!res.ok) throw new Error(`RunPod answered ${res.status}${text ? `: ${text.slice(0, 200)}` : ''}`);
  return JSON.parse(text);
}

export const submitJob = async (c: RunpodConfig, job: VisionJob) => Submitted.parse(await call(c, '/run', {method: 'POST', body: JSON.stringify({input: job})})).id;
export const jobStatus = async (c: RunpodConfig, id: string) => JobStatus.parse(await call(c, `/status/${encodeURIComponent(id)}`));

export function runpodVision(c: RunpodConfig, sleep?: (ms: number) => Promise<void>): VisionService {
  return pollingVision({available: async () => visionConfigured(c), submit: job => submitJob(c, job), status: id => jobStatus(c, id), sleep});
}

/* Request bodies for POST /api/stools. */
const DataUrl = z.string().max(4_000_000).regex(/^data:image\/(jpeg|png|webp);base64,/);
export const VisionJobIn = z.union([
  z.object({op: z.literal('segment'), image: DataUrl, box: z.tuple([z.number(), z.number(), z.number().positive(), z.number().positive()])}),
  z.object({op: z.literal('embed'), images: z.array(DataUrl).min(1).max(16), model: z.enum(['dinov2', 'siglip']).default('dinov2')}),
]);
export const VisionSubmitRequest = z.object({op: z.literal('vision-submit'), job: VisionJobIn});
export const VisionStatusRequest = z.object({op: z.literal('vision-status'), id: z.string().regex(/^[A-Za-z0-9-]{1,80}$/)});
