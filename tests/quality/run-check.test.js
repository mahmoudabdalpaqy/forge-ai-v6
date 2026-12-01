// P6 slice 2: runCheck through an injected runner. Recorded runners replay REAL output (fixtures); the live tests at the
// bottom run the real tool on this machine and skip, visibly, when the tool is absent.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { runCheck, createHelperRunner } from '../../packages/quality/run-check.js';
import { validateCheckResult } from '../../packages/quality/index.js';
import { cleanEnv } from '../../scripts/run-tests.mjs';

const FIX = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'fixtures/real-output.json'), 'utf8')).fixtures;
const spec = (over = {}) => ({ id: 'unit', kind: 'test', command: ['node', '--test', '--test-reporter=tap'], source: 'declared', evidencePath: 'package.json:scripts.test', root: '/run/tree', cwd: '/run/tree', adapter: 'node-tap', ...over });
const replay = (k, extra = {}) => async () => ({ exitCode: FIX[k].exitCode, stdout: FIX[k].stdout, stderr: FIX[k].stderr, ...extra });
const go = (s, run, more = {}) => runCheck(s, { run, ...more });

test('runCheck: recorded real node output gives pass, fail and inconclusive results that validate, with the command recorded', async () => {
  const pass = await go(spec(), replay('node-pass'));
  assert.equal(pass.result.state, 'pass');
  assert.deepEqual(validateCheckResult(pass.result), []);
  assert.equal(pass.result.source, 'declared');
  assert.equal(pass.result.parserEvidence, 'real-output');
  assert.deepEqual(pass.command, { id: 'unit', argv: ['node', '--test', '--test-reporter=tap'], cwd: '/run/tree', envAllowlist: ['PATH', 'HOME', 'CI'], exitCode: 0 });
  assert.equal((await go(spec(), replay('node-fail'))).result.state, 'fail');
  const zero = await go(spec(), replay('node-zero-file'));
  assert.equal(zero.result.state, 'inconclusive', 'Q1 through the whole path: exit 0, node says "# tests 1"');
  assert.match(zero.result.reason, /zero tests executed/);
  assert.equal((await go(spec(), replay('node-all-skipped'))).result.state, 'inconclusive');
});

test('Q4: a spec whose cwd leaves the tree, or whose root is degenerate, is refused and NOTHING starts', async () => {
  let started = 0;
  const run = async () => { started++; return { exitCode: 0, stdout: '' }; };
  for (const bad of [spec({ cwd: '/run/tree/../etc' }), spec({ cwd: '/etc' }), spec({ root: '/', cwd: '/' }), spec({ command: 'npm test' }), spec({ adapter: 'nope' })]) {
    const r = await go(bad, run);
    assert.equal(r.result.state, 'not-run');
    assert.equal(r.result.cause, 'policy-refusal');
    assert.equal(r.command, null);
  }
  assert.equal(started, 0, 'the runner was never called');
});

test('not-run vs error: a gap, a policy refusal, estop, a missing tool and a user denial start nothing; a timeout, a kill and a spawn failure started', async () => {
  const thrower = (code, message = 'x') => async () => { const e = new Error(message); e.code = code; throw e; };
  const cases = [
    ['E_POLICY_NO_BOUNDARY', 'not-run', 'policy-refusal'], ['E_POLICY_DENIED', 'not-run', 'policy-refusal'], ['E_HELPER_ESTOP', 'not-run', 'estop'],
    ['E_USER_DENIED', 'not-run', 'policy-refusal'], ['ENOENT', 'not-run', 'tool-missing'], ['EACCES', 'not-run', 'tool-missing'], ['E_RUN_TIMEOUT', 'error', 'timeout'], ['E_WHATEVER', 'error', 'spawn-failure'],
  ];
  for (const [code, state, cause] of cases) {
    const r = (await go(spec(), thrower(code))).result;
    assert.equal(r.state, state, code);
    assert.equal(r.cause, cause, code);
    assert.deepEqual(validateCheckResult(r), [], code);
  }
  const gap = await runCheck({ id: 'unit', kind: 'test', command: null, gap: 'no-command-detected' }, { run: thrower('x') });
  assert.equal(gap.result.state, 'not-run');
  assert.equal(gap.result.cause, 'no-command-detected');
  assert.equal((await go(spec(), async () => ({ exitCode: 1, stdout: '', timedOut: true }))).result.cause, 'timeout');
  assert.equal((await go(spec(), async () => ({ exitCode: null, stdout: '', killed: true }))).result.cause, 'killed');
  const sh = await go(spec(), async () => ({ exitCode: 127, stdout: 'sh: 1: node: not found' }));
  assert.equal(sh.result.state, 'not-run');
  assert.equal(sh.result.cause, 'tool-missing', 'a shell "command not found" (127) is a missing tool, never a pass or an error');
  assert.equal((await go(spec(), async () => ({ exitCode: -1, output: 'could not run: ENOENT' }))).result.cause, 'tool-missing');
  assert.equal((await go(spec(), async () => ({ exitCode: -1, output: 'could not start: boom' }))).result.cause, 'spawn-failure');
  assert.equal((await go(spec(), async () => ({ stdout: 'x' }))).result.cause, 'unattributable-exit');
});

test('Q5: truncated output is inconclusive unless the verdict survived; a head-only cut loses the summary and is inconclusive anyway', async () => {
  const cut = FIX['node-pass'].stdout.split('# tests')[0];
  const r = await go(spec(), async () => ({ exitCode: 0, stdout: cut, truncated: true }));
  assert.equal(r.result.state, 'inconclusive');
  assert.match(r.result.reason, /no "# tests" summary/);
  const whole = await go(spec(), async () => ({ exitCode: 0, stdout: FIX['node-pass'].stdout, truncated: true }));
  assert.equal(whole.result.state, 'inconclusive', 'truncated and the runner cannot say the verdict survived');
  const kept = await go(spec(), async () => ({ exitCode: 0, stdout: FIX['node-pass'].stdout, truncated: true, verdictSurvivedTruncation: true }));
  assert.equal(kept.result.state, 'pass');
});

test('unrecognised runner: the command runs, but no verdict can be read - inconclusive, never pass, whatever the exit code', async () => {
  const r = await go(spec({ adapter: 'unrecognised', command: ['npm', 'run', 'test'] }), async () => ({ exitCode: 0, stdout: 'all good\n' }));
  assert.equal(r.result.state, 'inconclusive');
  assert.equal(r.result.parserEvidence, 'none');
  assert.equal((await go(spec({ adapter: 'unrecognised' }), async () => ({ exitCode: 1, stdout: 'bad\n' }))).result.state, 'inconclusive');
});

test('UNVERIFIED-AGAINST-REAL-TOOL: a pytest/cargo/dotnet pass is capped at inconclusive and labelled; a parsed failure is still a fail', async () => {
  const py = spec({ adapter: 'unverified-pytest', command: ['pytest'], source: 'convention' });
  const pass = await go(py, async () => ({ exitCode: 0, stdout: '===== 3 passed in 0.10s =====\n' }));
  assert.equal(pass.result.state, 'inconclusive');
  assert.equal(pass.result.parserEvidence, 'unverified-against-real-tool');
  assert.match(pass.result.reason, /^parser unverified against the real tool/);
  assert.equal(pass.result.cap, 'unverified-parser', 'lowered by the runner itself, not by the validator catching it afterwards');
  assert.equal((await go(py, async () => ({ exitCode: 1, stdout: '===== 1 failed, 2 passed in 0.10s =====\n' }))).result.state, 'fail');
  const cg = await go(spec({ adapter: 'unverified-cargo', command: ['cargo', 'test'] }), async () => ({ exitCode: 0, stdout: 'test result: ok. 2 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out\n' }));
  assert.equal(cg.result.state, 'inconclusive');
});

test('build: exit-only is stated; a declared artifact ties the pass to its hash, and a missing one makes it inconclusive', async () => {
  const b = (over) => spec({ kind: 'build', id: 'build', command: ['make'], adapter: 'exit-only', source: 'convention', evidencePath: 'Makefile:convention', ...over });
  const ok = await go(b(), replay('make-ok'));
  assert.equal(ok.result.state, 'pass');
  assert.ok(ok.result.findings.some((f) => f.kind === 'build-exit-only'), 'the exit-code-only basis is recorded');
  assert.equal((await go(b(), replay('make-fail'))).result.state, 'fail', 'a failing build is fail, not error');
  const H = 'c'.repeat(64);
  const seen = [];
  const withArt = await go(b({ declaredArtifacts: ['app'] }), replay('make-ok'), { hashFile: async (p) => { seen.push(p); return H; } });
  assert.equal(withArt.result.state, 'pass');
  assert.deepEqual(withArt.result.artifacts, [{ path: 'app', sha256: H }]);
  assert.deepEqual(seen, ['/run/tree/app'], 'hashed inside the tree');
  const missing = await go(b({ declaredArtifacts: ['app', 'lib.so'] }), replay('make-ok'), { hashFile: async (p) => (p.endsWith('app') ? H : null) });
  assert.equal(missing.result.state, 'inconclusive');
  assert.match(missing.result.reason, /lib\.so/);
  assert.equal(missing.result.artifacts, undefined);
  assert.equal((await go(b({ declaredArtifacts: ['app'] }), replay('make-ok'))).result.state, 'inconclusive', 'no way to hash is not a pass');
  assert.equal((await go(b({ declaredArtifacts: ['app'] }), replay('make-fail'), { hashFile: async () => H })).result.state, 'fail', 'artifacts never turn a failed build into anything else');
});

test('helper runner: Forge.helper.run is the only door - results map to the runner contract, denials and concurrency are not-run, a hang is a timeout error', async () => {
  const calls = [];
  const helper = (impl) => ({ run: async (...a) => { calls.push(a); return impl(...a); } });
  const good = await go(spec(), createHelperRunner(helper(async () => ({ exit: 0, output: FIX['node-pass'].stdout, timedOut: false, truncated: false }))));
  assert.equal(good.result.state, 'pass');
  assert.deepEqual(calls[0], ['node', ['--test', '--test-reporter=tap'], '/run/tree', 120]);
  assert.equal((await go(spec(), createHelperRunner(helper(async () => { throw new Error('you denied this command'); })))).result.cause, 'policy-refusal');
  assert.equal((await go(spec(), createHelperRunner(helper(async () => { throw new Error('not started: another command is still running'); })))).result.cause, 'policy-refusal');
  const estop = await go(spec(), createHelperRunner(helper(async () => { const e = new Error('stopped'); e.code = 'E_HELPER_ESTOP'; throw e; })));
  assert.equal(estop.result.cause, 'estop');
  assert.equal((await go(spec(), createHelperRunner(helper(async () => { throw new Error('no answer in time; command cancelled'); })))).result.cause, 'timeout');
  assert.equal((await go(spec(), createHelperRunner(helper(async () => ({ exit: 1, output: 'x', timedOut: true }))))).result.cause, 'timeout');
  assert.equal((await go(spec(), createHelperRunner(helper(async () => null)))).result.state, 'error');
  const trunc = await go(spec(), createHelperRunner(helper(async () => ({ exit: 0, output: FIX['node-pass'].stdout, truncated: true }))));
  assert.equal(trunc.result.state, 'inconclusive', 'the V5 helper keeps only the head and cannot vouch for the verdict');
});

// ---- live: the real tools on this machine, through the real runner shape ------------------------------------------------
const have = (cmd, args = ['--version']) => { const r = spawnSync(cmd, args, { encoding: 'utf8' }); return !r.error; };
const realRun = async (argv, { cwd }) => {
  const r = spawnSync(argv[0], argv.slice(1), { cwd, encoding: 'utf8', env: { ...cleanEnv(), CI: '1' } });
  if (r.error) { const e = new Error(r.error.message); e.code = r.error.code; throw e; }
  return { exitCode: r.status, stdout: r.stdout, stderr: r.stderr };
};
const tmpTree = (files) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'qlive-')); for (const [rel, body] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(d, rel)), { recursive: true }); fs.writeFileSync(path.join(d, rel), body); } return d; };
const NT = "import test from 'node:test'; import assert from 'node:assert/strict';\n";

test('LIVE node: the real runner on a real tree - pass, fail, empty file - and the same tree run twice gives the same verdict and counts (repeatability, end to end)', async () => {
  const root = tmpTree({ 'a.test.js': NT + "test('x', () => assert.equal(1, 1));\ntest('y', () => {});\n", 'b.test.js': "import test from 'node:test';\n" });
  const s = spec({ root, cwd: root });
  const r1 = await go(s, realRun);
  const r2 = await go(s, realRun);
  assert.equal(r1.result.state, 'pass');
  assert.equal(r1.result.counts.total, 2);
  assert.ok(r1.result.findings.some((f) => f.kind === 'empty-test-file'));
  assert.deepEqual([r2.result.state, r2.result.counts, r2.command.exitCode], [r1.result.state, r1.result.counts, r1.command.exitCode]);
  fs.writeFileSync(path.join(root, 'c.test.js'), NT + "test('bad', () => assert.equal(1, 2));\n");
  assert.equal((await go(s, realRun)).result.state, 'fail');
  const empty = tmpTree({ 'only.test.js': "import test from 'node:test';\n" });
  assert.equal((await go(spec({ root: empty, cwd: empty }), realRun)).result.state, 'inconclusive');
});

test('LIVE go: go test -json on a real module', { skip: !have('go', ['version']) && 'go is not installed on this machine (parser stays proven only by the recorded fixtures)' }, async () => {
  const root = tmpTree({ 'go.mod': 'module example.com/x\n\ngo 1.20\n', 'x.go': 'package x\n', 'x_test.go': 'package x\nimport "testing"\nfunc TestA(t *testing.T) {}\n' });
  const r = await go(spec({ root, cwd: root, command: ['go', 'test', '-json', './...'], adapter: 'go-json', source: 'convention' }), realRun);
  assert.equal(r.result.state, 'pass');
  assert.equal(r.result.counts.total, 1);
});

test('LIVE python3 unittest and make: real tools through the real runner', { skip: !(have('python3') && have('make')) && 'python3 or make is not installed on this machine' }, async () => {
  const py = tmpTree({ 'test_a.py': 'import unittest\nclass T(unittest.TestCase):\n    def test_a(self): pass\n' });
  const r = await go(spec({ root: py, cwd: py, command: ['python3', '-m', 'unittest', 'discover', '-v'], adapter: 'py-unittest', source: 'convention' }), realRun);
  assert.equal(r.result.state, 'pass');
  const mk = tmpTree({ Makefile: 'all:\n\t@echo built > out.txt\n' });
  const hashFile = async (p) => (fs.existsSync(p) ? crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex') : null);
  const b = await go(spec({ kind: 'build', id: 'build', root: mk, cwd: mk, command: ['make'], adapter: 'exit-only', source: 'convention', evidencePath: 'Makefile:convention', declaredArtifacts: ['out.txt'] }), realRun, { hashFile });
  assert.equal(b.result.state, 'pass');
  assert.equal(b.result.artifacts[0].sha256, crypto.createHash('sha256').update('built\n').digest('hex'));
  const nope = await go(spec({ kind: 'build', id: 'build', root: mk, cwd: mk, command: ['make'], adapter: 'exit-only', source: 'convention', evidencePath: 'Makefile:convention', declaredArtifacts: ['missing.bin'] }), realRun, { hashFile });
  assert.equal(nope.result.state, 'inconclusive');
});

test('LIVE missing tool: the real runner failing to start a nonexistent program (ENOENT, or EACCES on a PATH entry it cannot read) is not-run tool-missing', async () => {
  const root = tmpTree({ 'x': '' });
  const r = await go(spec({ root, cwd: root, command: ['definitely-not-a-real-tool-xyz'], adapter: 'exit-only', kind: 'build' }), realRun);
  assert.equal(r.result.state, 'not-run');
  assert.equal(r.result.cause, 'tool-missing');
});

// ---- p6-slice2-r1 ----
test('r1 M20: the first-layer truncation flag reaches the result: truncated output with a passing-looking head is inconclusive and says it', async () => {
  const r = await go(spec(), replay('node-pass', { truncated: true }));
  assert.equal(r.result.state, 'inconclusive');
  assert.equal(r.result.truncated, true);
});

test('r1 scale: the V5 helper keeps only the first 200 KB; a big TAP suite cut there loses its summary and is inconclusive, and the reason names the cap (measured ceiling documented in QUALITY_MODEL.md)', async () => {
  const unit = (n) => `# Subtest: test number ${n} with a representative title\nok ${n} - test number ${n} with a representative title\n  ---\n  duration_ms: 0.123456\n  type: 'test'\n  ...\n`;
  let full = 'TAP version 13\n'; let n = 0;
  while (full.length < 400 * 1024) full += unit(++n);
  full += `1..${n}\n# tests ${n}\n# pass ${n}\n# fail 0\n`;
  const head = full.slice(0, 200 * 1024);
  const r = await go(spec(), async () => ({ exitCode: 0, output: head, truncated: true }));
  assert.equal(r.result.state, 'inconclusive');
  assert.match(r.result.reason, /200 ?KB|204800 bytes/);
  assert.match(r.result.reason, /head kept/);
  const perTest = Math.round(full.length / n);
  assert.ok(perTest > 100 && perTest < 300, `measured ~${perTest} bytes per TAP test`);
});
