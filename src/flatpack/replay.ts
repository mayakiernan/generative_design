/**
 * The builder proposes, the judge decides. A design file is code written by an agent, so it runs only against a
 * recording kit: every call it makes on fp (plates, cut-outs, joints, copies, its own tests) is logged as plain data,
 * and the log is all that leaves the builder. Verdicts, renders and cut files come only from a judge that replays the
 * log through a fresh kit and has never run the design's code. Whatever the design file does to the objects it is
 * handed, its prototypes or its process, it can change only which design the log describes; that design is then
 * checked honestly.
 */
import {z} from 'zod';
import type {V2} from '../slots/math.js';
import type {JointOpts} from './joints.js';
import type {FlatPart} from './part.js';
import {createKit, type BuildFn, type CopyOpts, type Kit, type KitContext, type PlateSpec} from './sdk.js';
import type {MachineProfile} from './machine.js';

const Num = z.number().finite();
const Pt = z.tuple([Num, Num]);
const Loop = z.array(Pt).max(20_000);
const Reg = z.union([z.array(Loop).max(500), Loop]);
const Id = z.number().int().min(0).max(100_000);
const Range = z.object({min: Num, max: Num, role: z.enum(['free', 'sizing']).optional()});
const Spec = z.object({plane: z.enum(['xy', 'xz', 'yz']), at: Num, outline: Reg, role: z.enum(['seat', 'support', 'base', 'stretcher', 'other']).optional(), grain: z.union([z.literal(0), z.literal(1), z.literal('any')]).optional()});
const JOpts = z.object({tabs: z.number().int().min(1).max(50).optional(), width: Num.optional(), at: z.array(Num).max(50).optional(), tusk: Num.optional(), wedgeWidth: Num.optional()});
const COpts = z.object({name: z.string().max(200).optional(), mirror: z.enum(['x', 'y']).optional(), mirrorAt: Num.optional(), turn: z.union([z.literal(90), z.literal(180), z.literal(270)]).optional(), move: z.tuple([Num, Num, Num]).optional()});
const Name = z.string().max(200);

export const LogEntry = z.discriminatedUnion('op', [
  z.object({op: z.literal('param'), name: Name, init: Num, range: Range}),
  z.object({op: z.literal('plate'), name: Name, spec: Spec, id: Id}),
  z.object({op: z.literal('cutOut'), part: Id, region: Reg}),
  z.object({op: z.literal('crossLap'), a: Id, b: Id}),
  z.object({op: z.literal('tab'), guest: Id, host: Id, opts: JOpts}),
  z.object({op: z.literal('tusk'), guest: Id, host: Id, opts: JOpts}),
  z.object({op: z.literal('copy'), part: Id, opts: COpts, id: Id}),
  z.object({op: z.literal('mirror'), parts: z.array(Id).max(500), axis: z.enum(['x', 'y']), at: Num, ids: z.array(Id).max(500)}),
  z.object({op: z.literal('radial4'), parts: z.array(Id).max(500), ids: z.array(z.array(Id).max(500)).length(3)}),
  z.object({op: z.literal('test'), name: Name, ok: z.boolean(), detail: z.string().max(2000).nullable()}),
  z.object({op: z.literal('warn'), text: z.string().max(2000)}),
]);
export type LogEntry = z.infer<typeof LogEntry>;

export const BuildLog = z.object({version: z.literal(1), entries: z.array(LogEntry).max(5000), error: z.string().max(4000).nullable()});
export type BuildLog = z.infer<typeof BuildLog>;

/** Parse a log from an untrusted builder: the schema, and a cap on the total geometry it may describe. */
export function parseLog(raw: unknown): BuildLog {
  const log = BuildLog.parse(raw);
  let points = 0;
  const count = (r: unknown) => { points += JSON.stringify(r).length / 8; };
  for (const e of log.entries) { if (e.op === 'plate') count(e.spec.outline); if (e.op === 'cutOut') count(e.region); }
  if (points > 2_000_000) throw new Error('the design describes too much geometry');
  return log;
}

const plain = <T,>(x: T): T => JSON.parse(JSON.stringify(x ?? {}));

/** A kit that does everything the real one does and logs each call. */
export function recordingKit(real: Kit, log: LogEntry[]): Kit {
  const id = (p: FlatPart) => (p && typeof p.id === 'number' ? p.id : -1);
  return {
    ...real,
    param(name: string, init: number, range: {min: number; max: number; role?: 'free' | 'sizing'}) {
      const v = real.param(name, init, range);
      log.push({op: 'param', name: String(name), init, range: plain(range)});
      return v;
    },
    plate(name: string, spec: PlateSpec) {
      const p = real.plate(name, spec);
      log.push({op: 'plate', name: String(name), spec: plain(spec) as never, id: p.id});
      return p;
    },
    cutOut(p: FlatPart, r: Parameters<Kit['cutOut']>[1]) { real.cutOut(p, r); log.push({op: 'cutOut', part: id(p), region: plain(r) as never}); },
    crossLap(a: FlatPart, b: FlatPart) { const j = real.crossLap(a, b); log.push({op: 'crossLap', a: id(a), b: id(b)}); return j; },
    tab(g: FlatPart, h: FlatPart, o: JointOpts = {}) { const j = real.tab(g, h, o); log.push({op: 'tab', guest: id(g), host: id(h), opts: plain(o)}); return j; },
    tusk(g: FlatPart, h: FlatPart, o: JointOpts = {}) { const j = real.tusk(g, h, o); log.push({op: 'tusk', guest: id(g), host: id(h), opts: plain(o)}); return j; },
    copy(p: FlatPart, o: CopyOpts = {}) { const c = real.copy(p, o); log.push({op: 'copy', part: id(p), opts: plain(o) as never, id: c.id}); return c; },
    mirror(ps: FlatPart[], axis: 'x' | 'y', at = 0) { const r = real.mirror(ps, axis, at); log.push({op: 'mirror', parts: ps.map(id), axis, at, ids: r.map(id)}); return r; },
    radial4(ps: FlatPart[]) { const r = real.radial4(ps); log.push({op: 'radial4', parts: ps.map(id), ids: r.map(g => g.map(id))}); return r; },
    test(name: string, ok: boolean, detail?: string) { real.test(name, ok, detail); log.push({op: 'test', name: String(name), ok: !!ok, detail: detail == null ? null : String(detail)}); },
    warn(text: string) { real.warn(text); log.push({op: 'warn', text: String(text)}); },
  };
}

/**
 * Run a design file against a recording kit and return its log. A build that throws gives a log with the error (and
 * the design file's line, when the stack names it). Runs in the builder, where nothing is trusted.
 */
export function recordBuild(build: BuildFn, machine: MachineProfile, overrides: Record<string, number> = {}, ctx: KitContext = {}, errorText: (e: unknown) => string = e => (e instanceof Error ? e.message : String(e))): BuildLog {
  const {kit} = createKit(machine, overrides, ctx), entries: LogEntry[] = [];
  let error: string | null = null;
  try { build(recordingKit(kit, entries)); } catch (e) { error = errorText(e).slice(0, 4000); }
  return {version: 1, entries: plain(entries), error};
}

/** The judge's build: replay a log through whatever kit it is given. Never runs design code. */
export function replayBuild(log: BuildLog): BuildFn {
  return (fp: Kit) => {
    const parts = new Map<number, FlatPart>();
    const get = (i: number) => { const p = parts.get(i); if (!p) throw new Error(`the design refers to a part (${i}) it never made`); return p; };
    for (const e of log.entries) {
      switch (e.op) {
        case 'param': fp.param(e.name, e.init, e.range); break;
        case 'plate': parts.set(e.id, fp.plate(e.name, e.spec as PlateSpec)); break;
        case 'cutOut': fp.cutOut(get(e.part), e.region as V2[][]); break;
        case 'crossLap': fp.crossLap(get(e.a), get(e.b)); break;
        case 'tab': fp.tab(get(e.guest), get(e.host), e.opts); break;
        case 'tusk': fp.tusk(get(e.guest), get(e.host), e.opts); break;
        case 'copy': parts.set(e.id, fp.copy(get(e.part), e.opts as CopyOpts)); break;
        case 'mirror': { const r = fp.mirror(e.parts.map(get), e.axis, e.at); r.forEach((p, i) => { if (e.ids[i] !== undefined) parts.set(e.ids[i], p); }); break; }
        case 'radial4': { const r = fp.radial4(e.parts.map(get)); r.forEach((g, k) => g.forEach((p, i) => { if (e.ids[k]?.[i] !== undefined) parts.set(e.ids[k][i], p); })); break; }
        case 'test': fp.test(e.name, e.ok, e.detail ?? undefined); break;
        case 'warn': fp.warn(e.text); break;
      }
    }
    if (log.error) throw new Error(log.error);
  };
}
