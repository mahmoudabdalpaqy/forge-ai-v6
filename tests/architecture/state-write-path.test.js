// P1: one setter-mediated state write path, plus a documented baseline of the
// direct property writes that are still ungated.
//
// This is a CONVENTION CHECK, not a proof. scripts/state-write-scan.mjs sees
// property writes, setter calls, whole-namespace aliasing and bracket access in
// the V5 sources; it cannot see a dynamic access built from strings at runtime.
// Any NEW write-shaped reference fails the suite. A FIXED one also fails, so the
// baseline and docs/IMPLEMENTATION_STATUS.md are updated in the same commit.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { scan } from '../../scripts/state-write-scan.mjs';

const baseline = new Map();
for (const line of readFileSync('tests/architecture/state-write-path.baseline.txt', 'utf8').split('\n').filter(Boolean)) {
  const parts = line.split('|');
  const count = Number(parts.pop());
  baseline.set(parts.join('|'), count);
}

const current = new Map();
for (const entry of scan()) {
  const key = `${entry.file}|${entry.kind}|${entry.target}`;
  current.set(key, (current.get(key) || 0) + 1);
}

test('no new direct state writes outside the documented baseline', () => {
  const added = [];
  for (const [key, count] of current) {
    const allowed = baseline.get(key) || 0;
    if (count > allowed) added.push(`${key} (now ${count}, baseline ${allowed})`);
  }
  assert.deepEqual(added, [], `new direct state writes: ${added.join(', ')} - use Forge.v6write(owner, method, value, reason), or add a baseline entry WITH an owner and migration step in docs/IMPLEMENTATION_STATUS.md`);
});

test('the baseline has no stale entries (a fixed write must update the docs)', () => {
  const stale = [];
  for (const [key, count] of baseline) {
    if ((current.get(key) || 0) !== count) stale.push(`${key} (baseline ${count}, now ${current.get(key) || 0})`);
  }
  assert.deepEqual(stale, [], `stale baseline entries: ${stale.join(', ')} - update the baseline and the docs table together`);
});

test('the migrated call sites use the shim with a declared owner', () => {
  // Every owner named here is a row in the loader's ownership table; the P1
  // follow-through added the last three when queue, checkpoints and the IDE store
  // moved onto the shim.
  const allowedOwners = ['runtime', 'memory', 'patches', 'brain', 'editor', 'history', 'ui', 'queue', 'checkpoints', 'ide'];
  const owners = new Set();
  let sites = 0;
  for (const entry of scan()) {
    if (entry.kind !== 'setter') continue;
    if (entry.file === 'app.js' || entry.file === 'editor/editor-state.js') continue;
    sites += 1;
  }
  const src = readFileSync('app2.js', 'utf8') + readFileSync('app3.js', 'utf8') + readFileSync('app4.js', 'utf8')
    + readFileSync('app6.js', 'utf8') + readFileSync('app9.js', 'utf8') + readFileSync('brain/brains-ui.js', 'utf8')
    + readFileSync('brain/brain-manager.js', 'utf8');
  for (const m of src.matchAll(/Forge\.v6write\(\s*'([a-z]+)'/g)) owners.add(m[1]);
  const migrated = [...src.matchAll(/Forge\.v6write\(/g)].length;
  assert.equal(migrated >= 10, true, `expected at least 10 migrated write sites, found ${migrated}`);
  assert.equal(sites, 0, 'setter calls remain outside the definition/fallback files');
  for (const owner of owners) assert.equal(allowedOwners.includes(owner), true, `undeclared owner in a call site: ${owner}`);
});
