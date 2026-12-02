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
