// Stool run records: one directory per design under flatpack-runs/ (never results/, which the comparison page
// bundles): the brief, the design file, the harness's numbers (params.json), metadata, every validated snapshot,
// renders and the finished outputs.
import {createHash} from 'node:crypto';
import {existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync} from 'node:fs';
import {dirname, isAbsolute, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseBrief, type Brief, type BriefInput} from '../../src/flatpack/brief.js';

export const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const RUNS_DIR = join(REPO, 'flatpack-runs');

export interface Meta {
  id: string;
  title: string;
  created: string;
  status: 'new' | 'valid' | 'invalid' | 'error';
  /** sha256 of build.mjs + params.json when they last validated, and whether that passed. */
  validatedSha?: string;
  validatedOk?: boolean;
  finalized?: boolean;
  from?: string;
}

export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const slugOf = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'stool';
const stamp = () => new Date().toISOString().slice(0, 19).replace(/:/g, '-');

export class FlatRecord {
  constructor(readonly dir: string) {}
  get id() { return this.dir.split('/').pop()!; }
  get buildPath() { return join(this.dir, 'build.mjs'); }
  get outDir() { return join(this.dir, 'out'); }
  readBuild() { return readFileSync(this.buildPath, 'utf8'); }
  writeBuild(src: string) { writeFileSync(this.buildPath, src); }
  brief(): Brief { return parseBrief(JSON.parse(readFileSync(join(this.dir, 'brief.json'), 'utf8'))); }
  params(): Record<string, number> { const p = join(this.dir, 'params.json'); return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : {}; }
  writeParams(p: Record<string, number>) { writeFileSync(join(this.dir, 'params.json'), JSON.stringify(Object.fromEntries(Object.entries(p).sort()), null, 2) + '\n'); }
  /** What a validation vouches for: the design file and the harness's numbers together. */
  get sha() { return sha256(this.readBuild() + '\n' + JSON.stringify(Object.entries(this.params()).sort())); }
  meta(): Meta { return JSON.parse(readFileSync(join(this.dir, 'meta.json'), 'utf8')); }
  update(patch: Partial<Meta>) { writeFileSync(join(this.dir, 'meta.json'), JSON.stringify({...this.meta(), ...patch}, null, 2) + '\n'); }
  private next(sub: string, ext: string) {
    const d = join(this.dir, sub);
    mkdirSync(d, {recursive: true});
    const n = readdirSync(d).filter(f => f.endsWith(ext)).length + 1;
    return join(d, `${String(n).padStart(3, '0')}${ext}`);
  }
  snapshot(source: string, report: object) {
    const p = this.next('snapshots', '.mjs');
    writeFileSync(p, source);
    writeFileSync(p.replace(/\.mjs$/, '.json'), JSON.stringify(report, null, 2) + '\n');
  }
  nextRender() { return this.next('renders', '.png'); }
}

export function createRecord(o: {brief: BriefInput; source: string; title?: string; from?: string; dir?: string}): FlatRecord {
  const brief = parseBrief(o.brief), title = o.title ?? brief.title;
  const dir = o.dir ?? join(RUNS_DIR, `${stamp()}-${slugOf(title)}`);
  mkdirSync(dir, {recursive: true});
  writeFileSync(join(dir, 'brief.json'), JSON.stringify(brief, null, 2) + '\n');
  writeFileSync(join(dir, 'build.mjs'), o.source);
  writeFileSync(join(dir, 'params.json'), '{}\n');
  const meta: Meta = {id: dir.split('/').pop()!, title, created: new Date().toISOString(), status: 'new', from: o.from};
  writeFileSync(join(dir, 'meta.json'), JSON.stringify(meta, null, 2) + '\n');
  return new FlatRecord(dir);
}

export function findRecord(ref: string): FlatRecord {
  const dir = isAbsolute(ref) ? ref : existsSync(join(RUNS_DIR, ref)) ? join(RUNS_DIR, ref) : resolve(ref);
  if (!existsSync(join(dir, 'meta.json'))) throw new Error(`no stool run at ${ref}`);
  return new FlatRecord(dir);
}

export function listRecords(): Meta[] {
  if (!existsSync(RUNS_DIR)) return [];
  return readdirSync(RUNS_DIR).filter(d => existsSync(join(RUNS_DIR, d, 'meta.json'))).sort().map(d => new FlatRecord(join(RUNS_DIR, d)).meta());
}
