// One stool agent turn: the system prompt, tools, first message and the Claude request, shared by the command line
// (agent.ts) and the Stools page (POST /api/stools, op "turn"). On the page the browser drives the loop and runs
// every tool itself (the design file runs in a Web Worker on the user's machine, nowhere near the API key); the
// server only adds the fixed system prompt, tools and first message and streams back one assistant turn.
import Anthropic from '@anthropic-ai/sdk';
import {z} from 'zod';
import {Brief} from '../../src/flatpack/brief.js';
import {Criterion} from '../../src/flatpack/criteria.js';
import {systemPrompt} from '../../src/flatpack/instructions.js';
import {MODEL_IDS} from '../../src/flatpack/run.js';
import {firstMessage, template, TOOL_SPECS, type Direction} from '../../src/flatpack/tools.js';
import {TransportError} from '../../src/flatpack/loop.js';
import {MAX_REQUEST_BYTES} from '../../src/flatpack/moodboard.js';
import type {StoolsEnv} from './api.js';
import {json} from './http.js';
import {claudeErrorText} from './vision.js';

/** Server limits on one candidate's conversation. */
export const TURN_LIMITS = {maxTurns: 60, turnSeconds: 285, maxBody: MAX_REQUEST_BYTES};

const schema = (s: z.ZodType) => z.toJSONSchema(s, {target: 'draft-7'}) as Anthropic.Beta.BetaTool.InputSchema;
export const TOOLS: Anthropic.Beta.BetaTool[] = TOOL_SPECS.map(t => ({name: t.name, description: t.description, eager_input_streaming: true, input_schema: schema(t.schema)}));

export interface TurnInput {brief: Brief; criteria: Criterion[] | null; direction: Direction | null; model: (typeof MODEL_IDS)[number]; effort: 'low' | 'medium' | 'high'; messages: Anthropic.Beta.BetaMessageParam[]}

/** The whole conversation the model sees: the first message (built here from the brief) and the rest as sent. */
export function conversation(t: TurnInput): Anthropic.Beta.BetaMessageParam[] {
  const first = firstMessage({brief: t.brief, source: template(t.brief), direction: t.direction, criteria: t.criteria});
  return [{role: 'user', content: first}, ...t.messages];
}

/** Stream one assistant turn. The history must be passed back unchanged each time (preserved thinking, caching). */
export function streamStoolTurn(client: Anthropic, t: TurnInput, signal?: AbortSignal) {
  return client.beta.messages.stream({
    model: t.model,
    max_tokens: 64000,
    // If the model declines, the API re-runs the turn on a fallback model it picks for the refusal category.
    betas: ['server-side-fallback-2026-07-01', 'thinking-display-updates-2026-08-18'],
    fallbacks: 'default',
    // Progress notes between tool calls come back as short thinking blocks; reasoning itself stays hidden.
    thinking: {type: 'adaptive', display: 'updates'},
    output_config: {effort: t.effort},
    cache_control: {type: 'ephemeral'},
    system: systemPrompt(),
    tools: TOOLS,
    messages: conversation(t),
  }, signal ? {signal} : undefined);
}

/** Rate limits and overload as TransportErrors the scheduler retries; anything else as plain errors. */
export function transportError(e: unknown): Error {
  if (e instanceof Anthropic.RateLimitError) return new TransportError(claudeErrorText(e), 429, retryAfter(e.headers));
  if (e instanceof Anthropic.APIError && e.status === 529) return new TransportError(claudeErrorText(e), 529, retryAfter(e.headers));
  return e instanceof Error && !(e instanceof Anthropic.APIError) ? e : new Error(claudeErrorText(e));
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
  model: z.enum(MODEL_IDS).default('claude-opus-5-5'),
  effort: z.enum(['low', 'medium', 'high']).default('medium'),
  messages: z.array(z.object({role: z.enum(['assistant', 'user']), content: z.array(z.looseObject({type: z.string()}))})),
});

/** POST /api/stools {op: 'turn'}: one streamed assistant turn, as NDJSON events (note, message, error). */
export async function handleTurn(body: unknown, env: StoolsEnv, request: Request): Promise<Response> {
  const parsed = TurnRequest.safeParse(body);
  if (!parsed.success) return json(400, {error: `Bad request: ${parsed.error.issues.slice(0, 3).map(i => `${i.path.join('.') || 'body'} ${i.message}`).join('; ')}`});
  const t = parsed.data, rest = t.messages;
  if (!rest.every((m, i) => m.role === (i % 2 ? 'user' : 'assistant')) || rest.length % 2) return json(400, {error: 'The conversation is out of order.'});
  if (rest.length / 2 >= TURN_LIMITS.maxTurns) return json(400, {error: `Runs stop after ${TURN_LIMITS.maxTurns} turns.`});
  const client = new Anthropic({apiKey: env.apiKey, maxRetries: 2, timeout: 280_000});
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: object) => controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
      const t0 = Date.now(), n = rest.length / 2 + 1;
      const limit = new AbortController(), timer = setTimeout(() => limit.abort(), TURN_LIMITS.turnSeconds * 1000);
      request.signal.addEventListener('abort', () => limit.abort());
      try {
        const turn = streamStoolTurn(client, {...t, messages: rest as Anthropic.Beta.BetaMessageParam[]}, limit.signal);
        turn.on('contentBlock', block => {
          if (block.type === 'thinking' && block.thinking.trim()) send({type: 'note', text: block.thinking.trim()});
          if (block.type === 'text' && block.text.trim()) send({type: 'note', text: block.text.trim()});
        });
        const m = await turn.finalMessage();
        env.log?.(`turn ${n}: ${m.stop_reason}, ${m.usage.output_tokens} out, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
        send({type: 'message', content: m.content, stop_reason: m.stop_reason, stop_details: m.stop_details ?? null, usage: m.usage, model: m.model});
      } catch (error) {
        if (request.signal.aborted) return;
        if (limit.signal.aborted) { send({type: 'error', message: `The model's turn ran past ${TURN_LIMITS.turnSeconds} s, the server's limit.`}); return; }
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
