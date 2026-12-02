/**
 * One candidate's agent loop, independent of where it runs. A transport carries each turn to Claude (the page posts
 * to /api/stools; the command line calls the SDK); a host runs the tools (a Web Worker on the page, child processes
 * on the command line). The conversation only ever grows: each assistant turn is kept exactly as it came back and
 * followed by the tool results, so thinking replays and the prompt cache holds.
 */
import type {CandidateConfig} from './run.js';
import type {CriticReport} from './critic.js';
import {runTool, type StoolHost} from './tools.js';

export type Block = {type: string} & Record<string, unknown>;
/** sig: the server's signature on an assistant turn it returned; sent back unchanged so it can tell its own turns. */
export interface Message {role: 'assistant' | 'user'; content: Block[]; sig?: string}
export interface Usage {input_tokens?: number; output_tokens?: number; cache_creation_input_tokens?: number | null; cache_read_input_tokens?: number | null}
export interface TurnResult {content: Block[]; stop_reason: string; stop_details?: {explanation?: string | null} | null; usage: Usage; model?: string; sig?: string}

/** An error from the transport. 429 and 529 are retried by the scheduler; others end the candidate. */
export class TransportError extends Error {
  constructor(message: string, readonly status: number, readonly retryAfterMs?: number) { super(message); }
}

/** An error the API sent back with an HTTP status (or the server marked refused): the request was turned away, not run,
 * so nothing was billed. Timeouts and dropped connections are not: they may have run. */
export function refusedError(e: unknown): boolean {
  if (!e || typeof e !== 'object') return false;
  const o = e as {refused?: unknown; status?: unknown};
  return o.refused === true || (typeof o.status === 'number' && o.status >= 400 && o.status < 599);
}

export interface Transport {
  turn(req: {config: CandidateConfig; messages: Message[]; signal: AbortSignal; onNote?: (text: string) => void}): Promise<TurnResult>;
}

/** $ per million tokens: input, output, cache write (5 min), cache read. */
export const PRICES: Record<string, {input: number; output: number; cacheWrite: number; cacheRead: number}> = {
  'claude-opus-5-5': {input: 4, output: 20, cacheWrite: 5, cacheRead: 0.2},
  'claude-sonnet-5-5': {input: 2, output: 10, cacheWrite: 2.5, cacheRead: 0.1},
  'claude-fable-5-2': {input: 8, output: 40, cacheWrite: 10, cacheRead: 0.2},
  // Models a server-side fallback may answer with.
  'claude-opus-5': {input: 5, output: 25, cacheWrite: 6.25, cacheRead: 0.5},
  'claude-opus-4-8': {input: 5, output: 25, cacheWrite: 6.25, cacheRead: 0.5},
  'claude-sonnet-5': {input: 2, output: 10, cacheWrite: 2.5, cacheRead: 0.2},
};
const DEAREST = Object.values(PRICES).reduce((a, b) => ({input: Math.max(a.input, b.input), output: Math.max(a.output, b.output), cacheWrite: Math.max(a.cacheWrite, b.cacheWrite), cacheRead: Math.max(a.cacheRead, b.cacheRead)}));
/**
 * A model's prices: by exact id, else by the longest id it starts with (a dated id such as claude-opus-4-8-2026…),
 * else the dearest in the table, so a cost is never understated.
 */
export function priceOf(model: string) {
  if (PRICES[model]) return PRICES[model];
  const base = Object.keys(PRICES).filter(k => model.startsWith(`${k}-`)).sort((a, b) => b.length - a.length)[0];
  return base ? PRICES[base] : DEAREST;
}

/**
 * The one model each model may fall back to. Requests name it explicitly (not "default"), so the model that answers
 * is always one with a known price, and a cost bound covers it.
 */
export const FALLBACK: Record<string, string> = {'claude-opus-5-5': 'claude-opus-4-8', 'claude-sonnet-5-5': 'claude-sonnet-5', 'claude-fable-5-2': 'claude-opus-4-8'};
export const fallbacksFor = (model: string) => (FALLBACK[model] ? [{model: FALLBACK[model]}] : []);

export function turnCost(model: string, u: Usage): number {
  const p = priceOf(model);
  return ((u.input_tokens ?? 0) * p.input + (u.output_tokens ?? 0) * p.output + (u.cache_creation_input_tokens ?? 0) * p.cacheWrite + (u.cache_read_input_tokens ?? 0) * p.cacheRead) / 1e6;
}

/** Output cap of one agent turn (the server sends it as max_tokens). */
export const TURN_MAX_TOKENS = 64_000;
/** System prompt, tools and first message, in tokens, with room to spare. */
const FIXED_INPUT_TOKENS = 12_000;

/** Rates for a bound: the model's own or its fallback's, whichever is dearer, with all input written to cache. */
function boundRates(model: string) {
  const own = priceOf(model), fb = FALLBACK[model] ? priceOf(FALLBACK[model]) : own;
  return {input: Math.max(own.cacheWrite, fb.cacheWrite), output: Math.max(own.output, fb.output)};
}

/** Input tokens of a conversation, over-estimated: text at two characters a token, each image at its largest. */
export function inputTokensBound(messages: unknown): number {
  let chars = 0, images = 0;
  const walk = (v: unknown) => {
    if (typeof v === 'string') { chars += v.length; return; }
    if (Array.isArray(v)) { v.forEach(walk); return; }
    if (v && typeof v === 'object') {
      const o = v as Record<string, unknown>;
      if (o.type === 'image') { images++; return; }
      for (const x of Object.values(o)) walk(x);
    }
  };
  walk(messages);
  return FIXED_INPUT_TOKENS + Math.ceil(chars / 2) + images * 1600;
}

/** The most one turn can cost: every input token written to cache and the whole output cap used. */
export function turnBound(model: string, messages: unknown): number {
  const r = boundRates(model);
  return (inputTokensBound(messages) * r.input + TURN_MAX_TOKENS * r.output) / 1e6;
}

/** The most a single structured-output call can cost, given its output cap and input size. */
export function callBound(model: string, maxTokens: number, inputTokens: number): number {
  const r = boundRates(model);
  return (inputTokens * r.input + maxTokens * r.output) / 1e6;
}

/** The longest note the loop adds to a user turn (the server allows one note of up to 8,000 characters). */
export const NOTE_MAX = 6000;
const clipNote = (t: string) => (t.length > NOTE_MAX ? `${t.slice(0, NOTE_MAX - 40)}\n…[shortened to fit one note]` : t);

export type LoopEvent =
  | {type: 'note'; text: string}
  | {type: 'tool'; name: string}
  | {type: 'validate'; ok: boolean; score: number; text: string; signature?: string; stats?: {parts: number; ornamentArea: number}}
  | {type: 'render'; image: string; mediaType: 'image/png' | 'image/jpeg'}
  | {type: 'turn'; turn: number; costUsd: number}
  | {type: 'nudge'; text: string}
  | {type: 'done'; summary: string; relaxed: string[]; text: string}
  | {type: 'review'; round: number; report: CriticReport; feedback: string | null}
  | {type: 'review-failed'; round: number; error: string};

export type Outcome = {status: 'finalized' | 'failed' | 'stopped' | 'over-budget'; reason: string; turns: number; costUsd: number};

/** Money for one candidate: ask before a turn, square up after. */
export interface Spend {reserve(usd: number): boolean; settle(reservedUsd: number, actualUsd: number): void}

export interface LoopLimits {maxTurns: number; maxUsd: number; maxMs: number}

export async function runCandidate(o: {
  config: CandidateConfig; host: StoolHost; transport: Transport; signal: AbortSignal; onEvent: (e: LoopEvent) => void;
  limits: LoopLimits; spend: Spend;
  /** A note to add after the next tool results (the scheduler's "you are converging on another candidate"). */
  takeNote?: () => string | null;
  /** The critic, after each finalize: feedback sends the designer back to work (at most maxReviews times). */
  review?: (round: number) => Promise<{report: CriticReport; feedback: string | null} | null>;
  maxReviews?: number;
  now?: () => number;
}): Promise<Outcome> {
  const {config, host, transport, signal, onEvent, limits, spend} = o, now = o.now ?? Date.now, t0 = now();
  const messages: Message[] = [];
  let cost = 0, nudges = 0, reviews = 0, done: Extract<LoopEvent, {type: 'done'}> | null = null;
  /** After a finalize: ask the critic; feedback to send back, or null to end here. */
  const afterFinalize = async (): Promise<string | null> => {
    if (!o.review || reviews >= (o.maxReviews ?? 2)) return null;
    const r = await o.review(++reviews).catch(e => { onEvent({type: 'review-failed', round: reviews, error: e instanceof Error ? e.message : String(e)}); return null; });
    if (!r) return null;
    onEvent({type: 'review', round: reviews, report: r.report, feedback: r.feedback});
    return r.feedback;
  };
  const out = (status: Outcome['status'], reason: string, turns: number): Outcome => ({status, reason, turns, costUsd: cost});

  for (let n = 1; ; n++) {
    if (signal.aborted) return out('stopped', 'Stopped.', n - 1);
    if (n > limits.maxTurns) return out('over-budget', `used all ${limits.maxTurns} turns without finishing`, n - 1);
    if (now() - t0 > limits.maxMs) return out('over-budget', `ran past ${Math.round(limits.maxMs / 60000)} minutes without finishing`, n - 1);
    // Reserve the most this turn could cost; stop rather than risk passing a cap.
    const bound = turnBound(config.model, messages);
    if (cost + bound > limits.maxUsd) return out('over-budget', `the next turn could take this candidate past its $${limits.maxUsd.toFixed(2)} budget`, n - 1);
    if (!spend.reserve(bound)) return out('over-budget', 'the run budget is used up', n - 1);
    let m;
    try {
      m = await transport.turn({config, messages, signal, onNote: text => onEvent({type: 'note', text})});
    } catch (e) {
      // Refused up front (an HTTP error status) is not billed; anything else (a dropped connection, a timeout, a
      // stop part way through) may have generated tokens, so it is charged at its full reservation.
      const refused = e instanceof TransportError && e.status >= 400 && e.status < 599;
      const charged = refused ? 0 : bound;
      spend.settle(bound, charged);
      cost += charged;
      if (signal.aborted) return out('stopped', 'Stopped.', n - 1);
      return out('failed', e instanceof Error ? e.message : String(e), n - 1);
    }
    const turn = turnCost(m.model ?? config.model, m.usage ?? {});
    cost += turn;
    spend.settle(bound, turn);
    onEvent({type: 'turn', turn: n, costUsd: cost});
    if (m.stop_reason === 'refusal') return out('failed', `The model declined${m.stop_details?.explanation ? `: ${m.stop_details.explanation}` : '.'}`, n);
    messages.push({role: 'assistant', content: m.content, ...(m.sig ? {sig: m.sig} : {})});
    const uses = m.content.filter(b => b.type === 'tool_use') as (Block & {id: string; name: string; input: unknown})[];

    if (!uses.length) {
      if (m.stop_reason === 'max_tokens') { messages.push({role: 'user', content: [{type: 'text', text: 'Your last turn was cut off at the output limit before a tool call. Continue with a tool call; keep each step smaller.'}]}); continue; }
      // Ending with a summary instead of finalize: finish if the current file validated; otherwise nudge, twice.
      const said = m.content.filter(b => b.type === 'text').map(b => String(b.text)).join('\n').trim();
      const r = await host.finalize(said.split('\n')[0].slice(0, 400) || 'Passes every check.', []);
      if (r.ok) {
        onEvent({type: 'done', summary: said.slice(0, 400), relaxed: [], text: r.text ?? ''});
        const fb = await afterFinalize();
        if (!fb) return out('finalized', 'finished', n);
        messages.push({role: 'user', content: [{type: 'text', text: clipNote(fb)}]});
        continue;
      }
      if (nudges++ < 2) {
        const text = `You stopped without finishing (${r.error}). Keep working with the tools until validate returns VALID for the current file, then call finalize.`;
        onEvent({type: 'nudge', text});
        messages.push({role: 'user', content: [{type: 'text', text: clipNote(text)}]});
        continue;
      }
      return out('failed', 'The model stopped without finishing a design.', n);
    }

    const results: Block[] = [];
    for (const use of uses) {
      if (done) { results.push({type: 'tool_result', tool_use_id: use.id, content: 'skipped: already finalized'}); continue; }
      if (signal.aborted) return out('stopped', 'Stopped.', n);
      if (m.stop_reason === 'max_tokens' && use === uses[uses.length - 1]) { results.push({type: 'tool_result', tool_use_id: use.id, content: 'This call was cut off at the output limit, so its input may be incomplete; it was not run. Make it again, smaller.', is_error: true}); continue; }
      onEvent({type: 'tool', name: use.name});
      let r;
      try { r = await runTool(use.name, use.input, host); } catch (e) { r = {content: `the tool failed: ${e instanceof Error ? e.message : String(e)}`, isError: true}; }
      if ('validate' in r && r.validate) onEvent({type: 'validate', ok: r.validate.ok, score: r.validate.score, text: r.validate.text, signature: r.validate.signature, stats: r.validate.stats});
      if ('image' in r && r.image) onEvent({type: 'render', image: r.image.data, mediaType: r.image.mediaType});
      if ('done' in r && r.done) {
        const a = use.input as {summary?: string; relaxed?: string[]};
        done = {type: 'done', summary: String(a.summary ?? ''), relaxed: Array.isArray(a.relaxed) ? a.relaxed.map(String) : [], text: typeof r.content === 'string' ? r.content : ''};
      }
      results.push({type: 'tool_result', tool_use_id: use.id, content: r.content, ...(r.isError ? {is_error: true} : {})});
    }
    const note = done ? null : o.takeNote?.() ?? null;
    if (note) { results.push({type: 'text', text: clipNote(note)}); onEvent({type: 'nudge', text: note}); }
    if (done) {
      onEvent(done);
      const fb = await afterFinalize();
      if (!fb) { messages.push({role: 'user', content: results}); return out('finalized', 'finished', n); }
      // Back to work: the critic's feedback follows the finalize result in the same message.
      results.push({type: 'text', text: clipNote(fb)});
      done = null;
    }
    messages.push({role: 'user', content: results});
  }
}
