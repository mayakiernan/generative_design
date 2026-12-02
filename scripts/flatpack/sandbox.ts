// Runs the builder (builder.ts) in a sandbox: bundled once with esbuild, then started with Node's permission model
// (no environment variables, reads limited to the bundle, the one design file and the geometry kernel, no writes,
// no child processes or workers) and a timeout. Its answer is the last result line it prints; the design file's own
// console output comes back separately, capped.
import {spawn, spawnSync} from 'node:child_process';
import {mkdtempSync, realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {build} from 'esbuild';
import {REPO} from './record.js';

const MARK = '@@STOOLS-BUILDER-RESULT@@';
let bundled: Promise<string> | null = null;

/** The builder as one file, made once per process. */
export function builderBundle(): Promise<string> {
  return (bundled ??= (async () => {
    const out = join(mkdtempSync(join(tmpdir(), 'stools-builder-')), 'builder.mjs');
    await build({
      entryPoints: [join(REPO, 'scripts/flatpack/builder.ts')], outfile: out, bundle: true, platform: 'node', format: 'esm', target: 'node22',
      banner: {js: "import {createRequire as __createRequire} from 'node:module'; const require = __createRequire(import.meta.url);"},
      logLevel: 'error',
    });
    return realpathSync(out);
  })());
}

export const kernelWasm = () => realpathSync(join(REPO, 'node_modules/manifold-3d/manifold.wasm'));

let flag: string | null | undefined;
/** The permission-model flag this Node accepts (--permission on newer releases), or null when it has none. */
export function permissionFlag(): string | null {
  if (flag !== undefined) return flag;
  for (const f of ['--permission', '--experimental-permission']) {
    if (spawnSync(process.execPath, [f, '--disable-warning=ExperimentalWarning', '-e', '0'], {stdio: 'ignore', env: {PATH: '/usr/bin:/bin'}}).status === 0) return (flag = f);
  }
  return (flag = null);
}

const cap = (s: string, n = 4000) => (s.length > n ? `${s.slice(0, n)}\n…[truncated]` : s);

export async function runBuilder<T>(designPath: string, input: object, timeoutMs = 180_000): Promise<{result: T | null; stdout: string; error?: string}> {
  const perm = permissionFlag();
  // Fail closed: without a permission model the builder would run design code with the user's full access.
  if (!perm) return {result: null, stdout: '', error: `this Node (${process.version}) has no permission model (--permission or --experimental-permission); design files are not run without it`};
  const bundle = await builderBundle(), wasm = kernelWasm(), design = realpathSync(designPath);
  const args = [perm, '--disable-warning=ExperimentalWarning', `--allow-fs-read=${bundle}`, `--allow-fs-read=${wasm}`, `--allow-fs-read=${design}`, bundle, wasm, design];
  const child = spawn(process.execPath, args, {cwd: tmpdir(), env: {PATH: '/usr/bin:/bin'}, stdio: ['pipe', 'pipe', 'pipe']});
  let stdout = '', stderr = '';
  child.stdout.on('data', d => { stdout += d; });
  child.stderr.on('data', d => { stderr += d; });
  child.stdin.end(JSON.stringify(input));
  const timedOut = await new Promise<boolean>(done => {
    const timer = setTimeout(() => { child.kill('SIGKILL'); done(true); }, timeoutMs);
    child.on('close', () => { clearTimeout(timer); done(false); });
  });
  const at = stdout.lastIndexOf(MARK);
  let result: T | null = null;
  if (at >= 0) { try { result = JSON.parse(stdout.slice(at + MARK.length).split('\n')[0]); } catch { result = null; } }
  const own = (at >= 0 ? stdout.slice(0, at) : stdout).trim();
  const error = timedOut ? `build.mjs ran for more than ${timeoutMs / 1000} s and was stopped (an endless loop?)` : result ? undefined : `the builder exited without a result${stderr ? `:\n${cap(stderr.trim())}` : ''}`;
  return {result, stdout: cap(own), error};
}
