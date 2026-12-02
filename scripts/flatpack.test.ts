// The stool harness through its child-process runner, on run records in a temporary folder.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {GOLDEN} from '../src/flatpack/brief.js';
import {createRecord, REPO} from './flatpack/record.js';
import {judged} from './flatpack/run.js';

const fixture = (n: string) => readFileSync(join(REPO, 'scripts/flatpack/fixtures', `${n}.mjs`), 'utf8');

test('stool harness: validate, size, finalize; an edit after validation is refused', async () => {
  const root = mkdtempSync(join(tmpdir(), 'flatpack-'));
  try {
    const rec = createRecord({brief: GOLDEN.artDecoLaser, source: fixture('pedestal'), dir: join(root, 'run')}), j = judged(rec, rec.brief());
    const v1 = await j.validate();
    assert.equal(v1.ok, false, 'the default pedestal does not nest');
    const f1 = await j.finalize();
    assert.equal(f1.ok, false);
    const s = await j.size();
    assert.equal(s.ok, true, s.text);
    assert.ok(s.params.base < 300);
    const v2 = await j.validate();
    assert.equal(v2.ok, true);
    // Edit the design after it validated: finalize must refuse until it validates again.
    rec.writeBuild(rec.readBuild() + '\n// an edit\n');
    const f2 = await j.finalize();
    assert.equal(f2.ok, false);
    assert.match(f2.error ?? '', /changed since/);
    await j.validate();
    const f3 = await j.finalize();
    assert.equal(f3.ok, true, JSON.stringify(f3));
    for (const f of ['render-clay.png', 'render-plywood.png', 'exploded.png', 'model.obj', 'cut-sheet.svg', 'cut-sheet.dxf', 'assembly.html', 'report.md', 'design.json']) assert.ok(existsSync(join(rec.outDir, f)), f);
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});

test('stool harness: an error in a design file points at its line', async () => {
  const root = mkdtempSync(join(tmpdir(), 'flatpack-'));
  try {
    const rec = createRecord({brief: GOLDEN.artDecoLaser, source: fixture('broken'), dir: join(root, 'run')});
    const v = await judged(rec, rec.brief()).validate();
    assert.equal(v.ok, false);
    assert.match(v.text, /notDefined/);
    assert.match(v.text, /line 6/);
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});
