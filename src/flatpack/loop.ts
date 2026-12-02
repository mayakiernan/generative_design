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
export interface Message {role: 'assistant' | 'user'; content: Block[]}
export interface Usage {input_tokens?: number; output_tokens?: number; cache_creation_input_tokens?: number | null; cache_read_input_tokens?: number | null}
export interface TurnResult {content: Block[]; stop_reason: string; stop_details?: {explanation?: string | null} | null; usage: Usage; model?: string}

/** An error from the transport. 429 and 529 are retried by the scheduler; others end the candidate. */
export class TransportError extends Error {
  constructor(message: string, readonly status: number, readonly retryAfterMs?: number) { super(message); }
}

export interface Transport {
  turn(req: {config: CandidateConfig; messages: Message[]; signal: AbortSignal; onNote?: (text: string) => void}): Promise<TurnResult>;
}

/** $ per million tokens: input, output, cache write (5 min), cache read. */
export const PRICES: Record<string, {input: number; output: number; cacheWrite: number; cacheRead: number}> = {
  'claude-opus-5-5': {input: 4, output: 20, cacheWrite: 5, cacheRead: 0.2},
  'claude-sonnet-5-5': {input: 2, output: 10, cacheWrite: 2.5, cacheRead: 0.1},
  'claude-fable-5-2': {input: 8, output: 40, cacheWrite: 10, cacheRead: 0.2},
};
export function turnCost(model: string, u: Usage): number {
  const p = PRICES[model] ?? PRICES['claude-opus-5-5'];
  return ((u.input_tokens ?? 0) * p.input + (u.output_tokens ?? 0) * p.output + (u.cache_creation_input_tokens ?? 0) * p.cacheWrite + (u.cache_read_input_tokens ?? 0) * p.cacheRead) / 1e6;
}

export type LoopEvent =
  | {type: 'note'; text: string}
  | {type: 'tool'; name: string}
  | {type: 'validate'; ok: boolean; score: number; text: string; signature?: string; stats?: {parts: number; ornamentArea: number}}
  | {type: 'render'; image: string; mediaType: 'image/png' | 'image/jpeg'}
  | {type: 'turn'; turn: number; costUsd: number}
  | {type: 'nudge'; text: string}
  | {type: 'done'; summary: string; relaxed: string[]; text: string}
  | {type: 'review'; round: number; report: CriticReport; feedback: string | null};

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
  let cost = 0, nudges = 0, lastTurnCost = 0.3, reviews = 0, done: Extract<LoopEvent, {type: 'done'}> | null = null;
  /** After a finalize: ask the critic; feedback to send back, or null to end here. */
  const afterFinalize = async (): Promise<string | null> => {
    if (!o.review || reviews >= (o.maxReviews ?? 2)) return null;
    const r = await o.review(++reviews).catch(() => null);
    if (!r) return null;
    onEvent({type: 'review', round: reviews, report: r.report, feedback: r.feedback});
    return r.feedback;
  };
  const out = (status: Outcome['status'], reason: string, turns: number): Outcome => ({status, reason, turns, costUsd: cost});

  for (let n = 1; ; n++) {
    if (signal.aborted) return out('stopped', 'Stopped.', n - 1);
    if (n > limits.maxTurns) return out('over-budget', `used all ${limits.maxTurns} turns without finishing`, n - 1);
    if (now() - t0 > limits.maxMs) return out('over-budget', `ran past ${Math.round(limits.maxMs / 60000)} minutes without finishing`, n - 1);
    // Reserve what a turn is likely to cost (the last one, with room to grow); stop rather than overspend.
    const estimate = Math.max(0.05, lastTurnCost * 1.5);
    if (cost + estimate > limits.maxUsd) return out('over-budget', `the next turn could take this candidate past its $${limits.maxUsd.toFixed(2)} budget`, n - 1);
    if (!spend.reserve(estimate)) return out('over-budget', 'the run budget is used up', n - 1);
    let m;
    try {
      m = await transport.turn({config, messages, signal, onNote: text => onEvent({type: 'note', text})});
    } catch (e) {
      spend.settle(estimate, 0);
      if (signal.aborted) return out('stopped', 'Stopped.', n - 1);
      return out('failed', e instanceof Error ? e.message : String(e), n - 1);
    }
    lastTurnCost = turnCost(m.model ?? config.model, m.usage ?? {});
    cost += lastTurnCost;
    spend.settle(estimate, lastTurnCost);
    onEvent({type: 'turn', turn: n, costUsd: cost});
    if (m.stop_reason === 'refusal') return out('failed', `The model declined${m.stop_details?.explanation ? `: ${m.stop_details.explanation}` : '.'}`, n);
    messages.push({role: 'assistant', content: m.content});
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
        messages.push({role: 'user', content: [{type: 'text', text: fb}]});
        continue;
      }
      if (nudges++ < 2) {
        const text = `You stopped without finishing (${r.error}). Keep working with the tools until validate returns VALID for the current file, then call finalize.`;
        onEvent({type: 'nudge', text});
        messages.push({role: 'user', content: [{type: 'text', text}]});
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
    if (note) { results.push({type: 'text', text: note}); onEvent({type: 'nudge', text: note}); }
    if (done) {
      onEvent(done);
      const fb = await afterFinalize();
      if (!fb) { messages.push({role: 'user', content: results}); return out('finalized', 'finished', n); }
      // Back to work: the critic's feedback follows the finalize result in the same message.
      results.push({type: 'text', text: fb});
      done = null;
    }
    messages.push({role: 'user', content: results});
  }
}
