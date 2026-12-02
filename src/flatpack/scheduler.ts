/**
 * Runs a run's candidates, several at a time. Each candidate gets its own host (its own worker or folder: nothing
 * is shared but the frozen inputs) and its own stop switch. Every event is tagged with the run, the candidate and a
 * sequence number. Money goes through one ledger with a cap for the run and one per candidate: a turn is reserved
 * before it is sent and settled after, so the run stops launching or continuing before it would pass its cap.
 * Model calls go through one gate shared by all candidates: rate-limit and overload answers (429, 529) pause every
 * candidate and are retried with backoff.
 */
import {refusedError, runCandidate, TransportError, type LoopEvent, type Transport} from './loop.js';
import {advance, initialState, isDone, type CandidateConfig, type CandidateState, type RunManifest, type Status} from './run.js';
import {collapse, type CriticReport, type DesignStats} from './critic.js';
import {silhouetteIoU} from './signature.js';
import type {StoolHost} from './tools.js';

export class BudgetLedger {
  private spentBy = new Map<string, number>();
  private held = 0;
  private settled = 0;
  constructor(readonly runUsd: number) {}
  /** Hold money for a turn; false when it would take the run past its cap. */
  reserve(candidate: string, usd: number, candidateCap = Infinity): boolean {
    if (this.settled + this.held + usd > this.runUsd + 1e-9) return false;
    if ((this.spentBy.get(candidate) ?? 0) + usd > candidateCap + 1e-9) return false;
    this.held += usd;
    return true;
  }
  settle(candidate: string, reserved: number, actual: number) {
    this.held = Math.max(0, this.held - reserved);
    this.settled += actual;
    this.spentBy.set(candidate, (this.spentBy.get(candidate) ?? 0) + actual);
  }
  spent(candidate?: string) { return candidate ? this.spentBy.get(candidate) ?? 0 : this.settled; }
  get reserved() { return this.held; }
}

export const sleepFor = (ms: number, signal?: AbortSignal) => new Promise<void>(resolve => {
  const t = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => { clearTimeout(t); resolve(); }, {once: true});
});

/**
 * Statuses the gate retries: rate limits, server errors and overload. Agent turns are retried only here (their SDK
 * clients have retries off), so a retry pauses every candidate. The critic's calls inside a run (critic, pairwise,
 * directions) have no retries either: each is reserved once at its full bound. Only moodboard reads, outside any
 * run's budget, keep the SDK's own two retries.
 */
/** Not an HTTP status: the request never got an answer (connection refused or reset). */
export const CONNECTION_LOST = 599;
export const RETRY_STATUSES = [429, 500, 502, 503, 504, 529, CONNECTION_LOST];

/** One gate for model calls: a cap on calls in flight, and a shared pause after a retryable answer. */
export class RateGate {
  private inFlight = 0;
  private waiting: (() => void)[] = [];
  private pausedUntil = 0;
  retries = 0;
  constructor(private o: {maxInFlight: number; maxRetries?: number; baseMs?: number; sleep?: (ms: number, signal?: AbortSignal) => Promise<void>; now?: () => number}) {}
  private get now() { return (this.o.now ?? Date.now)(); }
  private async slot() {
    while (this.inFlight >= this.o.maxInFlight) await new Promise<void>(r => this.waiting.push(r));
    this.inFlight++;
  }
  private free() { this.inFlight--; this.waiting.shift()?.(); }
  async run<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    const sleep = this.o.sleep ?? sleepFor, max = this.o.maxRetries ?? 5, base = this.o.baseMs ?? 2000;
    for (let attempt = 0; ; attempt++) {
      const wait = this.pausedUntil - this.now;
      if (wait > 0) await sleep(wait, signal);
      if (signal?.aborted) throw new Error('Stopped.');
      await this.slot();
      try { return await fn(); } catch (e) {
        if (!(e instanceof TransportError) || !RETRY_STATUSES.includes(e.status) || attempt >= max) throw e;
        const ms = Math.max(e.retryAfterMs ?? 0, base * 2 ** attempt);
        this.pausedUntil = Math.max(this.pausedUntil, this.now + ms);
        this.retries++;
      } finally { this.free(); }
    }
  }
}

export type RunEvent = {runId: string; candidateId: string; seq: number; at: number} & (LoopEvent | {type: 'status'; status: Status; reason: string | null});

export interface SchedulerOpts {
  manifest: RunManifest;
  transport: Transport;
  /** A fresh host for one candidate: its own workspace. dispose is called when the candidate ends. */
  makeHost: (config: CandidateConfig) => {host: StoolHost; dispose?: () => void};
  onEvent?: (e: RunEvent) => void;
  gate?: RateGate;
  ledger?: BudgetLedger;
  now?: () => number;
  /** The critic for one candidate, after each of its finalizes (at most two rounds of feedback). */
  review?: (config: CandidateConfig, host: StoolHost, round: number) => Promise<{report: CriticReport; feedback: string | null; cost: number} | null>;
  /** The most one review can cost; held against the candidate's and the run's budget before it starts. */
  reviewBound?: number;
  /** After a candidate finishes, before its host goes: redraw what the ranking will compare. */
  onFinalized?: (config: CandidateConfig, host: StoolHost) => Promise<void>;
  /** Money already spent for this run before it started (planning directions). */
  preSpentUsd?: number;
  /** How alike two candidates' latest designs are, 0–1 (from their validate signatures); 0.85 or more is a near copy. */
  similarity?: (a: string, b: string) => number;
}

export class Scheduler {
  readonly states = new Map<string, CandidateState>();
  readonly ledger: BudgetLedger;
  readonly gate: RateGate;
  private stops = new Map<string, AbortController>();
  private all = new AbortController();
  private seq = 0;
  private notes = new Map<string, string>();
  private signatures = new Map<string, string>();
  private warned = new Set<string>();
  private history = new Map<string, DesignStats[]>();
  private collapseWarnings = new Map<string, number>();
  private criticCost = new Map<string, number>();
  constructor(private o: SchedulerOpts) {
    this.ledger = o.ledger ?? new BudgetLedger(o.manifest.budget.runUsd);
    this.gate = o.gate ?? new RateGate({maxInFlight: Math.max(1, o.manifest.concurrency)});
    for (const c of o.manifest.candidates) this.states.set(c.id, initialState(c.id));
    if (o.preSpentUsd) this.ledger.settle('plan', 0, o.preSpentUsd);
  }

  private emit(candidateId: string, e: LoopEvent | {type: 'status'; status: Status; reason: string | null}) {
    this.o.onEvent?.({runId: this.o.manifest.id, candidateId, seq: ++this.seq, at: (this.o.now ?? Date.now)(), ...e} as RunEvent);
  }
  private set(id: string, to: Status, patch: Partial<CandidateState> = {}) {
    const s = advance(this.states.get(id)!, to, patch);
    this.states.set(id, s);
    this.emit(id, {type: 'status', status: to, reason: s.reason});
  }

  /** Stop one candidate; the others carry on. */
  stop(id: string) {
    const s = this.states.get(id);
    if (!s || isDone(s.status)) return;
    if (s.status === 'queued') this.set(id, 'stopped', {reason: 'Stopped before it started.'});
    else this.stops.get(id)?.abort();
  }
  stopAll() { this.all.abort(); for (const id of this.states.keys()) this.stop(id); }

  /** Signature of a candidate's latest design (from its host's validate), for the near-copy check. */
  noteSignature(id: string, signature: string) {
    this.signatures.set(id, signature);
    const sim = this.o.similarity ?? silhouetteIoU;
    if (this.warned.has(id)) return;
    for (const [other, sig] of this.signatures) {
      if (other === id) continue;
      const s = sim(signature, sig);
      if (s >= 0.85) {
        const cfg = this.o.manifest.candidates.find(c => c.id === id), lead = cfg?.direction?.motifIds[0];
        this.notes.set(id, `Note from the run: your design now looks very like candidate ${other}'s (silhouettes ${Math.round(s * 100)}% alike). Push it apart${lead ? `: lean harder on ${lead}` : ''}${cfg?.direction ? ` and your direction, "${cfg.direction.concept}"` : ''}.`);
        this.warned.add(id);
        return;
      }
    }
  }

  /** Track a candidate's parts and ornament; warn it (twice at most) when it strips the design back. */
  noteStats(id: string, stats: DesignStats) {
    const h = [...(this.history.get(id) ?? []), stats];
    this.history.set(id, h);
    const warning = collapse(h), n = this.collapseWarnings.get(id) ?? 0;
    if (warning && n < 2 && !this.notes.has(id)) { this.notes.set(id, warning); this.collapseWarnings.set(id, n + 1); }
  }

  async run(): Promise<CandidateState[]> {
    const {manifest} = this.o, queue = [...manifest.candidates];
    const worker = async () => {
      for (let c = queue.shift(); c; c = queue.shift()) {
        if (this.all.signal.aborted || this.states.get(c.id)!.status !== 'queued') continue;
        if (this.ledger.spent() + this.ledger.reserved >= manifest.budget.runUsd) { this.set(c.id, 'over-budget', {reason: 'the run budget was used up before it started'}); continue; }
        await this.runOne(c);
      }
    };
    await Promise.all(Array.from({length: Math.min(manifest.concurrency, manifest.candidates.length)}, worker));
    return [...this.states.values()];
  }

  private async runOne(config: CandidateConfig) {
    const stop = new AbortController();
    this.stops.set(config.id, stop);
    this.all.signal.addEventListener('abort', () => stop.abort(), {once: true});
    const {host, dispose} = this.o.makeHost(config);
    this.set(config.id, 'running');
    const b = this.o.manifest.budget, id = config.id;
    const transport: Transport = {turn: req => this.gate.run(() => this.o.transport.turn(req), req.signal)};
    try {
      const outcome = await runCandidate({
        config, host, transport, signal: stop.signal, now: this.o.now,
        limits: {maxTurns: b.candidateTurns, maxUsd: b.candidateUsd, maxMs: b.candidateMinutes * 60_000},
        spend: {reserve: usd => this.ledger.reserve(id, usd, b.candidateUsd), settle: (r, a) => this.ledger.settle(id, r, a)},
        takeNote: () => { const n = this.notes.get(id) ?? null; this.notes.delete(id); return n; },
        // A critic round is paid from the candidate's budget like a turn: reserved first, settled after.
        review: this.o.review ? async round => {
          const bound = this.o.reviewBound ?? 1.5;
          if (!this.ledger.reserve(id, bound, b.candidateUsd)) return null;
          // A review that fails part way may still have spent money: settle the whole reservation then.
          let r: Awaited<ReturnType<NonNullable<SchedulerOpts['review']>>> = null, spent = bound;
          try { r = await this.o.review!(config, host, round); spent = r?.cost ?? 0; } catch (e) { if (refusedError(e)) spent = 0; throw e; } finally {
            this.ledger.settle(id, bound, spent);
            this.criticCost.set(id, (this.criticCost.get(id) ?? 0) + spent);
            const s = this.states.get(id)!;
            this.states.set(id, {...s, costUsd: s.costUsd + spent});
          }
          return r;
        } : undefined,
        onEvent: e => {
          const s = this.states.get(id)!;
          if (e.type === 'turn') this.states.set(id, {...s, turn: e.turn, costUsd: e.costUsd + (this.criticCost.get(id) ?? 0)});
          if (e.type === 'validate') {
            this.states.set(id, {...s, score: e.score, valid: e.ok});
            if (e.signature) this.noteSignature(id, e.signature);
            if (e.stats) this.noteStats(id, e.stats);
          }
          if (e.type === 'done') this.states.set(id, {...s, summary: e.summary, relaxed: e.relaxed});
          this.emit(id, e);
        },
      });
      if (outcome.status === 'finalized' && this.o.onFinalized) await this.o.onFinalized(config, host).catch(() => {});
      this.set(id, outcome.status, {reason: outcome.reason, costUsd: outcome.costUsd + (this.criticCost.get(id) ?? 0), turn: outcome.turns});
    } catch (e) {
      this.set(id, 'failed', {reason: e instanceof Error ? e.message : String(e)});
    } finally {
      dispose?.();
      this.stops.delete(id);
    }
  }
}
