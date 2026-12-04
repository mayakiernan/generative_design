/**
 * The page's side of Match: trace a stool picture (POST /api/stools op match), then build the replica. The fit runs in
 * a fresh builder worker (it tries design files), the winner is recorded by another fresh builder, and the page's
 * judge replays that log and writes the files, as for any agent's design. Only what the judge passes is saved.
 */
import type {Brief} from '../../flatpack/brief';
import {matchNotes, planMatch} from '../../flatpack/match';
import {MAX_EDGE} from '../../flatpack/moodboard';
import type {StoolRead} from '../../flatpack/stoolRead';
import type {AgentOpResult} from './agentOps';
import {StoolsClient} from './client';
import {savedResult, type MatchNote, type SavedResult} from './designs';
import {judge} from './ui/nav';
import {post} from './vision';
import type {MatchFit} from './worker';

const toDataUrl = (b: Blob) => new Promise<string>((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(String(r.result)); r.onerror = () => reject(r.error); r.readAsDataURL(b); });

/** A picture re-encoded as JPEG, at most `edge` pixels on its long side. */
async function jpeg(blob: Blob, edge: number, quality: number): Promise<string> {
  const bmp = await createImageBitmap(blob);
  try {
    const k = Math.min(1, edge / Math.max(bmp.width, bmp.height)), c = new OffscreenCanvas(Math.round(bmp.width * k), Math.round(bmp.height * k));
    c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height);
    return toDataUrl(await c.convertToBlob({type: 'image/jpeg', quality}));
  } finally { bmp.close(); }
}

/** Claude traces the picture: the top's outline, each leg, proportions, edges, material. */
export async function traceStool(blob: Blob, signal?: AbortSignal): Promise<{read: StoolRead; cost: number}> {
  const picture = await jpeg(blob, Math.min(MAX_EDGE, 1280), 0.86);
  const out = await post<{read: StoolRead; cost: number}>({op: 'match', picture}, signal);
  return {read: out.read, cost: out.cost};
}

export interface MatchOutcome {
  fit: MatchFit;
  notes: {matched: string[]; changed: string[]; sheet: string[]};
  /** The saved replica, when one passed. */
  result: SavedResult | null;
}

/** Build the replica for the current brief. */
export async function buildReplica(o: {brief: Brief; read: StoolRead; title: string; picture: Blob; onProgress?: (tried: number, label: string) => void}): Promise<MatchOutcome> {
  const plan = planMatch(o.read, o.brief);
  const builder = new StoolsClient();
  let fit: MatchFit;
  try { fit = await builder.match(o.brief, plan, o.title, o.onProgress); } finally { builder.terminate(); }
  const notes = matchNotes(o.read, plan, fit, o.brief);
  if (!fit.ok) return {fit, notes, result: null};
  // The judge never runs design code: a fresh builder records the winner's calls, and the judge replays them.
  const recorder = new StoolsClient();
  let log;
  try { log = await recorder.record(o.brief, fit.source, {}); } finally { recorder.terminate(); }
  const summary = `A replica of the picture${fit.size ? `, ${Math.round(fit.size.h)} mm tall` : ''}: ${o.read.summary}`.slice(0, 600);
  const fin = await judge.agent(o.brief, {}, {op: 'finish', log, summary, relaxed: [...notes.changed, ...notes.sheet]}) as Extract<AgentOpResult, {op: 'finish'}>;
  if (!fin.ok) throw new Error(fin.error ?? 'the judge did not pass the replica');
  const runId = `match-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}`;
  const reference = (await jpeg(o.picture, 480, 0.8)).replace(/^data:image\/jpeg;base64,/, '');
  const match: MatchNote = {reference, matched: notes.matched, changed: notes.changed, sheet: notes.sheet, summary: o.read.summary};
  const result = {...savedResult({candidateId: 'match', summary, relaxed: [...notes.changed, ...notes.sheet], source: fit.source, overrides: {}, result: fin}, runId, o.brief, null), match};
  return {fit, notes, result};
}
