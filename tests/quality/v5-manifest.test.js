// P6 slice 7 (ADR-P6-07): the V5 regression manifest gate.
// The first test is the gate itself, on the real repo: every V5 script and every global group has an entry, every
// mapped entry names a real test file that references the script and a marker that is an exact substring of a real
// test title, the unmapped count matches the committed baseline, and the minimum mapped set is present and mapped.
// The rest prove each refusal on a mutated copy of the real manifest, so the gate cannot pass by not looking.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  validate, checkRuntime, declarationOwners, MINIMUM_MAPPED, MANIFEST_VERSION,
} from '../../packages/quality/v5-manifest.js';
import { loadRepo } from '../../scripts/v5-manifest-repo.mjs';

const repo = loadRepo(process.cwd());
const clone = (m) => JSON.parse(JSON.stringify(m));
const codes = (problems) => problems.map((p) => p.code);
const run = (manifest, extra = {}) => validate({ ...repo, manifest, ...extra });

test('V5 regression manifest: the real repo passes the gate and the real numbers are reported', () => {
  const res = run(repo.manifest);
  assert.deepEqual(res.problems.map((p) => `${p.code}: ${p.detail}`), [], 'the committed manifest must pass');
  assert.equal(res.stats.scripts, repo.scripts.length);
  assert.equal(res.stats.globals, repo.globals.length);
  assert.ok(res.stats.mapped > 0, 'at least one script is mapped');
  assert.equal(res.stats.mapped + res.stats.unmapped, res.stats.scripts);
  assert.equal(res.stats.globalsMapped + res.stats.globalsUnmapped, res.stats.globals);
  // the baseline is the current count, in both directions: it cannot grow and a stale one fails
  assert.equal(repo.manifest.baseline.unmappedScripts, res.stats.unmapped);
  assert.equal(repo.manifest.baseline.unmappedGlobals, res.stats.globalsUnmapped);
  for (const need of MINIMUM_MAPPED) {
    const e = repo.manifest.minimum.find((x) => x.id === need.id);
    assert.ok(e && !e.unmapped && e.test, `minimum set entry ${need.id} must be mapped`);
  }
  console.log(`V5 manifest: ${res.stats.mapped} of ${res.stats.scripts} scripts mapped, ${res.stats.unmapped} unmapped; ${res.stats.globalsMapped} of ${res.stats.globals} global groups mapped, ${res.stats.globalsUnmapped} unmapped; ${res.stats.minimum} minimum-set entries`);
});

test('V5 manifest: a V5 script with no entry fails the gate (missing entry, not only a broken one)', () => {
  const m = clone(repo.manifest);
  const dropped = m.scripts.pop();
  const res = run(m);
  assert.ok(codes(res.problems).includes('SCRIPT_MISSING_ENTRY'), 'a dropped entry must fail');
  assert.ok(res.problems.some((p) => p.detail === dropped.script));
});

test('V5 manifest: an entry for a script that no longer exists is stale and fails', () => {
  const m = clone(repo.manifest);
  m.scripts.push({ script: 'app99.js', unmapped: { owner: 'app99.js', reason: 'gone' } });
  assert.ok(codes(run(m).problems).includes('SCRIPT_STALE_ENTRY'));
});

test('V5 manifest: a mapped marker that no test title contains fails (a removed characterization test)', () => {
  const m = clone(repo.manifest);
  const e = m.scripts.find((x) => x.test);
  e.test = 'a title that no test ever registered';
  const res = run(m);
  assert.ok(codes(res.problems).includes('MARKER_UNRESOLVED'));
});

test('V5 manifest: a marker taken from another test file fails even when the title exists', () => {
  const m = clone(repo.manifest);
  const e = m.scripts.find((x) => x.test && x.file !== 'tests/characterization/core-contracts.test.js');
  e.test = 'bus: creates Forge namespace with version and contracts';
  const res = run(m);
  assert.ok(codes(res.problems).includes('MARKER_NOT_IN_FILE'), 'the marker must be a title in the named file');
});

test('V5 manifest: a test file that does not reference the script cannot carry its marker', () => {
  const m = clone(repo.manifest);
  const e = m.scripts.find((x) => x.test);
  e.file = 'tests/quality/v5-manifest.test.js';
  assert.ok(codes(run(m).problems).includes('TEST_FILE_NO_REFERENCE'));
});

test('V5 manifest: a mapped owner that is not a file in the repo fails', () => {
  const m = clone(repo.manifest);
  const e = m.scripts.find((x) => x.test);
  e.owner = 'core/not-a-real-file.js';
  assert.ok(codes(run(m).problems).includes('OWNER_MISSING'));
});

test('V5 manifest: an unmapped entry needs an owner and a reason, and may not claim a marker', () => {
  const m = clone(repo.manifest);
  const e = m.scripts.find((x) => x.unmapped);
  e.unmapped = { owner: 'app2.js' };
  assert.ok(codes(run(m).problems).includes('UNMAPPED_NO_REASON'));
  const m2 = clone(repo.manifest);
  const e2 = m2.scripts.find((x) => x.unmapped);
  e2.test = 'state: setFiles sanitizes and emits files:changed';
  assert.ok(codes(run(m2).problems).includes('UNMAPPED_WITH_TEST'));
});

test('V5 manifest: the unmapped baseline caps growth and a stale baseline fails', () => {
  const m = clone(repo.manifest);
  const e = m.scripts.find((x) => x.test);
  delete e.test; delete e.file; e.unmapped = { owner: e.script, reason: 'deliberately unmapped' };
  const grew = run(m);
  assert.ok(codes(grew.problems).includes('BASELINE_EXCEEDED'));
  const m2 = clone(repo.manifest);
  m2.baseline.unmappedScripts += 1;
  assert.ok(codes(run(m2).problems).includes('BASELINE_STALE'), 'a baseline above the real count must be lowered');
});

test('V5 manifest: dropping a minimum-set entry or unmapping one fails', () => {
  const m = clone(repo.manifest);
  m.minimum = m.minimum.filter((x) => x.id !== 'app9-gate');
  assert.ok(codes(run(m).problems).includes('MINIMUM_SET_MISSING'));
  const m2 = clone(repo.manifest);
  const e = m2.minimum.find((x) => x.id === 'app13-click');
  delete e.test; e.unmapped = { owner: 'app13.js', reason: 'not now' };
  assert.ok(codes(run(m2).problems).includes('MINIMUM_SET_UNMAPPED'));
});

test('V5 manifest: a global group with no entry fails, and an owner that does not declare it fails', () => {
  const m = clone(repo.manifest);
  const dropped = m.globals.pop();
  const res = run(m);
  assert.ok(codes(res.problems).includes('GLOBAL_MISSING_ENTRY'));
  assert.ok(res.problems.some((p) => p.detail === dropped.global));
  const m2 = clone(repo.manifest);
  const g = m2.globals.find((x) => !x.unmapped);
  g.owner = 'app15.js';
  const res2 = run(m2);
  const wrong = res2.problems.filter((p) => p.code === 'GLOBAL_OWNER_NOT_DECLARED');
  assert.ok(wrong.length >= 1, 'the owner must be a file that really declares the name');
});

test('V5 manifest: a global that is declared in a multi-declarator statement is found', () => {
  const owners = declarationOwners([{ file: 'x.js', text: 'const A=1,MAP_BUDGET=24000,$=Forge.dom.$;\nlet busy=false,ctl=null,autoDepth=0;' }]);
  assert.deepEqual(owners.get('MAP_BUDGET'), ['x.js']);
  assert.deepEqual(owners.get('$'), ['x.js']);
  assert.deepEqual(owners.get('autoDepth'), ['x.js']);
});

test('V5 runtime: a V5 script or a mapped global missing from a built runtime fails', () => {
  const sources = [{ file: 'app.js', text: 'const ARCH_SYS=1;' }, { file: 'app2.js', text: 'const S=1;' }];
  const manifest = { scripts: [{ script: 'app.js' }, { script: 'app2.js' }], globals: [{ global: 'ARCH_SYS', owner: 'app.js' }, { global: 'S', owner: 'app2.js' }] };
  assert.deepEqual(checkRuntime({ manifest, present: new Set(['app.js', 'app2.js']), sources }).problems, []);
  const missingScript = checkRuntime({ manifest, present: new Set(['app.js']), sources });
  assert.deepEqual(codes(missingScript.problems), ['RUNTIME_MISSING_SCRIPT']);
  const missingGlobal = checkRuntime({ manifest, present: new Set(['app.js', 'app2.js']), sources: [{ file: 'app.js', text: 'const ARCH_SYS=1;' }] });
  assert.deepEqual(codes(missingGlobal.problems), ['RUNTIME_MISSING_GLOBAL']);
  assert.equal(manifest.scripts.length, 2);
  assert.equal(MANIFEST_VERSION, 1);
});
