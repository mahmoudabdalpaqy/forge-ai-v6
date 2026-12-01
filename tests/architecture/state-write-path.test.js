// P1: one state write path. Every V5 state write goes through Forge.v6write
// (which uses the gated owned-state handle when the facade is installed and the
// V5 setter otherwise). The only allowed direct references are the setter
// definition in app.js and the documented fallback inside editor-state.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

const ROOTS = ['app.js', 'app2.js', 'app3.js', 'app4.js', 'app5.js', 'app6.js', 'app7.js', 'app8.js', 'app9.js',
  'app10.js', 'app11.js', 'app12.js', 'app13.js', 'app14.js', 'app15.js', 'app16.js',
  'brain', 'core', 'editor', 'tools'];
const SKIP_DIRS = new Set(['node_modules', 'dist', 'vendor', 'packages', 'tests']);

function walk(target, out = []) {
  const st = statSync(target);
  if (st.isFile()) { if (target.endsWith('.js')) out.push(target); return out; }
  for (const entry of readdirSync(target)) {
    if (SKIP_DIRS.has(entry)) continue;
    walk(path.join(target, entry), out);
  }
  return out;
}

const files = ROOTS.flatMap((r) => walk(r));
const WRITE_RE = /Forge\.state\.(?:set(?:Files|Hist|Mem|Busy)|replaceFiles)\s*\(/g;
const ALLOWED = new Set(['app.js', path.join('editor', 'editor-state.js')]);

test('every V5 state write goes through Forge.v6write (or the documented definition/fallback)', () => {
  const offenders = [];
  for (const file of files) {
    if (ALLOWED.has(file)) continue;
    const src = readFileSync(file, 'utf8');
    for (const m of src.matchAll(WRITE_RE)) offenders.push(`${file}:${src.slice(0, m.index).split('\n').length}`);
  }
  assert.deepEqual(offenders, [], `direct state writes outside the shim: ${offenders.join(', ')}`);
});

test('the migrated call sites use the shim with a declared owner', () => {
  const allowedOwners = ['runtime', 'memory', 'patches', 'brain', 'editor', 'history', 'ui'];
  const owners = new Set();
  let sites = 0;
  for (const file of files) {
    const src = readFileSync(file, 'utf8');
    for (const m of src.matchAll(/Forge\.v6write\(\s*'([a-z]+)'/g)) { owners.add(m[1]); sites += 1; }
  }
  assert.equal(sites >= 10, true, `expected at least 10 migrated write sites, found ${sites}`);
  for (const owner of owners) assert.equal(allowedOwners.includes(owner), true, `undeclared owner in a call site: ${owner}`);
});
