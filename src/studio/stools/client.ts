/** Promise wrapper round the Stools worker. A newer request of the same kind replaces an older one. */
import type {BriefInput} from '../../flatpack/brief';
import type {Motif} from '../../flatpack/motif-schema';
import type {BuildLog} from '../../flatpack/replay';
import type {AgentOp, AgentOpResult} from './agentOps';
import type {MatchPlan} from '../../flatpack/match';
import type {DesignResult, FeasibilitySummary, MatchFit, MotifPreview, StoolReply, StoolRequest} from './worker';

type WithoutId<T> = T extends unknown ? Omit<T, 'id'> : never;
type Pending = {resolve: (r: StoolReply) => void; reject: (e: Error) => void; onProgress?: (done: number, total: number, name: string) => void};

export class StoolsClient {
  private w: Worker | null = null;
  private next = 1;
  private pending = new Map<number, Pending>();

  private worker(): Worker {
    if (this.w) return this.w;
    this.w = new Worker(new URL('./worker.ts', import.meta.url), {type: 'module'});
    this.w.onmessage = ({data}: MessageEvent<StoolReply>) => {
      const p = this.pending.get(data.id);
      if (!p) return;
      if (data.cmd === 'progress') { p.onProgress?.(data.done, data.total, data.name); return; }
      this.pending.delete(data.id);
      if (data.cmd === 'error') p.reject(new Error(data.error)); else p.resolve(data);
    };
    this.w.onerror = e => { for (const p of this.pending.values()) p.reject(new Error(e.message || 'the worker stopped')); this.pending.clear(); this.w = null; };
    return this.w;
  }

  private send(req: WithoutId<StoolRequest>, onProgress?: Pending['onProgress']): Promise<StoolReply> {
    const id = this.next++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, {resolve, reject, onProgress});
      this.worker().postMessage({...req, id});
    });
  }

  async feasibility(brief: BriefInput, onProgress?: Pending['onProgress']): Promise<FeasibilitySummary> {
    const r = await this.send({cmd: 'feasibility', brief}, onProgress);
    if (r.cmd !== 'feasibility') throw new Error('unexpected reply');
    return r.result;
  }

  /** Builder: run a design file's source against a recording kit and return its log. */
  async record(brief: BriefInput, source: string, overrides: Record<string, number> = {}): Promise<BuildLog> {
    const r = await this.send({cmd: 'record', brief, source, overrides});
    if (r.cmd !== 'record') throw new Error('unexpected reply');
    return r.result;
  }

  /** The test-cut sheet and calibration template for a machine. */
  async coupons(machine: 'laser-6.35' | 'cnc-12.7') {
    const r = await this.send({cmd: 'coupons', machine});
    if (r.cmd !== 'coupons') throw new Error('unexpected reply');
    return r.result;
  }

  /** Each motif drawn small, for its card. */
  async motifs(motifs: Motif[]): Promise<Record<string, MotifPreview>> {
    const r = await this.send({cmd: 'motifs', motifs});
    if (r.cmd !== 'motifs') throw new Error('unexpected reply');
    return r.result;
  }

  /** One of the agent's tools on a candidate's design file. */
  async agent(brief: BriefInput, overrides: Record<string, number>, req: AgentOp): Promise<AgentOpResult> {
    const r = await this.send({cmd: 'agent', brief, overrides, req});
    if (r.cmd !== 'agent') throw new Error('unexpected reply');
    return r.result;
  }

  /** Builder: fit a Match plan to the brief (this runs design files: use a fresh client and terminate it after). */
  async match(brief: BriefInput, plan: MatchPlan, title: string, onProgress?: (tried: number, label: string) => void): Promise<MatchFit> {
    const r = await this.send({cmd: 'match', brief, plan, title}, onProgress ? (done, _total, name) => onProgress(done, name) : undefined);
    if (r.cmd !== 'match') throw new Error('unexpected reply');
    return r.result;
  }

  /** Stop the worker (a candidate that ends, or a build that runs away); a later call starts a fresh one. */
  terminate() {
    this.w?.terminate(); this.w = null;
    for (const p of this.pending.values()) p.reject(new Error('stopped'));
    this.pending.clear();
  }

  /** The full sheet for a design: a reference stool by name, or an agent's design replayed from its build log. */
  async design(brief: BriefInput, what: {shape: string} | {log: BuildLog}, overrides: Record<string, number>): Promise<DesignResult> {
    const r = await this.send({cmd: 'design', brief, ...what, overrides});
    if (r.cmd !== 'design') throw new Error('unexpected reply');
    return r.result;
  }
}
