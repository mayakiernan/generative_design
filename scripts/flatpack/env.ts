// Where the API key comes from for the Stools tools: the shell, else .env.local in this checkout, else .env.local in
// the main checkout (a worktree shares the repository but not its untracked files). Values are never printed.
import {execFileSync} from 'node:child_process';
import {dirname, resolve} from 'node:path';
import {loadEnv} from 'vite';

export function envDirs(root = process.cwd()): string[] {
  const dirs = [root];
  try {
    const common = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], {cwd: root, encoding: 'utf8'}).trim();
    const main = dirname(common);
    if (resolve(main) !== resolve(root)) dirs.push(main);
  } catch { /* not a git checkout */ }
  return dirs;
}

const PREFIXES = ['ANTHROPIC_', 'SITE_', 'RUNPOD_', 'STOOLS_', 'LOCAL_KEY'];

/**
 * ANTHROPIC_, SITE_, RUNPOD_ and STOOLS_ variables: the shell first, then each .env.local found. LOCAL_KEY, when
 * set, is the Anthropic key these tools use (it takes the place of ANTHROPIC_API_KEY).
 */
export function stoolsEnv(mode = 'development', root = process.cwd()): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  for (const d of envDirs(root).reverse()) Object.assign(out, loadEnv(mode, d, PREFIXES));
  const env = {...out, ...Object.fromEntries(Object.entries(process.env).filter(([k]) => PREFIXES.some(p => k.startsWith(p))))};
  return env.LOCAL_KEY ? {...env, ANTHROPIC_API_KEY: env.LOCAL_KEY} : env;
}
