// POST /api/stools: the Stools page's Claude calls. Shared by the Vite dev server (dev-plugin.ts) and the Vercel
// Function (api-entry.ts). The page sends data only (brief words, region boxes, pictures); the server chooses the
// system prompt and output schema for each op, so the endpoint is not a general Claude proxy. The API key stays in
// Node. Ops: motif, synthesis, criteria (M7); turn (agent, M8); directions, critic, pairwise (M9).
import {z} from 'zod';
import {MAX_REQUEST_BYTES, Moodboard, MoodRegion} from '../../src/flatpack/moodboard.js';
import {Motif} from '../../src/flatpack/motif-schema.js';
import {passwordOk} from '../password.js';
import {claudeAsk, claudeErrorText, costOf, readRegion, synthesize, writeCriteria, type Ask, type Usage} from './vision.js';

export interface StoolsEnv {
  apiKey?: string; password?: string; deployed: boolean; log?: (line: string) => void;
  /** Tests pass a stand-in that replays recorded answers. */
  ask?: Ask;
  /** Extra ops (the agent turn, the critic), added by later milestones. */
  ops?: Record<string, (body: unknown, env: StoolsEnv, request: Request) => Promise<Response>>;
}

export const json = (status: number, body: object, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), {status, headers: {'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers}});

const DataUrl = z.string().max(MAX_REQUEST_BYTES).regex(/^data:image\/(jpeg|png|webp|gif);base64,/, 'pictures must be data URLs');
export const BriefWordsIn = z.object({title: z.string().max(200), vibe: z.string().max(600), load: z.object({label: z.string().max(120)})});
const Regions = z.array(MoodRegion).max(24);

export const MotifRequest = z.object({
  op: z.literal('motif'), brief: BriefWordsIn, region: MoodRegion, imageName: z.string().max(200), full: DataUrl, crop: DataUrl,
  /** The region's traced outline, when the vision service has traced it (M10). */
  tracedOutline: z.array(z.array(z.tuple([z.number(), z.number()])).max(2000)).max(16).nullable().default(null),
});
export const SynthesisRequest = z.object({op: z.literal('synthesis'), brief: BriefWordsIn, moodboard: Moodboard.extend({regions: Regions}), motifs: z.array(Motif).max(24)});
export const CriteriaRequest = z.object({op: z.literal('criteria'), brief: BriefWordsIn, moodboard: Moodboard.extend({regions: Regions}), motifs: z.array(Motif).max(24), thumbs: z.record(z.string(), DataUrl)});

/**
 * The checks every call makes before spending the key: POST, the site password, a same-origin JSON request, and a
 * body under the function limit. Returns the parsed body, or the response to send instead.
 */
export async function checkStools(request: Request, env: StoolsEnv): Promise<{body: {op?: unknown} & Record<string, unknown>; bytes: number} | Response> {
  if (request.method !== 'POST') return json(405, {error: 'Use POST.'});
  if (!passwordOk(request, env.password, env.deployed)) return json(401, {error: 'Password required.'}, {'WWW-Authenticate': 'Basic realm="Slot Studio", charset="UTF-8"'});
  const origin = request.headers.get('origin'), host = request.headers.get('host') ?? new URL(request.url).host;
  if (!origin || new URL(origin).host !== host || !request.headers.get('content-type')?.startsWith('application/json')) return json(403, {error: 'Forbidden.'});
  const text = await request.text();
  if (text.length > MAX_REQUEST_BYTES) return json(413, {error: `That request is ${(text.length / 1e6).toFixed(1)} MB; the limit is ${(MAX_REQUEST_BYTES / 1e6).toFixed(1)} MB.`});
  let body: unknown;
  try { body = JSON.parse(text); } catch { return json(400, {error: 'Could not read the request.'}); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return json(400, {error: 'Could not read the request.'});
  return {body: body as {op?: unknown}, bytes: text.length};
}

const bad = (e: z.ZodError) => json(400, {error: `Bad request: ${e.issues.slice(0, 3).map(i => `${i.path.join('.') || 'body'} ${i.message}`).join('; ')}`});
const priced = (model: string, usage: Usage) => ({model, usage, cost: costOf(usage)});

export async function handleStools(request: Request, env: StoolsEnv): Promise<Response> {
  const checked = await checkStools(request, env);
  if (checked instanceof Response) return checked;
  const {body} = checked, op = body.op;
  const extra = typeof op === 'string' ? env.ops?.[op] : undefined;
  if (op !== 'motif' && op !== 'synthesis' && op !== 'criteria' && !extra) return json(400, {error: `Unknown op ${JSON.stringify(op)}.`});
  if (!env.apiKey && !env.ask) return json(500, {error: env.deployed ? 'ANTHROPIC_API_KEY is not set for this deployment.' : 'No API key found. Put ANTHROPIC_API_KEY=... in .env.local and restart the dev server.'});
  if (extra) return extra(body, env, request);
  const ask = env.ask ?? claudeAsk(env.apiKey!, {signal: request.signal});
  const t0 = Date.now();
  try {
    if (op === 'motif') {
      const r = MotifRequest.safeParse(body);
      if (!r.success) return bad(r.error);
      const out = await readRegion(ask, r.data.brief, {region: r.data.region, imageName: r.data.imageName, full: r.data.full, crop: r.data.crop}, r.data.tracedOutline);
      env.log?.(`motif ${r.data.region.id} → ${out.motif.helper} in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
      return json(200, {motif: out.motif, notes: out.notes, ...priced(out.model, out.usage)});
    }
    if (op === 'synthesis') {
      const r = SynthesisRequest.safeParse(body);
      if (!r.success) return bad(r.error);
      const out = await synthesize(ask, r.data.brief, r.data.moodboard, r.data.motifs);
      return json(200, {synthesis: out.synthesis, ...priced(out.model, out.usage)});
    }
    const r = CriteriaRequest.safeParse(body);
    if (!r.success) return bad(r.error);
    if (Object.keys(r.data.thumbs).some(k => !r.data.moodboard.regions.some(g => g.id === k))) return json(400, {error: 'A picture was sent for a region that is not on the moodboard.'});
    const out = await writeCriteria(ask, r.data.brief, r.data.moodboard, r.data.motifs, r.data.thumbs);
    env.log?.(`criteria: ${out.frozen.criteria.length} kept, ${out.rejected.length} dropped`);
    return json(200, {frozen: out.frozen, rejected: out.rejected, notes: out.notes, ...priced(out.model, out.usage)});
  } catch (error) {
    env.log?.(`${String(op)} failed: ${error instanceof Error ? error.message : error}`);
    return json(502, {error: claudeErrorText(error)});
  }
}
