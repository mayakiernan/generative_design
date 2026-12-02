// A stool record judged the safe way. The design file runs only in the builder's sandbox (sandbox.ts), which hands
// back a log of its calls; the judge (a child process running ops.ts, which never loads design code) replays the log
// to validate, render and finalize. The brief is this process's own copy (for an agent run, the run manifest's),
// written fresh for each judgement, never read back from the candidate's folder. Only this process writes the
// record's params, meta and snapshots.
import {spawn} from 'node:child_process';
import {existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {Brief} from '../../src/flatpack/brief.js';
import {parseLog, type BuildLog} from '../../src/flatpack/replay.js';
import type {ValidateResult} from './ops.js';
import {REPO, type FlatRecord} from './record.js';
import {runBuilder} from './sandbox.js';

const JUDGE = join(REPO, 'scripts/flatpack/worker.ts');
const cap = (s: string, n = 4000) => (s.length > n ? `${s.slice(0, n)}\n…[truncated]` : s);

/** Run one judge operation in a child process (trusted code only) with a timeout. */
export async function inJudge<T>(cmd: string, args: object, timeoutMs = 180_000): Promise<{result: T | null; error?: string}> {
  const dir = mkdtempSync(join(tmpdir(), 'stools-judge-')), resultPath = join(dir, 'result.json');
  try {
    const child = spawn(process.execPath, ['--import', 'tsx', JUDGE, cmd, JSON.stringify(args), resultPath], {cwd: REPO, stdio: ['ignore', 'ignore', 'pipe']});
    let stderr = '';
    child.stderr.on('data', d => { stderr += d; });
    const timedOut = await new Promise<boolean>(done => {
      const timer = setTimeout(() => { child.kill('SIGKILL'); done(true); }, timeoutMs);
      child.on('close', () => { clearTimeout(timer); done(false); });
    });
    const result: T | null = existsSync(resultPath) ? JSON.parse(readFileSync(resultPath, 'utf8')) : null;
    return {result, error: timedOut ? `timed out after ${timeoutMs / 1000} s` : result ? undefined : `the judge exited without a result${stderr ? `:\n${cap(stderr.trim())}` : ''}`};
  } finally { rmSync(dir, {recursive: true, force: true}); }
}

export interface Judged {
  validate(): Promise<{ok: boolean; sha: string; text: string; stdout: string; score: number; signature?: string; stats?: {parts: number; ornamentArea: number}}>;
  size(): Promise<{text: string; params: Record<string, number>; ok: boolean}>;
  suggest(): Promise<{text: string; suggestions: {text: string}[]}>;
  render(o: {shade?: string; view?: string; explode?: number}): Promise<{ok: boolean; path?: string; error?: string}>;
  finalize(summary?: string, relaxed?: string[]): Promise<{ok: boolean; error?: string; files?: string[]}>;
}

/** A record with the brief it is judged against. */
export function judged(rec: FlatRecord, brief: Brief): Judged {
  const record = async (): Promise<{log: BuildLog; stdout: string} | {error: string; stdout: string}> => {
    const r = await runBuilder<{log?: unknown}>(rec.buildPath, {op: 'record', brief, overrides: rec.params()});
    if (!r.result?.log) return {error: r.error ?? 'the builder returned no log', stdout: r.stdout};
    try { return {log: parseLog(r.result.log), stdout: r.stdout}; } catch (e) { return {error: `the builder's log is not valid: ${e instanceof Error ? e.message : String(e)}`, stdout: r.stdout}; }
  };
  /** Judge a log: the log and the brief go to a fresh folder this process alone writes. */
  const judge = async <T>(cmd: string, log: BuildLog, extra: object = {}) => {
    const dir = mkdtempSync(join(tmpdir(), 'stools-case-'));
    try {
      writeFileSync(join(dir, 'log.json'), JSON.stringify(log));
      writeFileSync(join(dir, 'brief.json'), JSON.stringify(brief));
      return await inJudge<T>(cmd, {logPath: join(dir, 'log.json'), briefPath: join(dir, 'brief.json'), overrides: rec.params(), ...extra});
    } finally { rmSync(dir, {recursive: true, force: true}); }
  };
  const failed = (sha: string, text: string, stdout = '') => ({ok: false, sha, text, stdout, score: 0});

  const self: Judged = {
    async validate() {
      const sha = rec.sha, b = await record();
      if ('error' in b) { rec.update({validatedSha: sha, validatedOk: false, status: 'error'}); return failed(sha, `NOT VALID: ${b.error}`, b.stdout); }
      const {result, error} = await judge<ValidateResult>('validate', b.log);
      if (!result) { rec.update({validatedSha: sha, validatedOk: false, status: 'error'}); return failed(sha, `validate could not run: ${error}`, b.stdout); }
      rec.snapshot(rec.readBuild(), {params: rec.params(), report: result.report});
      rec.update({validatedSha: sha, validatedOk: result.ok, status: result.report.buildError ? 'error' : result.ok ? 'valid' : 'invalid'});
      return {ok: result.ok, sha, text: result.text, stdout: b.stdout, score: Number.isFinite(result.report.score) ? result.report.score : 10, signature: result.signature, stats: result.stats};
    },
    async size() {
      // The builder proposes numbers; they only count once the judge has validated them.
      const r = await runBuilder<{overrides?: Record<string, number>; log?: string[]; error?: string}>(rec.buildPath, {op: 'size', brief, overrides: rec.params()});
      if (!r.result?.overrides) return {ok: false, params: rec.params(), text: `size could not run: ${r.result?.error ?? r.error}`};
      const params = Object.fromEntries(Object.entries(r.result.overrides).filter(([, v]) => Number.isFinite(v)));
      rec.writeParams(params);
      const v = await self.validate();
      return {ok: v.ok, params, text: `${(r.result.log ?? []).join('\n')}\n\n${v.text}`};
    },
    async suggest() {
      const r = await runBuilder<{suggestions?: {text: string}[]; error?: string}>(rec.buildPath, {op: 'suggest', brief, overrides: rec.params()});
      const s = (r.result?.suggestions ?? []).map(x => ({text: String(x.text).slice(0, 600)})).slice(0, 6);
      return {suggestions: s, text: r.result?.suggestions ? (s.length ? s.map(x => `- ${x.text}`).join('\n') : 'No suggestions: it passes, or no change to the declared numbers improves the worst margin. Change the design itself.') : `suggest could not run: ${r.result?.error ?? r.error}`};
    },
    async render(o) {
      const b = await record();
      if ('error' in b) return {ok: false, error: b.error};
      const path = rec.nextRender(), {result, error} = await judge<{ok: boolean; error?: string}>('render', b.log, {shade: o.shade, view: o.view, explode: o.explode, outPath: path});
      return result?.ok ? {ok: true, path} : {ok: false, error: result?.error ?? error};
    },
    async finalize(summary, relaxed) {
      const meta = rec.meta();
      if (meta.validatedSha !== rec.sha) return {ok: false, error: 'build.mjs or params.json changed since they last validated; validate again (and get VALID) before finalizing'};
      if (!meta.validatedOk) return {ok: false, error: 'the current design did not pass validation; fix it and validate until VALID before finalizing'};
      const b = await record();
      if ('error' in b) return {ok: false, error: b.error};
      const {result, error} = await judge<{ok: boolean; error?: string; files?: string[]}>('finalize', b.log, {outDir: rec.outDir, summary, relaxed});
      if (!result?.ok) return {ok: false, error: result?.error ?? error};
      rec.update({finalized: true});
      return result;
    },
  };
  return self;
}
