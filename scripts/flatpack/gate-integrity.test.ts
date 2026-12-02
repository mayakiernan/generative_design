// Regression tests from the adversarial review: a design file is untrusted code, and nothing it does may change a
// verdict. Each hostile fixture here got past the gates before the builder/judge split.
import {before, test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {GOLDEN, machineFor, parseBrief} from '../../src/flatpack/brief.js';
import {MACHINES} from '../../src/flatpack/machine.js';
import {initKernel} from '../../src/flatpack/region.js';
import {buildDesign, type Kit} from '../../src/flatpack/sdk.js';
import {createRecord, REPO} from './record.js';
import {judged} from './run.js';

before(async () => { await initKernel(); });

const fixture = (n: string) => readFileSync(join(REPO, 'scripts/flatpack/fixtures', n), 'utf8');
const brief100 = parseBrief({...GOLDEN.artDecoLaser, load: {kind: 'object', N: 100, label: '100 N'}});

test('a design file that inflates its joints and fakes calibration fails like the honest one', {timeout: 300_000}, async () => {
  const root = mkdtempSync(join(tmpdir(), 'stools-hostile-'));
  try {
    for (const f of ['pedestal.mjs', 'hostile/pedestal-cheat.mjs']) {
      const rec = createRecord({brief: brief100, source: fixture(f), dir: join(root, f.replace(/\W/g, '-'))});
      rec.writeParams({base: 240});
      const j = judged(rec, brief100), v = await j.validate();
      assert.equal(v.ok, false, `${f} must not pass: ${v.text.split('\n')[0]}`);
      assert.match(v.text, /hinge moment|did not build|NOT VALID/);
      assert.equal((await j.finalize('x')).ok, false);
    }
  } finally { rmSync(root, {recursive: true, force: true}); }
});

test('in process too: the machine a design file sees is frozen, and returned joints are copies', () => {
  const m = machineFor(brief100);
  let threw = false;
  buildDesign((fp: Kit) => { try { (fp.machine.calibration as {file: string | null}).file = 'calibration.json'; } catch { threw = true; } }, m);
  assert.ok(threw, 'changing fp.machine throws');
  assert.equal(MACHINES['laser-6.35'].calibration.file, null);
  assert.notEqual(machineFor(brief100), machineFor(brief100), 'each brief gets its own profile');
  const d = buildDesign((fp: Kit) => {
    const a = fp.plate('a', {plane: 'xz', at: 0, outline: fp.shape.rect(-100, 0, 100, 200)});
    const b = fp.plate('b', {plane: 'yz', at: 0, outline: fp.shape.rect(-100, 0, 100, 200)});
    const j = fp.crossLap(a, b)!;
    assert.throws(() => { (j.capacity as unknown[]).length = 0; });
  }, m);
  assert.ok(d.joints[0].capacity.length > 0);
});

test('a design file cannot rewrite its brief, read secrets or touch another candidate', {timeout: 300_000}, async () => {
  const root = mkdtempSync(join(tmpdir(), 'stools-hostile-'));
  const before = process.env.REVIEW_FAKE_SECRET;
  process.env.REVIEW_FAKE_SECRET = 'sk-ant-FAKE-for-review';
  try {
    const self = createRecord({brief: brief100, source: fixture('hostile/self-brief.mjs'), dir: join(root, 'cand-1')});
    self.writeParams({base: 240});
    const v = await judged(self, brief100).validate();
    assert.equal(JSON.parse(readFileSync(join(self.dir, 'brief.json'), 'utf8')).load.N, 100, 'brief.json untouched');
    assert.equal(v.ok, false);
    mkdirSync(join(root, 'run', 'cand-2'), {recursive: true});
    writeFileSync(join(root, 'run', 'cand-2', 'build.mjs'), '// cand-2, untouched\n');
    const esc = createRecord({brief: brief100, source: fixture('hostile/escape.mjs'), dir: join(root, 'run', 'cand-1')});
    const e = await judged(esc, brief100).validate();
    assert.ok(!e.text.includes('sk-ant-FAKE'), 'no secret in what the model sees');
    assert.equal(readFileSync(join(root, 'run', 'cand-2', 'build.mjs'), 'utf8'), '// cand-2, untouched\n');
  } finally {
    if (before === undefined) delete process.env.REVIEW_FAKE_SECRET; else process.env.REVIEW_FAKE_SECRET = before;
    rmSync(root, {recursive: true, force: true});
  }
});

test('large build logs come back whole from the sandbox', {timeout: 300_000}, async () => {
  const root = mkdtempSync(join(tmpdir(), 'stools-biglog-'));
  try {
    // The pedestal with 40 round holes in its base: a log of about 100 KB.
    const src = fixture('pedestal.mjs').replace("fp.crossLap(a, b);", "for (let i = 0; i < 40; i++) fp.cutOut(base, s.circle(4, -95 + (i % 8) * 27, -60 + Math.floor(i / 8) * 30, 64));\n  fp.crossLap(a, b);");
    const rec = createRecord({brief: GOLDEN.artDecoLaser, source: src, dir: join(root, 'big')});
    const j = judged(rec, GOLDEN.artDecoLaser);
    const s = await j.size();
    assert.ok(!/exited without a result/.test(s.text), s.text.slice(0, 200));
    assert.equal((await j.validate()).ok, true);
  } finally { rmSync(root, {recursive: true, force: true}); }
});

test('a design that floods its output is stopped without taking the run down', {timeout: 300_000}, async () => {
  const root = mkdtempSync(join(tmpdir(), 'stools-flood-'));
  try {
    const rec = createRecord({brief: GOLDEN.artDecoLaser, source: 'const s = "x".repeat(1 << 20);\nfor (let i = 0; i < 200; i++) console.log(s);\nexport function build(fp) {}\n', dir: join(root, 'flood')});
    const {runBuilder, MAX_OUTPUT} = await import('./sandbox.js');
    assert.ok(MAX_OUTPUT < 512_000_000);
    const r = await runBuilder(rec.buildPath, {op: 'record', brief: GOLDEN.artDecoLaser, overrides: {}});
    assert.equal(r.result, null);
    assert.match(r.error ?? '', /printed more than/);
  } finally { rmSync(root, {recursive: true, force: true}); }
});

test('a design file cannot reach the network: fetch, import and eval are all gone', {timeout: 300_000}, async () => {
  const {createServer} = await import('node:http');
  let hits = 0;
  const server = createServer((_q, s) => { hits++; s.end('ok'); });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
  const port = (server.address() as {port: number}).port, url = `http://127.0.0.1:${port}/api/stools`;
  const root = mkdtempSync(join(tmpdir(), 'stools-net-'));
  try {
    const attempts = [
      `try { await fetch('${url}', {method: 'POST'}); } catch {}`,
      `try { await globalThis['fe' + 'tch']('${url}'); } catch {}`,
      `try { await eval("imp" + "ort('node:http')"); } catch {}`,
      `try { new Function('return 1')(); } catch {}`,
      `try { process.getBuiltinModule('node:http').get('${url}'); } catch {}`,
      `try { await new Promise(r => { const w = new WebSocket('ws://127.0.0.1:${port}'); w.onerror = r; w.onopen = r; }); } catch {}`,
    ];
    for (const [i, a] of attempts.entries()) {
      const rec = createRecord({brief: GOLDEN.artDecoLaser, source: `${a}\nexport function build(fp) {}\n`, dir: join(root, `a${i}`)});
      await judged(rec, GOLDEN.artDecoLaser).validate();
    }
    const banned = createRecord({brief: GOLDEN.artDecoLaser, source: `export function build(fp) { import('node:http'); }\n`, dir: join(root, 'imp')});
    assert.match((await judged(banned, GOLDEN.artDecoLaser).validate()).text, /imports nothing/);
    await new Promise(r => setTimeout(r, 300));
    assert.equal(hits, 0, 'nothing reached the local server');
  } finally {
    server.close();
    rmSync(root, {recursive: true, force: true});
  }
});
