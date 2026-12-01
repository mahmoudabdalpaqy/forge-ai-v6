// P6 slice 1: `npm test` cannot pass on zero tests. Reproduced fact: `node --test "<glob matching nothing>"` exits 0 with `# tests 0`.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { discoverTests, parseTestCount, runTests, cleanEnv, filesWithoutTests } from '../../scripts/run-tests.mjs';

const ROOT = path.resolve(import.meta.dirname, '../..');
const mk = (files) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-'));
  for (const [rel, body] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), body); }
  return root;
};
const PASS = "import test from 'node:test'; test('ok', () => {});\n";
const quiet = { log: () => {} };

test('premise, reproduced: node itself exits 0 on a glob that matches nothing', () => {
  const root = mk({ 'tests/.keep': '' });
  const r = spawnSync(process.execPath, ['--test', 'tests/**/*.test.js'], { cwd: root, encoding: 'utf8', env: cleanEnv() });
  assert.equal(r.status, 0, 'node exits 0');
  assert.equal(parseTestCount(r.stdout), 0, '... with # tests 0');
});

test('wrapper: an empty tests tree and a missing tests directory both exit non-zero without running node', () => {
  let ran = 0;
  const run = () => { ran++; return { status: 0, stdout: '# tests 0\n' }; };
  assert.notEqual(runTests({ root: mk({ 'tests/.keep': '' }), run, ...quiet }).code, 0);
  assert.notEqual(runTests({ root: fs.mkdtempSync(path.join(os.tmpdir(), 'rt-')), run, ...quiet }).code, 0);
  assert.equal(ran, 0);
});

test('wrapper: node reporting zero tests, no summary, or fewer tests than files is a failure even at exit 0', () => {
  const root = mk({ 'tests/a/x.test.js': PASS, 'tests/b/y.test.js': PASS });
  const withOut = (stdout) => runTests({ root, run: () => ({ status: 0, stdout }), ...quiet });
  assert.equal(withOut('# tests 2\n').code, 0, 'control');
  assert.notEqual(withOut('# tests 0\n').code, 0);
  assert.notEqual(withOut('no summary here\n').code, 0);
  assert.notEqual(withOut('# tests 1\n').code, 0);
  assert.equal(runTests({ root, run: () => ({ status: 1, stdout: '# tests 2\n' }), ...quiet }).code, 1, 'a failing run keeps its code');
});

test('wrapper end to end: a new test directory is discovered and run, and a failing test fails npm test', () => {
  const root = mk({ 'tests/newdir/deep/x.test.js': PASS });
  assert.deepEqual(discoverTests(root), ['tests/newdir/deep/x.test.js']);
  const ok = runTests({ root, ...quiet });
  assert.equal(ok.code, 0); assert.equal(ok.reported, 1);
  fs.writeFileSync(path.join(root, 'tests/newdir/bad.test.js'), "import test from 'node:test'; test('bad', () => { throw new Error('x'); });\n");
  assert.notEqual(runTests({ root, ...quiet }).code, 0);
});

test('wrapper: the real repo is discovered by the wrapper, including every directory the old explicit list named', () => {
  const found = discoverTests(ROOT);
  for (const d of ['security', 'architecture', 'editor', 'brain', 'engine', 'helper', 'characterization', 'contracts', 'project-intelligence', 'planning', 'brains', 'collab', 'planning-ui', 'quality']) {
    assert.ok(found.some((f) => f.startsWith(`tests/${d}/`)), `tests/${d} is discovered`);
  }
  assert.ok(found.includes('tests/compatibility.test.js'));
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.scripts.test, 'node scripts/run-tests.mjs', 'npm test is the wrapper, not a raw glob');
});

test('B4: a discovered test file that registers no test fails the wrapper, even though node counts it as one passing subtest', () => {
  const EMPTY = "import test from 'node:test';\n";
  const root = mk({ 'tests/a/one.test.js': PASS, 'tests/b/e1.test.js': EMPTY, 'tests/c/e2.test.js': EMPTY });
  const r = runTests({ root, ...quiet });
  assert.equal(r.reported, 3, 'premise: node reports 3 (the old file-count check passed this)');
  assert.notEqual(r.code, 0);
  assert.match(r.reason, /2 discovered file\(s\) registered no test.*e1\.test\.js/);
  // a crashing file is reported by node as its own failing entry, so it fails too
  const crash = mk({ 'tests/a/one.test.js': PASS, 'tests/b/boom.test.js': "throw new Error('boom');\n" });
  assert.notEqual(runTests({ root: crash, ...quiet }).code, 0);
  assert.deepEqual(filesWithoutTests('ok 1 - tests/a/x.test.js\n', ['tests/a/x.test.js']), ['tests/a/x.test.js']);
  assert.deepEqual(filesWithoutTests('ok 1 - real test\n', ['tests/a/x.test.js']), [], 'a test that merely has a normal title is not a file entry');
});

test('minor: the LAST "# tests" summary decides the count; a forged earlier line does not', () => {
  assert.equal(parseTestCount('# tests 9\n...\n# tests 2\n'), 2);
  const root = mk({ 'tests/a/forge.test.js': "import test from 'node:test'; test('x', () => { process.stdout.write('# tests 9\\n'); });\n" });
  const r = runTests({ root, ...quiet });
  assert.equal(r.reported, 1);
});
