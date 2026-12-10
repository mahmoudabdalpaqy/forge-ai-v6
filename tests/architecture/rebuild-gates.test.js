// tests/architecture/rebuild-gates.test.js
// The rebuild job is the only thing that ever writes the generated bundles, and a push made with its token does not trigger
// ci.yml. So the tree it commits is a head nobody else will test: the checks have to run HERE, on the tree about to be committed,
// and they have to include the browser control. This is a static test on purpose - a workflow is not runnable from a unit test, and
// the failure this pins (a commit that lands before, or without, the checks) is visible in the file's own order.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '../..');
const WF = path.join(ROOT, '.github/workflows/rebuild-bundles.yml');
const text = fs.readFileSync(WF, 'utf8');
const at = (needle) => {
  const i = text.indexOf(needle);
  assert.ok(i >= 0, `the rebuild workflow no longer contains: ${needle}`);
  return i;
};

test('the rebuild job installs Chrome and refuses to continue without it', () => {
  const install = at('install Chrome for the browser control');
  const gate = at('Chrome must be there, or the control cannot run');
  const rebuild = at('Rebuild, check and push, retrying if the branch moved');
  assert.ok(install < gate && gate < rebuild, 'Chrome is installed and checked BEFORE the tree is built and committed');
  assert.match(text, /command -v google-chrome-stable/, 'the gate looks for the binary rather than assuming the install worked');
});

test('every check runs before anything is committed, and a failing check commits nothing', () => {
  const commit = at('git commit -m');
  for (const check of ['run_check syntax', 'run_check lint', 'run_check dist', 'run_check v5']) {
    assert.ok(at(check) < commit, `${check} runs before the commit`);
  }
  assert.ok(at('node --test --test-reporter=tap "$d/**/*.test.js"') < commit, 'the suite runs per directory before the commit');
  const failLine = at('a check failed, nothing is committed');
  assert.ok(failLine < commit, 'the failing-check exit is before the commit, not after it');
  assert.match(text.slice(failLine, commit), /exit 1/, 'and it leaves the job instead of carrying on to the commit');
});

test('the browser control must have run, not skipped, before the tree is committed', () => {
  const commit = at('git commit -m');
  const gate = at('REBUILD_GAME_CONTROL FAIL: the browser control is not in the run this job is about to commit');
  const skipGate = at('REBUILD_GAME_CONTROL FAIL: the browser control skipped');
  assert.ok(gate < commit && skipGate < commit, 'the control gate runs before the commit');
  assert.match(text, /grep -q 'the check passes a real vendored snake game'/, 'the same test name ci.yml looks for');
  assert.match(text, /vendored snake game\|draws once and never runs\|restart half\|hook judgement rejects/, 'the same skip predicate as ci.yml');
});

test('the staged paths are still restricted to the generated files', () => {
  const commit = at('git commit -m');
  const allow = at('refusing to commit paths that are not generated');
  assert.ok(allow < commit, 'the allowlist check runs before the commit');
  assert.match(text, /core\/forge-v6-\[A-Za-z0-9-\]\+\\\.bundle\\\.js/, 'bundles are the only thing allowed through');
});
