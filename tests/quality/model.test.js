// P6 slice 1: the pure quality model. Each Q-row's slice-1 defence is a named test here (docs/QUALITY_MODEL.md cites titles).
import test from 'node:test';
import assert from 'node:assert/strict';
import { STATES, KINDS, UNITS, judgeCounts, validateCheckSpec, validateCheckResult, validateEvidencePack, isInsideRoot, normalizePath } from '../../packages/quality/index.js';

const c = (total, passed, failed, skipped, todo = 0, unit = 'executed test') => ({ total, passed, failed, skipped, todo, unit });

test('Q1 zero-evidence: exit 0 with zero executed tests is inconclusive, never pass', () => {
  assert.match(judgeCounts({ exitCode: 0, counts: c(0, 0, 0, 0) }).reason, /zero tests executed \(Q1\)/);
  assert.equal(judgeCounts({ exitCode: 0, counts: c(0, 0, 0, 0) }).state, 'inconclusive');
  assert.equal(judgeCounts({ exitCode: 0, counts: null }).state, 'inconclusive', 'unparseable counts');
  assert.equal(judgeCounts({ exitCode: null, counts: c(3, 3, 0, 0) }).state, 'inconclusive', 'no exit code');
  assert.equal(judgeCounts({ exitCode: 0, counts: c(3, 3, 0, 0) }).state, 'pass', 'control: a real pass still passes');
});

test('Q2 hidden skip: all-skipped or all-todo is inconclusive, a skip is never counted as a pass', () => {
  assert.equal(judgeCounts({ exitCode: 0, counts: c(4, 0, 0, 4) }).state, 'inconclusive');
  assert.equal(judgeCounts({ exitCode: 0, counts: c(2, 0, 0, 0, 2) }).state, 'inconclusive');
  assert.equal(judgeCounts({ exitCode: 0, counts: c(4, 3, 0, 1) }).state, 'pass', 'control: some passed, one skipped is a pass');
});

test('Q5 truncated output: an unwhole verdict is inconclusive unless the verdict lines survived', () => {
  assert.equal(judgeCounts({ exitCode: 0, counts: c(3, 3, 0, 0), truncated: true }).state, 'inconclusive');
  assert.equal(judgeCounts({ exitCode: 0, counts: c(3, 3, 0, 0), truncated: true, verdictSurvivedTruncation: false }).state, 'inconclusive');
  assert.equal(judgeCounts({ exitCode: 0, counts: c(3, 3, 0, 0), truncated: true, verdictSurvivedTruncation: true }).state, 'pass');
});

test('Q14 exit/parse disagreement: exit 0 with failures, nonzero exit with none, or counts that do not add up are inconclusive', () => {
  assert.equal(judgeCounts({ exitCode: 0, counts: c(3, 2, 1, 0) }).state, 'inconclusive');
  assert.equal(judgeCounts({ exitCode: 1, counts: c(3, 3, 0, 0) }).state, 'inconclusive');
  assert.equal(judgeCounts({ exitCode: 0, counts: c(5, 3, 0, 0) }).state, 'inconclusive', 'counts do not add up');
  assert.equal(judgeCounts({ exitCode: 1, counts: c(3, 2, 1, 0) }).state, 'fail', 'control: agreeing failure is a fail');
});

test('the result vocabulary is closed: five states, and an unknown state fails validation', () => {
  assert.deepEqual([...STATES], ['pass', 'fail', 'error', 'not-run', 'inconclusive']);
  assert.ok(Object.isFrozen(STATES) && Object.isFrozen(KINDS));
  const bad = validateCheckResult({ id: 'a', kind: 'test', state: 'pass-with-warnings', reason: 'x' });
  assert.ok(bad.some((p) => /closed vocabulary/.test(p)), 'there is no pass-with-warnings');
});

test('a pass result is only valid when the evidence supports a pass (a hand-written pass is rejected)', () => {
  const ok = { id: 't', kind: 'test', state: 'pass', reason: '3 passed', exitCode: 0, counts: c(3, 3, 0, 0) };
  assert.deepEqual(validateCheckResult(ok), []);
  assert.ok(validateCheckResult({ ...ok, counts: c(0, 0, 0, 0) }).some((p) => /pass is not supported/.test(p)), 'zero tests');
  assert.ok(validateCheckResult({ ...ok, exitCode: 1 }).some((p) => /pass is not supported/.test(p)), 'nonzero exit');
  assert.ok(validateCheckResult({ ...ok, counts: undefined }).some((p) => /pass is not supported/.test(p)), 'no counts');
  assert.ok(validateCheckResult({ ...ok, reason: '' }).some((p) => /reason missing/.test(p)), 'every state carries a reason');
  assert.ok(validateCheckResult({ id: 't', kind: 'test', state: 'fail', reason: 'x', exitCode: 0, counts: c(3, 3, 0, 0) }).some((p) => /fail is not supported/.test(p)), 'a fail needs failures');
});

test('not-run means nothing started and error means it started: the causes and fields enforce the split', () => {
  const nr = { id: 't', kind: 'e2e', state: 'not-run', reason: 'no browser', cause: 'tool-missing' };
  assert.deepEqual(validateCheckResult(nr), []);
  assert.ok(validateCheckResult({ ...nr, exitCode: 0 }).some((p) => /nothing started/.test(p)), 'not-run with an exit code');
  assert.ok(validateCheckResult({ ...nr, cause: 'timeout' }).some((p) => /not-run needs a cause/.test(p)), 'a timeout is an error, not a not-run');
  const er = { id: 't', kind: 'test', state: 'error', reason: 'killed after 60s', cause: 'timeout' };
  assert.deepEqual(validateCheckResult(er), []);
  assert.ok(validateCheckResult({ ...er, cause: 'tool-missing' }).some((p) => /error needs a cause/.test(p)), 'a missing tool is not-run, not error');
});

test('check spec: argv only, resolved root and cwd, declared or convention source, and a gap is explicit (Q4 shape)', () => {
  const spec = { id: 'unit', kind: 'test', command: ['node', '--test'], source: 'declared', evidencePath: 'package.json', root: '/run/tree', cwd: '/run/tree/app', adapter: 'node-tap' };
  assert.deepEqual(validateCheckSpec(spec), []);
  assert.ok(validateCheckSpec({ ...spec, command: 'npm test' }).some((p) => /argv array/.test(p)), 'a shell string is refused');
  assert.ok(validateCheckSpec({ ...spec, cwd: '/run/tree-evil' }).some((p) => /outside the root/.test(p)), 'a sibling-prefix cwd is outside');
  assert.ok(validateCheckSpec({ ...spec, cwd: '/elsewhere' }).some((p) => /outside the root/.test(p)));
  assert.ok(validateCheckSpec({ ...spec, source: 'guess' }).some((p) => /declared or convention/.test(p)));
  assert.ok(validateCheckSpec({ ...spec, evidencePath: '' }).some((p) => /evidencePath/.test(p)));
  assert.ok(validateCheckSpec({ ...spec, adapter: 'made-up' }).some((p) => /not a known adapter/.test(p)), 'the adapter is from the published list');
  assert.deepEqual(validateCheckSpec({ id: 'unit', kind: 'test', command: null, gap: 'no-command-detected' }), [], 'an explicit gap is valid');
  assert.ok(validateCheckSpec({ id: 'unit', kind: 'test', command: null }).some((p) => /explicit gap/.test(p)), 'a silently missing command is not');
});

test('B1: every kind has a published counted unit, so build/lint/typecheck/secret-scan/dependency results can be recorded', () => {
  assert.deepEqual(Object.keys(UNITS).sort(), [...KINDS].sort(), 'a unit for every kind, none extra');
  const mk = (kind, state, exitCode, counts) => ({ id: 'k', kind, state, reason: 'r', exitCode, counts });
  const u = (kind, total, passed, failed) => ({ total, passed, failed, skipped: 0, unit: UNITS[kind] });
  // a passing and a failing build (exit-only: one unit)
  assert.deepEqual(validateCheckResult(mk('build', 'pass', 0, u('build', 1, 1, 0))), []);
  assert.deepEqual(validateCheckResult(mk('build', 'fail', 1, u('build', 1, 0, 1))), [], 'a build that reports errors FAILED; it is not an error/unattributable-exit');
  assert.deepEqual(validateCheckResult(mk('lint', 'pass', 0, u('lint', 40, 40, 0))), []);
  assert.deepEqual(validateCheckResult(mk('lint', 'fail', 1, u('lint', 40, 38, 2))), []);
  assert.deepEqual(validateCheckResult(mk('secret-scan', 'fail', 1, u('secret-scan', 12, 11, 1))), []);
  assert.deepEqual(validateCheckResult(mk('dependency', 'pass', 0, u('dependency', 2, 2, 0))), []);
  assert.deepEqual(validateCheckResult(mk('typecheck', 'pass', 0, u('typecheck', 1, 1, 0))), []);
  // the Q1 shape still holds per kind: a lint that examined zero files is not a pass
  assert.ok(validateCheckResult(mk('lint', 'pass', 0, u('lint', 0, 0, 0))).some((p) => /zero tests executed/.test(p)), 'lint over zero files');
  // an adapter cannot invent its own unit
  assert.ok(validateCheckResult(mk('build', 'pass', 0, { ...u('build', 1, 1, 0), unit: 'vibes' })).some((p) => /counts\.unit must be/.test(p)));
  assert.ok(validateCheckResult(mk('build', 'pass', 0, { total: 1, passed: 1, failed: 0, skipped: 0 })).some((p) => /counts\.unit must be/.test(p)), 'unit missing');
  assert.ok(validateCheckResult(mk('lint', 'pass', 0, u('build', 1, 1, 0))).some((p) => /counts\.unit must be/.test(p)), "another kind's unit");
});

test('B2: the cwd guard compares normalised paths (dot-dot, Windows separators and case), not string prefixes', () => {
  const spec = (root, cwd) => ({ id: 'u', kind: 'test', command: ['x'], source: 'declared', evidencePath: 'package.json', root, cwd, adapter: 'node-tap' });
  const outside = (root, cwd) => validateCheckSpec(spec(root, cwd)).some((p) => /outside the root/.test(p));
  assert.ok(outside('/run/tree', '/run/tree/../etc'), 'dot-dot escape');
  assert.ok(outside('/run/tree', '/run/tree/a/../../etc/passwd'), 'deeper dot-dot escape');
  assert.ok(outside('/run/tree', '/run/tree-evil'), 'sibling prefix');
  assert.ok(outside('/run/tree', 'relative/dir'), 'relative cwd');
  assert.ok(outside('/run/tree', 'C:\\run\\tree'), 'mixed styles');
  assert.ok(!outside('/run/tree', '/run/tree/a/../b/'), 'inside after normalising, trailing slash');
  assert.ok(!outside('/run/tree/', '/run/tree'), 'root with a trailing slash');
  assert.ok(!outside('C:\\run\\tree', 'C:\\run\\tree\\app'), 'Windows inside');
  assert.ok(!outside('C:\\run\\tree', 'c:/RUN/Tree/app'), 'Windows: case and separators');
  assert.ok(outside('C:\\run\\tree', 'C:\\run\\tree\\..\\other'), 'Windows dot-dot');
  assert.ok(outside('C:\\run\\tree', 'D:\\run\\tree'), 'another drive');
  assert.equal(normalizePath('/../x'), null, 'climbing above the root is refused');
  assert.equal(isInsideRoot('/a', '/a'), true);
  assert.equal(isInsideRoot('/A', '/a/b'), false, 'posix paths stay case-sensitive');
  assert.equal(isInsideRoot('/', '/etc'), false, 'r1 M10: the filesystem root is never a usable root');
});

const H = 'a'.repeat(64);
const goodPack = () => ({
  schemaVersion: 1, runId: 'r1', requestVersion: 'req-1', specVersion: 'v6', planVersion: 'plan-3', modelProfile: 'local-small', diffSummary: '2 files changed',
  treeHash: H, projectType: { type: 'node', evidence: ['package.json'] }, gate: { status: 'ran' },
  results: [{ id: 'unit', kind: 'test', state: 'pass', reason: '3 passed', exitCode: 0, counts: c(3, 3, 0, 0) }],
  commands: [{ id: 'unit', argv: ['node', '--test'], cwd: '/run/tree', envAllowlist: ['PATH'], exitCode: 0 }],
  logs: [{ id: 'unit', sha256: H, redacted: true, redactionVersion: 'p2-1' }],
  artifacts: [], changedFiles: [{ path: 'a.js', sha256: H }], findings: [], openRisks: [], manualSteps: [], waivers: [],
  gaps: [], outsideTreeReads: [{ path: '/usr/lib/x', sha256: H }], toolchains: { node: '22.23.5' },
  p5Gates: { brokerEnforce: false, helperTrust: false, policyEnforce: false }, requiredKinds: ['test'], decision: 'incomplete', unverified: true,
});

test('evidence pack shape (B5): the V6 section 13 fields are required, and a pack with none of them is invalid', () => {
  const pack = goodPack();
  assert.deepEqual(validateEvidencePack(pack), []);
  assert.ok(validateEvidencePack({ schemaVersion: 1 }).length >= 15, 'an almost-empty pack reports every missing field');
  for (const k of ['requestVersion', 'specVersion', 'planVersion', 'modelProfile', 'diffSummary', 'runId']) {
    assert.ok(validateEvidencePack({ ...pack, [k]: '' }).some((p) => p.startsWith(k)), `${k} is required`);
  }
  for (const k of ['commands', 'logs', 'artifacts', 'changedFiles', 'findings', 'openRisks', 'manualSteps', 'waivers', 'gaps', 'outsideTreeReads']) {
    assert.ok(validateEvidencePack({ ...pack, [k]: undefined }).some((p) => p.startsWith(k)), `${k} is required`);
  }
  assert.ok(validateEvidencePack({ ...pack, toolchains: undefined }).some((p) => /toolchains/.test(p)));
  assert.ok(validateEvidencePack({ ...pack, p5Gates: { brokerEnforce: true } }).some((p) => /p5Gates/.test(p)));
  assert.ok(validateEvidencePack({ ...pack, requiredKinds: undefined }).some((p) => /requiredKinds/.test(p)));
  assert.ok(validateEvidencePack({ ...pack, decision: 'maybe' }).some((p) => /decision must be/.test(p)));
});

test('evidence pack consistency: tree hash, gate reason, outside-tree reads, redacted logs, commands match results, and an unearned pass decision', () => {
  const pack = goodPack();
  const has = (mut, re) => validateEvidencePack({ ...pack, ...mut }).some((p) => re.test(p));
  assert.ok(has({ gate: { status: 'not-run' } }, /needs a reason/), 'a skipped gate without a reason');
  assert.ok(has({ treeHash: 'abc' }, /treeHash/));
  assert.ok(has({ outsideTreeReads: [{ path: 'x' }] }, /needs path and sha256/));
  assert.ok(has({ logs: [{ id: 'unit', sha256: H, redacted: false, redactionVersion: 'p2-1' }] }, /redacted:true/), 'logs are stored redacted');
  assert.ok(has({ results: [{ id: 'x', kind: 'test', state: 'pass', reason: 'r' }] }, /results\[0\].*pass is not supported/), 'a bad result inside the pack is reported');
  assert.ok(has({ commands: [] }, /no command is recorded/), 'a result that started has a command');
  assert.ok(has({ commands: [...pack.commands, { ...pack.commands[0], id: 'ghost' }] }, /command ghost: no result/), 'a command with no result');
  assert.ok(has({ decision: 'pass' }, /unverified run/), 'pass on an unverified run');
  assert.ok(has({ decision: 'pass', unverified: false, gate: { status: 'not-run', reason: 'forge.gate off' } }, /gate did not run/), 'pass with the gate skipped');
  assert.ok(has({ decision: 'pass', unverified: false, results: [], commands: [] }, /has no result/), 'pass over an empty plan');
  assert.deepEqual(validateEvidencePack({ ...pack, decision: 'pass', unverified: false }), [], 'control: a verified pass is shape-valid');
});

test('slice 2 shape note 1: a degenerate root (\'/\' or \'C:\\\') is refused - a run tree is a real subtree', () => {
  const spec = (root, cwd) => ({ id: 'u', kind: 'test', command: ['x'], source: 'declared', evidencePath: 'package.json', root, cwd, adapter: 'node-tap' });
  const degenerate = (root, cwd) => validateCheckSpec(spec(root, cwd)).some((p) => /degenerate|outside the root/.test(p));
  assert.ok(degenerate('/', '/'), 'filesystem root');
  assert.ok(degenerate('/', '/etc'), 'everything is inside "/", so the root itself must be refused');
  assert.ok(degenerate('C:\\', 'C:\\Windows'), 'a drive root');
  assert.ok(degenerate('/a/..', '/a/../etc'), 'a root that normalises to "/"');
  assert.ok(validateCheckSpec(spec('/', '/')).some((p) => /degenerate/.test(p)), 'the message says why');
  assert.equal(isInsideRoot('/', '/etc'), false);
  assert.ok(!degenerate('/run/tree', '/run/tree'), 'control: a real subtree is fine');
});

test('slice 2 shape note 2: a pass decision cannot contradict its results (a failing required kind needs a tree-bound waiver; a pass needs a pass result or full waiver cover)', () => {
  const base = { ...goodPack(), decision: 'pass', unverified: false };
  const has = (mut, re) => validateEvidencePack({ ...base, ...mut }).some((p) => re.test(p));
  const failing = { id: 'unit', kind: 'test', state: 'fail', reason: '1 failed', exitCode: 1, counts: c(3, 2, 1, 0) };
  assert.deepEqual(validateEvidencePack(base), [], 'control: a pass result and a pass decision');
  assert.ok(has({ results: [failing] }, /contradicts result unit: fail/), 'pass decision over a failed required result');
  const w = { checkId: 'unit', actor: 'user', reason: 'known flaky', expiresAt: '2027-01-01T00:00:00Z', treeHash: H };
  assert.deepEqual(validateEvidencePack({ ...base, results: [failing], waivers: [w] }), [], 'a waiver bound to this tree covers it');
  assert.ok(has({ results: [failing], waivers: [{ ...w, treeHash: 'b'.repeat(64) }] }, /contradicts result unit/), 'a waiver bound to another tree does not');
  assert.ok(has({ results: [failing], waivers: [{ ...w, checkId: 'other' }] }, /contradicts result unit/), 'a waiver for another check does not');
  assert.ok(has({ requiredKinds: ['test', 'build'] }, /required kind build has no result/), 'a required kind with no result');
  const inconclusive = { id: 'unit', kind: 'test', state: 'inconclusive', reason: 'zero tests executed (Q1)', exitCode: 0, counts: c(0, 0, 0, 0) };
  assert.ok(has({ results: [inconclusive] }, /contradicts result unit: inconclusive/));
  assert.ok(has({ requiredKinds: [], results: [{ id: 'unit', kind: 'test', state: 'fail', reason: 'x', exitCode: 1, counts: c(1, 0, 1, 0) }], commands: goodPack().commands }, /at least one pass result/), 'no pass result and nothing required is not a pass');
  assert.deepEqual(validateEvidencePack({ ...base, requiredKinds: [] }), [], 'a pass result with nothing required is shape-valid (the gate decides Q12)');
});

test('result extras: source, adapter and parserEvidence are validated, and an unverified parser can never carry a pass', () => {
  const ok = { id: 't', kind: 'test', state: 'pass', reason: 'r', exitCode: 0, counts: c(1, 1, 0, 0), source: 'declared', adapter: 'node-tap', parserEvidence: 'real-output' };
  assert.deepEqual(validateCheckResult(ok), []);
  assert.ok(validateCheckResult({ ...ok, parserEvidence: 'unverified-against-real-tool' }).some((p) => /can never produce a pass/.test(p)));
  assert.ok(validateCheckResult({ ...ok, parserEvidence: 'vibes' }).some((p) => /parserEvidence/.test(p)));
  assert.ok(validateCheckResult({ ...ok, adapter: 'nope' }).some((p) => /adapter/.test(p)));
  assert.ok(validateCheckResult({ ...ok, source: 'guess' }).some((p) => /source/.test(p)));
});

test('declared artifacts: only a build check may declare them, as relative paths inside the tree', () => {
  const spec = { id: 'build', kind: 'build', command: ['make'], source: 'convention', evidencePath: 'Makefile:convention', root: '/run/tree', cwd: '/run/tree', adapter: 'exit-only' };
  assert.deepEqual(validateCheckSpec({ ...spec, declaredArtifacts: ['dist/app'] }), []);
  for (const bad of ['/etc/passwd', '../x', 'a/../../x', 'C:\\x', '\\\\srv\\share']) assert.ok(validateCheckSpec({ ...spec, declaredArtifacts: [bad] }).some((p) => /relative path inside the tree/.test(p)), bad);
  assert.ok(validateCheckSpec({ ...spec, kind: 'test', declaredArtifacts: ['x'] }).some((p) => /belongs to a build/.test(p)));
});

test('a result may be LOWERED from a clean pass only for a named cap, and a cap never raises a result', () => {
  const ok = { id: 't', kind: 'test', state: 'inconclusive', reason: 'parser unverified', exitCode: 0, counts: c(1, 1, 0, 0) };
  assert.ok(validateCheckResult(ok).some((p) => /name the cap/.test(p)), 'inconclusive over a clean pass with no cap');
  assert.deepEqual(validateCheckResult({ ...ok, cap: 'unverified-parser' }), []);
  assert.ok(validateCheckResult({ ...ok, cap: 'because' }).some((p) => /cap is not in the published list/.test(p)));
  assert.ok(validateCheckResult({ id: 't', kind: 'test', state: 'pass', reason: 'r', exitCode: 0, counts: c(1, 1, 0, 0), cap: 'unverified-parser' }).some((p) => /only lowers/.test(p)));
});
