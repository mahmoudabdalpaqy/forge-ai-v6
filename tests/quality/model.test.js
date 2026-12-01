// P6 slice 1: the pure quality model. Each Q-row's slice-1 defence is a named test here (docs/QUALITY_MODEL.md cites titles).
import test from 'node:test';
import assert from 'node:assert/strict';
import { STATES, KINDS, judgeCounts, validateCheckSpec, validateCheckResult, validateEvidencePack } from '../../packages/quality/index.js';

const c = (total, passed, failed, skipped, todo = 0) => ({ total, passed, failed, skipped, todo });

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
  const spec = { id: 'unit', kind: 'test', command: ['node', '--test'], source: 'declared', evidencePath: 'package.json', root: '/run/tree', cwd: '/run/tree/app' };
  assert.deepEqual(validateCheckSpec(spec), []);
  assert.ok(validateCheckSpec({ ...spec, command: 'npm test' }).some((p) => /argv array/.test(p)), 'a shell string is refused');
  assert.ok(validateCheckSpec({ ...spec, cwd: '/run/tree-evil' }).some((p) => /outside the root/.test(p)), 'a sibling-prefix cwd is outside');
  assert.ok(validateCheckSpec({ ...spec, cwd: '/elsewhere' }).some((p) => /outside the root/.test(p)));
  assert.ok(validateCheckSpec({ ...spec, source: 'guess' }).some((p) => /declared or convention/.test(p)));
  assert.ok(validateCheckSpec({ ...spec, evidencePath: '' }).some((p) => /evidencePath/.test(p)));
  assert.deepEqual(validateCheckSpec({ id: 'unit', kind: 'test', command: null, gap: 'no-command-detected' }), [], 'an explicit gap is valid');
  assert.ok(validateCheckSpec({ id: 'unit', kind: 'test', command: null }).some((p) => /explicit gap/.test(p)), 'a silently missing command is not');
});

test('evidence pack shape: tree hash, project type with evidence, gate status with a reason when not run, outside-tree reads listed', () => {
  const h = 'a'.repeat(64);
  const pack = { schemaVersion: 1, runId: 'r1', treeHash: h, projectType: { type: 'node', evidence: ['package.json'] }, gate: { status: 'ran' }, results: [], gaps: [], outsideTreeReads: [{ path: '/usr/lib/x', sha256: h }] };
  assert.deepEqual(validateEvidencePack(pack), []);
  assert.ok(validateEvidencePack({ ...pack, gate: { status: 'not-run' } }).some((p) => /needs a reason/.test(p)), 'a skipped gate without a reason');
  assert.ok(validateEvidencePack({ ...pack, treeHash: 'abc' }).some((p) => /treeHash/.test(p)));
  assert.ok(validateEvidencePack({ ...pack, outsideTreeReads: undefined }).some((p) => /outsideTreeReads/.test(p)));
  assert.ok(validateEvidencePack({ ...pack, outsideTreeReads: [{ path: 'x' }] }).some((p) => /needs path and sha256/.test(p)));
  assert.ok(validateEvidencePack({ ...pack, results: [{ id: 'x', kind: 'test', state: 'pass', reason: 'r' }] }).some((p) => /results\[0\].*pass is not supported/.test(p)), 'a bad result inside the pack is reported');
});
