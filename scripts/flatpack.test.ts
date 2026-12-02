// The stool harness through its child-process runner, on run records in a temporary folder.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {GOLDEN} from '../src/flatpack/brief.js';
import {createRecord, REPO} from './flatpack/record.js';
import {inChild} from './flatpack/run.js';

const fixture = (n: string) => readFileSync(join(REPO, 'scripts/flatpack/fixtures', `${n}.mjs`), 'utf8');

test('stool harness: validate, size, finalize; an edit after validation is refused', async () => {
  const root = mkdtempSync(join(tmpdir(), 'flatpack-'));
  try {
    const rec = createRecord({brief: GOLDEN.artDecoLaser, source: fixture('pedestal'), dir: join(root, 'run')});
    const v1 = await inChild<{ok: boolean; text: string}>('validate', rec);
    assert.ok(v1.result, v1.error);
    assert.equal(v1.result!.ok, false, 'the default pedestal does not nest');
    const f1 = await inChild<{ok: boolean; error?: string}>('finalize', rec);
    assert.equal(f1.result!.ok, false);
    const s = await inChild<{ok: boolean; params: Record<string, number>}>('size', rec);
    assert.equal(s.result!.ok, true);
    assert.ok(s.result!.params.base < 300);
    const v2 = await inChild<{ok: boolean}>('validate', rec);
    assert.equal(v2.result!.ok, true);
    // Edit the design after it validated: finalize must refuse until it validates again.
    rec.writeBuild(rec.readBuild() + '\n// an edit\n');
    const f2 = await inChild<{ok: boolean; error?: string}>('finalize', rec);
    assert.equal(f2.result!.ok, false);
    assert.match(f2.result!.error ?? '', /changed since/);
    await inChild('validate', rec);
    const f3 = await inChild<{ok: boolean; files?: string[]}>('finalize', rec);
    assert.equal(f3.result!.ok, true, JSON.stringify(f3));
    for (const f of ['render-clay.png', 'render-plywood.png', 'exploded.png', 'model.obj', 'cut-sheet.svg', 'cut-sheet.dxf', 'assembly.html', 'report.md', 'design.json']) assert.ok(existsSync(join(rec.outDir, f)), f);
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});

test('stool harness: an error in a design file points at its line', async () => {
  const root = mkdtempSync(join(tmpdir(), 'flatpack-'));
  try {
    const rec = createRecord({brief: GOLDEN.artDecoLaser, source: fixture('broken'), dir: join(root, 'run')});
    const v = await inChild<{ok: boolean; text: string}>('validate', rec);
    assert.equal(v.result!.ok, false);
    assert.match(v.result!.text, /notDefined/);
    assert.match(v.result!.text, /line 6/);
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});
