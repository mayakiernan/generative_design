// Parent side: run a harness operation in a child process with a timeout, as BrickWright runs build.py, so a
// runaway or crashing design file cannot take the agent loop down with it.
import {spawn} from 'node:child_process';
import {existsSync, readFileSync, unlinkSync} from 'node:fs';
import {join} from 'node:path';
import {REPO, type FlatRecord} from './record.js';

const WORKER = join(REPO, 'scripts/flatpack/worker.ts');
const cap = (s: string, n = 4000) => (s.length > n ? `${s.slice(0, n)}\n…[truncated]` : s);

export async function inChild<T>(cmd: string, rec: FlatRecord, args: object = {}, timeoutMs = 180_000): Promise<{result: T | null; stdout: string; error?: string}> {
  const resultPath = join(rec.dir, `.result-${process.pid}-${Date.now()}.json`);
  const child = spawn(process.execPath, ['--import', 'tsx', WORKER, cmd, rec.dir, JSON.stringify(args), resultPath], {cwd: REPO, stdio: ['ignore', 'pipe', 'pipe']});
  let stdout = '', stderr = '';
  child.stdout.on('data', d => { stdout += d; });
  child.stderr.on('data', d => { stderr += d; });
  const timedOut = await new Promise<boolean>(done => {
    const timer = setTimeout(() => { child.kill('SIGKILL'); done(true); }, timeoutMs);
    child.on('close', () => { clearTimeout(timer); done(false); });
  });
  let result: T | null = null;
  if (existsSync(resultPath)) { result = JSON.parse(readFileSync(resultPath, 'utf8')); unlinkSync(resultPath); }
  const error = timedOut ? `timed out after ${timeoutMs / 1000} s` : result ? undefined : `the worker exited without a result${stderr ? `:\n${cap(stderr.trim())}` : ''}`;
  return {result, stdout: cap(stdout.trim()), error};
}
