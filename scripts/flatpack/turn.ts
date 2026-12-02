// One stool agent turn: the system prompt, tools, first message and the Claude request, shared by the command line
// (agent.ts) and the Stools page (POST /api/stools, op "turn"). On the page the browser drives the loop and runs
// every tool itself (the design file runs in a Web Worker on the user's machine, nowhere near the API key); the
// server only adds the fixed system prompt, tools and first message and streams back one assistant turn.
import Anthropic from '@anthropic-ai/sdk';
import {z} from 'zod';
import {Brief} from '../../src/flatpack/brief.js';
import {canonicalJSON, Criterion} from '../../src/flatpack/criteria.js';
import {systemPrompt} from '../../src/flatpack/instructions.js';
import {firstMessage, template, TOOL_SPECS, type Direction} from '../../src/flatpack/tools.js';
import {fallbacksFor, TransportError, TURN_MAX_TOKENS} from '../../src/flatpack/loop.js';
import {CONNECTION_LOST} from '../../src/flatpack/scheduler.js';
import {MAX_REQUEST_BYTES} from '../../src/flatpack/moodboard.js';
import type {StoolsEnv} from './api.js';
import {json} from './http.js';
import {claudeErrorText} from './vision.js';

/** Server limits on one candidate's conversation. */
export const TURN_LIMITS = {maxTurns: 60, turnSeconds: 285, maxBody: MAX_REQUEST_BYTES};

const schema = (s: z.ZodType) => z.toJSONSchema(s, {target: 'draft-7'}) as Anthropic.Beta.BetaTool.InputSchema;
export const TOOLS: Anthropic.Beta.BetaTool[] = TOOL_SPECS.map(t => ({name: t.name, description: t.description, eager_input_streaming: true, input_schema: schema(t.schema)}));

export interface TurnInput {brief: Brief; criteria: Criterion[] | null; direction: Direction | null; model: string; effort: 'low' | 'medium' | 'high'; messages: (Anthropic.Beta.BetaMessageParam & {sig?: string})[]}

/** The whole conversation the model sees: the first message (built here from the brief) and the rest as sent. */
export function conversation(t: TurnInput): Anthropic.Beta.BetaMessageParam[] {
  const first = firstMessage({brief: t.brief, source: template(t.brief), direction: t.direction, criteria: t.criteria});
  // Only role and content go to the model (a signature is between this server and the page).
  return [{role: 'user', content: first}, ...t.messages.map(({sig: _, ...m}) => m as Anthropic.Beta.BetaMessageParam)];
}

/* ---------- Signed turns: the page sends the conversation back each turn, and may only send what it was given ---------- */

const enc = new TextEncoder();
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
async function turnKey(secret: string) {
  return crypto.subtle.importKey('raw', enc.encode(`stools-turn-v1:${secret}`), {name: 'HMAC', hash: 'SHA-256'}, false, ['sign']);
}
const sha = async (v: unknown) => hex(await crypto.subtle.digest('SHA-256', enc.encode(canonicalJSON(v))));
/** What a conversation is about: the brief, checklist, direction, model and effort it was started with. */
export const turnContext = (t: Pick<TurnInput, 'brief' | 'criteria' | 'direction' | 'model' | 'effort'>) => sha({brief: t.brief, criteria: t.criteria, direction: t.direction, model: t.model, effort: t.effort});
/** The hash of everything before a turn (roles and content only). */
export const historyHash = (before: {role: string; content: unknown}[]) => sha(before.map(m => ({role: m.role, content: m.content})));
/**
 * The signature of an assistant turn: bound to its place (index), its content, the conversation's context and all
 * that came before it, so a signed turn cannot be moved into another conversation or another point of this one.
 */
export async function signTurn(secret: string, index: number, content: unknown, context = '', history = ''): Promise<string> {
  return hex(await crypto.subtle.sign('HMAC', await turnKey(secret), enc.encode(canonicalJSON({index, content, context, history}))));
}
/** The most text one tool result may carry (a design file read back with line numbers fits), and its pictures. */
export const RESULT_MAX = 150_000, RESULT_IMAGES = 4;

type Sent = {role: 'assistant' | 'user'; content: ({type: string} & Record<string, unknown>)[]; sig?: string};
const MEDIA = new Set(['image/jpeg', 'image/png']);

/**
 * What the page may send back: every assistant turn exactly as this server signed it, and user turns made only of
 * tool results that answer the turn before (text, or base64 JPEG/PNG pictures) and at most one short note. Anything
 * else (forged turns, documents, links, pictures by URL) is refused, so the endpoint drives the stool agent only.
 */
export async function checkConversation(secret: string, messages: Sent[], context = ''): Promise<string | null> {
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if (m.role === 'assistant') {
      if (!m.sig || m.sig !== (await signTurn(secret, i / 2, m.content, context, await historyHash(messages.slice(0, i))))) return `assistant turn ${i / 2 + 1} was not written by this server for this conversation`;
      continue;
    }
    const prev = messages[i - 1], asked = new Set(prev.content.filter(b => b.type === 'tool_use').map(b => String(b.id)));
    let notes = 0;
    for (const b of m.content) {
      if (b.type === 'text') {
        if (++notes > 1 || typeof b.text !== 'string' || b.text.length > 8000) return `user turn ${(i + 1) / 2}: at most one short note`;
        continue;
      }
      if (b.type !== 'tool_result') return `user turn ${(i + 1) / 2}: only tool results and a note are allowed`;
      if (!asked.has(String(b.tool_use_id))) return `user turn ${(i + 1) / 2}: a tool result answers no tool call`;
      asked.delete(String(b.tool_use_id));
      const c = b.content;
      if (typeof c === 'string') { if (c.length > RESULT_MAX) return 'a tool result is too long'; continue; }
      if (!Array.isArray(c)) return 'a tool result must be text or a list';
      let chars = 0, images = 0;
      for (const x of c as Record<string, unknown>[]) {
        if (x.type === 'text' && typeof x.text === 'string') { chars += x.text.length; continue; }
        const src = x.source as Record<string, unknown> | undefined;
        if (x.type === 'image' && src?.type === 'base64' && MEDIA.has(String(src.media_type)) && typeof src.data === 'string' && src.data.length < 3_000_000) { images++; continue; }
        return 'a tool result may hold only text and base64 JPEG or PNG pictures';
      }
      // However a result is split into blocks, its text and pictures are capped as a whole.
      if (chars > RESULT_MAX || images > RESULT_IMAGES) return 'a tool result is too long';
    }
  }
  return null;
}

/** Stream one assistant turn. The history must be passed back unchanged each time (preserved thinking, caching). */
export function streamStoolTurn(client: Anthropic, t: TurnInput, signal?: AbortSignal) {
  return client.beta.messages.stream({
    model: t.model,
    max_tokens: TURN_MAX_TOKENS,
    // If the model declines, the API re-runs the turn on its named fallback (priced, so the cost bound covers it).
    betas: ['server-side-fallback-2026-07-01', 'thinking-display-updates-2026-08-18'],
    fallbacks: fallbacksFor(t.model),
    // Progress notes between tool calls come back as short thinking blocks; reasoning itself stays hidden.
    thinking: {type: 'adaptive', display: 'updates'},
    output_config: {effort: t.effort},
    cache_control: {type: 'ephemeral'},
    system: systemPrompt(),
    tools: TOOLS,
    messages: conversation(t),
  }, signal ? {signal} : undefined);
}

/**
 * API errors as TransportErrors carrying their status, so the scheduler's shared gate decides what to retry (rate
 * limits, overload, server errors) and every retry pauses all candidates. The SDK itself never retries a turn.
 */
export function transportError(e: unknown): Error {
  // A request that never got an answer (a dropped connection) is retried; one that timed out is not (it may have run).
  if (e instanceof Anthropic.APIConnectionTimeoutError) return new TransportError(claudeErrorText(e), 0);
  if (e instanceof Anthropic.APIConnectionError) return new TransportError(claudeErrorText(e), CONNECTION_LOST);
  if (e instanceof Anthropic.APIError) {
    if (typeof e.status === 'number') return new TransportError(claudeErrorText(e), e.status, retryAfter(e.headers));
    // An error event inside the stream carries no HTTP status; its type says what it was.
    const body = e.error as {type?: string; error?: {type?: string}} | undefined, type = body?.error?.type ?? body?.type ?? '';
    const status = type === 'overloaded_error' ? 529 : type === 'rate_limit_error' ? 429 : type === 'api_error' ? 500 : 0;
    return new TransportError(claudeErrorText(e), status);
  }
  return e instanceof Error ? e : new Error(claudeErrorText(e));
}
function retryAfter(h: Headers | undefined): number | undefined {
  const v = h?.get?.('retry-after');
  return v && Number.isFinite(Number(v)) ? Number(v) * 1000 : undefined;
}

export const TurnRequest = z.object({
  op: z.literal('turn'),
  brief: Brief,
  criteria: z.array(Criterion).max(30).nullable().default(null),
  direction: z.object({concept: z.string().max(600), motifIds: z.array(z.string()).max(24)}).nullable().default(null),
  // What the page offers; the command line may use other models through the SDK directly.
  model: z.enum(['claude-opus-5-5', 'claude-sonnet-5-5']).default('claude-opus-5-5'),
  effort: z.enum(['low', 'medium', 'high']).default('high'),
  messages: z.array(z.object({role: z.enum(['assistant', 'user']), content: z.array(z.looseObject({type: z.string()})).max(64), sig: z.string().max(128).optional()})),
});

/** POST /api/stools {op: 'turn'}: one streamed assistant turn, as NDJSON events (note, message, error). */
export async function handleTurn(body: unknown, env: StoolsEnv, request: Request): Promise<Response> {
  const parsed = TurnRequest.safeParse(body);
  if (!parsed.success) return json(400, {error: `Bad request: ${parsed.error.issues.slice(0, 3).map(i => `${i.path.join('.') || 'body'} ${i.message}`).join('; ')}`});
  const t = parsed.data, rest = t.messages;
  if (!rest.every((m, i) => m.role === (i % 2 ? 'user' : 'assistant')) || rest.length % 2) return json(400, {error: 'The conversation is out of order.'});
  if (rest.length / 2 >= TURN_LIMITS.maxTurns) return json(400, {error: `Runs stop after ${TURN_LIMITS.maxTurns} turns.`});
  if (!env.apiKey) return json(500, {error: 'No API key: turns cannot be run or signed.'});
  const secret = env.apiKey;
  const context = await turnContext(t), wrong = await checkConversation(secret, rest as Sent[], context);
  if (wrong) return json(400, {error: `The conversation was changed: ${wrong}.`});
  const client = new Anthropic({apiKey: env.apiKey, maxRetries: 0, timeout: 280_000}); // until the stream starts
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: object) => controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
      const t0 = Date.now(), n = rest.length / 2 + 1;
      const seconds = env.turnSeconds ?? TURN_LIMITS.turnSeconds;
      const limit = new AbortController(), timer = setTimeout(() => limit.abort(), seconds * 1000);
      request.signal.addEventListener('abort', () => limit.abort());
      try {
        const turn = streamStoolTurn(client, {...t, messages: rest as Anthropic.Beta.BetaMessageParam[]}, limit.signal);
        turn.on('contentBlock', block => {
          if (block.type === 'thinking' && block.thinking.trim()) send({type: 'note', text: block.thinking.trim()});
          if (block.type === 'text' && block.text.trim()) send({type: 'note', text: block.text.trim()});
        });
        const m = await turn.finalMessage();
        env.log?.(`turn ${n}: ${m.stop_reason}, ${m.usage.output_tokens} out, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
        send({type: 'message', content: m.content, stop_reason: m.stop_reason, stop_details: m.stop_details ?? null, usage: m.usage, model: m.model, sig: await signTurn(secret, rest.length / 2, m.content, context, await historyHash(rest))});
      } catch (error) {
        if (request.signal.aborted) return;
        if (limit.signal.aborted) { send({type: 'error', message: `The model's turn ran past ${seconds} s, the server's limit.`}); return; }
        const e = transportError(error);
        env.log?.(`turn ${n} failed: ${e.message}`);
        send({type: 'error', message: e.message, ...(e instanceof TransportError ? {status: e.status, retryAfterMs: e.retryAfterMs} : {})});
      } finally {
        clearTimeout(timer);
        controller.close();
      }
    },
  });
  return new Response(stream, {status: 200, headers: {'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no'}});
}
