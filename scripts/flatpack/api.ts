// POST /api/stools: the Stools page's Claude calls. Shared by the Vite dev server (dev-plugin.ts) and the Vercel
// Function (api-entry.ts). The page sends data only (brief words, region boxes, pictures); the server chooses the
// system prompt and output schema for each op, so the endpoint is not a general Claude proxy. The API key stays in
// Node. Ops: motif, synthesis, criteria, defects (a reclaimed sheet's map), match (a stool picture traced for a replica); turn (one agent
// turn, streamed); critic, pairwise, directions; and
// vision-health / vision-submit / vision-status, which forward jobs to the optional RunPod vision endpoint (its key
// stays here too).
import {z} from 'zod';
import {MAX_REQUEST_BYTES, Moodboard, MoodRegion} from '../../src/flatpack/moodboard.js';
import {Motif} from '../../src/flatpack/motif-schema.js';
import {FAMILY_IDS} from '../../src/flatpack/families.js';
import {passwordOk} from '../password.js';
import {askCritic, askDirections, askPairwise, CriticRequest, DirectionsRequest, PairwiseRequest} from './critic-calls.js';
import {DefectsRequest, readDefects} from './defects.js';
import {json} from './http.js';
import {MatchRequest, readMatch} from './match.js';
import {askV2Design, V2DesignRequest} from './v2design.js';
import {askV2Fortify, V2FortifyRequest} from './v2fortify.js';
import {askAsymDesign, askAsymFortify, askSurveyFortify, AsymDesignRequest, AsymFortifyRequest, SurveyFortifyRequest} from './surveyAsym.js';
import {jobStatus, submitJob, visionConfigured, VisionStatusRequest, VisionSubmitRequest, type RunpodConfig} from './runpod.js';
import {handleTurn} from './turn.js';
import {claudeAsk, claudeErrorText, costOf, readRegion, synthesize, turnedAway, writeCriteria, type Ask, type Usage} from './vision.js';

export {json};

export interface StoolsEnv {
  apiKey?: string; password?: string; deployed: boolean; log?: (line: string) => void;
  /** SITE_OPEN on the deployment: the site has no password for now, so skip the check. */
  open?: boolean;
  /** Tests pass a stand-in that replays recorded answers. */
  ask?: Ask;
  /** Extra ops, for tests and later additions. */
  ops?: Record<string, (body: unknown, env: StoolsEnv, request: Request) => Promise<Response>>;
  /** The optional RunPod vision endpoint. */
  runpod?: RunpodConfig;
  /** How long one agent turn may stream: under the function's own limit when deployed; longer on this machine. */
  turnSeconds?: number;
}


const DataUrl = z.string().max(MAX_REQUEST_BYTES).regex(/^data:image\/(jpeg|png|webp|gif);base64,/, 'pictures must be data URLs');
export const BriefWordsIn = z.object({title: z.string().max(200), vibe: z.string().max(600), load: z.object({label: z.string().max(120)}), family: z.enum(FAMILY_IDS).nullable().optional(), familyRefs: z.array(z.string().max(40)).max(3).nullable().optional()});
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
  if (!env.open && !passwordOk(request, env.password, env.deployed)) return json(401, {error: 'Password required.'}, {'WWW-Authenticate': 'Basic realm="Slot Studio", charset="UTF-8"'});
  const origin = request.headers.get('origin'), host = request.headers.get('host') ?? new URL(request.url).host;
  let originHost: string | null = null;
  try { originHost = origin ? new URL(origin).host : null; } catch { originHost = null; }
  if (!originHost || originHost !== host || !request.headers.get('content-type')?.startsWith('application/json')) return json(403, {error: 'Forbidden.'});
  // The dev server has no password: answer only to a localhost name, so a page elsewhere cannot rebind DNS to it.
  if (!env.deployed && !isLocalHost(host)) return json(403, {error: 'Forbidden.'});
  const text = await request.text();
  if (text.length > MAX_REQUEST_BYTES) return json(413, {error: `That request is ${(text.length / 1e6).toFixed(1)} MB; the limit is ${(MAX_REQUEST_BYTES / 1e6).toFixed(1)} MB.`});
  let body: unknown;
  try { body = JSON.parse(text); } catch { return json(400, {error: 'Could not read the request.'}); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return json(400, {error: 'Could not read the request.'});
  return {body: body as {op?: unknown}, bytes: text.length};
}

/** localhost, 127.0.0.1, [::1] or a *.localhost name, with any port. */
export function isLocalHost(host: string): boolean {
  const name = host.replace(/:\d+$/, '').replace(/^\[|\]$/g, '').toLowerCase();
  return name === 'localhost' || name === '127.0.0.1' || name === '::1' || name.endsWith('.localhost');
}

const bad = (e: z.ZodError) => json(400, {error: `Bad request: ${e.issues.slice(0, 3).map(i => `${i.path.join('.') || 'body'} ${i.message}`).join('; ')}`});
const priced = (model: string, usage: Usage) => ({model, usage, cost: costOf(usage, model)});

export async function handleStools(request: Request, env: StoolsEnv): Promise<Response> {
  const checked = await checkStools(request, env);
  if (checked instanceof Response) return checked;
  const {body} = checked, op = body.op;
  const extra = op === 'turn' ? handleTurn : typeof op === 'string' ? env.ops?.[op] : undefined;
  if (op === 'vision-health' || op === 'vision-submit' || op === 'vision-status') return handleVision(body, env);
  const BUILT_IN = ['motif', 'synthesis', 'criteria', 'defects', 'match', 'v2design', 'v2fortify', 'asymDesign', 'asymFortify', 'surveyFortify', 'critic', 'pairwise', 'directions'];
  if (!BUILT_IN.includes(String(op)) && !extra) return json(400, {error: `Unknown op ${JSON.stringify(op)}.`});
  if (!env.apiKey && !env.ask) return json(500, {error: env.deployed ? 'ANTHROPIC_API_KEY is not set for this deployment.' : 'No API key found. Put LOCAL_KEY=... (or ANTHROPIC_API_KEY=...) in .env.local and restart the dev server.'});
  if (extra) return extra(body, env, request);
  // The critic's calls are reserved once each inside a run, so they get no SDK retries (moodboard reads keep theirs).
  const inRun = op === 'critic' || op === 'pairwise' || op === 'directions';
  const ask = env.ask ?? claudeAsk(env.apiKey!, {signal: request.signal, retries: inRun ? 0 : 2, retryRefused: inRun ? 3 : 0, timeout: env.deployed ? 280_000 : 600_000});
  const t0 = Date.now();
  try {
    if (op === 'motif') {
      const r = MotifRequest.safeParse(body);
      if (!r.success) return bad(r.error);
      const out = await readRegion(ask, r.data.brief, {region: r.data.region, imageName: r.data.imageName, full: r.data.full, crop: r.data.crop}, r.data.tracedOutline);
      env.log?.(`motif ${r.data.region.id} → ${out.motif.helper} in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
      return json(200, {motif: out.motif, notes: out.notes, ...priced(out.model, out.usage)});
    }
    if (op === 'defects') {
      const r = DefectsRequest.safeParse(body);
      if (!r.success) return bad(r.error);
      const out = await readDefects(ask, r.data);
      env.log?.(`defects: ${out.candidates.filter(c => c.defect).length} of ${r.data.candidates.length} spots, ${out.missed.length} more, in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
      return json(200, {candidates: out.candidates, missed: out.missed, summary: out.summary, ...priced(out.model, out.usage)});
    }
    if (op === 'v2fortify') {
      const r = V2FortifyRequest.safeParse(body);
      if (!r.success) return bad(r.error);
      const out = await askV2Fortify(ask, r.data);
      env.log?.(`v2fortify: ${out.answer.adds.length} addition(s) in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
      return json(200, {...out.answer, ...priced(out.model, out.usage)});
    }
    if (op === 'surveyFortify') {
      const r = SurveyFortifyRequest.safeParse(body);
      if (!r.success) return bad(r.error);
      const out = await askSurveyFortify(ask, r.data);
      env.log?.(`surveyFortify: ${out.answer.moves.length} move(s), ${out.answer.adds.length} addition(s) in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
      return json(200, {...out.answer, ...priced(out.model, out.usage)});
    }
    if (op === 'asymDesign') {
      const r = AsymDesignRequest.safeParse(body);
      if (!r.success) return bad(r.error);
      const out = await askAsymDesign(ask, r.data);
      env.log?.(`asymDesign: ${r.data.legs.length} legs in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
      return json(200, {...out.answer, ...priced(out.model, out.usage)});
    }
    if (op === 'asymFortify') {
      const r = AsymFortifyRequest.safeParse(body);
      if (!r.success) return bad(r.error);
      const out = await askAsymFortify(ask, r.data);
      env.log?.(`asymFortify: ${out.answer.adds.length} addition(s) in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
      return json(200, {...out.answer, ...priced(out.model, out.usage)});
    }
    if (op === 'v2design') {
      const r = V2DesignRequest.safeParse(body);
      if (!r.success) return bad(r.error);
      const out = await askV2Design(ask, r.data);
      env.log?.(`v2design: ${out.layout.arrangement} in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
      return json(200, {layout: out.layout, reply: out.reply, ...priced(out.model, out.usage)});
    }
    if (op === 'match') {
      const r = MatchRequest.safeParse(body);
      if (!r.success) return bad(r.error);
      const out = await readMatch(ask, r.data);
      env.log?.(`match: ${out.read.legs.length} leg(s) traced in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
      return json(200, {read: out.read, ...priced(out.model, out.usage)});
    }
    if (op === 'critic') {
      const r = CriticRequest.safeParse(body);
      if (!r.success) return bad(r.error);
      const ids = new Set(r.data.criteria.map(c => c.id));
      if (r.data.crops.some(c => !ids.has(c.criterion))) return json(400, {error: 'A region picture was sent for a criterion not on the list.'});
      const out = await askCritic(ask, r.data.criteria, r.data.views, r.data.crops, r.data.previous);
      return json(200, out);
    }
    if (op === 'pairwise') {
      const r = PairwiseRequest.safeParse(body);
      if (!r.success) return bad(r.error);
      return json(200, await askPairwise(ask, r.data.criteria, r.data.a, r.data.b));
    }
    if (op === 'directions') {
      const r = DirectionsRequest.safeParse(body);
      if (!r.success) return bad(r.error);
      return json(200, await askDirections(ask, r.data.brief, r.data.motifs, r.data.synthesis, r.data.criteria, r.data.n));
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
    return json(502, {error: claudeErrorText(error), refused: turnedAway(error)});
  }
}

/** The vision service ops: a health check, and submit / status for RunPod jobs. 503 when it is not set up. */
async function handleVision(body: {op?: unknown}, env: StoolsEnv): Promise<Response> {
  const c = env.runpod ?? {};
  if (body.op === 'vision-health') return json(200, {available: visionConfigured(c)});
  if (!visionConfigured(c)) return json(503, {error: 'The vision service is not set up (RUNPOD_API_KEY and STOOLS_VISION_ENDPOINT).', unavailable: true});
  try {
    if (body.op === 'vision-submit') {
      const r = VisionSubmitRequest.safeParse(body);
      if (!r.success) return bad(r.error);
      return json(200, {id: await submitJob(c, r.data.job)});
    }
    const r = VisionStatusRequest.safeParse(body);
    if (!r.success) return bad(r.error);
    return json(200, await jobStatus(c, r.data.id));
  } catch (error) {
    return json(502, {error: error instanceof Error ? error.message : String(error)});
  }
}
