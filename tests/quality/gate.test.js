// P6 slice 6: tree hash, waiver, quality gate, evidence pack, store, export, repeatability. Fake secrets are built at run time.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { treeHash } from '../../packages/quality/tree.js';
import { validateWaiver } from '../../packages/quality/waiver.js';
import { qualityGate, extendPlan, v5GateToResult, applyAnywayRecord, runWithRepeats, SECURITY_CHECK_IDS, V5_GATE_ID } from '../../packages/quality/gate.js';
import { buildPack, createPackStore, exportPack, serialisedLeak, REDACTION_VERSION } from '../../packages/quality/pack.js';
import { runCheck } from '../../packages/quality/run-check.js';
import { validateEvidencePack } from '../../packages/quality/index.js';
import { scanSecrets, secretScanResult } from '../../packages/quality/scan.js';
import { checkDependencies, dependencyResult } from '../../packages/quality/dependency.js';
import { scanStaticRisks, staticGateResult } from '../../packages/quality/static-risk.js';
import { writeRepoEvidence } from '../../scripts/p6-evidence.mjs';

const sha256 = async (b) => crypto.createHash('sha256').update(b).digest('hex');
const KEY = 'sk-' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6';
const NOW = Date.parse('2026-12-01T12:00:00Z');
const FILES = { 'package.json': '{"name":"x","version":"1.0.0"}', 'package-lock.json': '{"packages":{"":{}}}', 'src/a.js': 'export const a = 1;\n' };
const plan0 = { required: ['test'], status: 'ready', checks: [], gaps: [], projectType: { type: 'node-library', types: ['node-library'], evidence: ['package.json'] }, notCovered: ['Windows: deferred and untested (EXCEPTION-001)'], findings: [] };
const plan = () => extendPlan(plan0, Object.keys(FILES));
const NODE_SPEC = (root, over = {}) => ({ id: 'test', kind: 'test', command: ['node', '--test'], source: 'declared', evidencePath: 'package.json', root, cwd: root, adapter: 'node-tap', ...over });
const testResult = (over = {}) => ({ id: 'test', kind: 'test', state: 'pass', reason: '1 passed', exitCode: 0, counts: { total: 1, passed: 1, failed: 0, skipped: 0, todo: 0, unit: 'executed test' }, source: 'declared', adapter: 'node-tap', parserEvidence: 'real-output', findings: [], ...over });
const testCmd = (id = 'test') => ({ id, argv: ['node', '--test'], cwd: '/r', envAllowlist: ['PATH'], exitCode: 0 });
const security = (files = FILES) => [
  { result: { ...secretScanResult(SECURITY_CHECK_IDS.secret, scanSecrets({ files })) }, inProcess: true },
  { result: { ...dependencyResult(SECURITY_CHECK_IDS.dependency, checkDependencies({ files })) }, inProcess: true },
  { result: { ...staticGateResult(SECURITY_CHECK_IDS.staticRisk, scanStaticRisks({ files })) }, inProcess: true },
];
const goodRuns = (over = {}) => [{ result: testResult(over), command: testCmd(), output: 'ok\n' }, ...security()];
const TH = 'a'.repeat(64);
const mkInput = (over = {}) => ({ runId: 'run-1', requestVersion: 'r1', specVersion: 's1', planVersion: 'p1', modelProfile: 'none (rule-based)', diffSummary: '1 file', root: '/r', plan: plan(), runs: goodRuns(), treeHash: TH, currentTreeHash: TH, gate: { status: 'ran' }, toolchains: { node: process.version }, p5Gates: { brokerEnforce: false, helperTrust: false, policyEnforce: false }, now: NOW, ...over });
const build = (over = {}, deps = {}) => buildPack(mkInput(over), { sha256, ...deps });
const approval = (over = {}) => ({ checkId: 'test', actor: 'mahmoud', reason: 'known flaky on this machine, reviewed', expiresAt: new Date(NOW + 3600e3).toISOString(), treeHash: TH, declaredBy: 'user', channel: 'helper-approval', approvalId: 'appr-1', ...over });
const confirm = (w) => w.approvalId === 'appr-1';

test('slice 6 control: a good pack gates to pass, validates, and every required id has a result', async () => {
  const r = await build();
  assert.equal(r.ok, true, JSON.stringify(r.problems));
  assert.equal(r.pack.decision, 'pass');
  assert.deepEqual(r.pack.requiredKinds.sort(), ['dependency', 'secret-scan', 'static-gate', 'test']);
  assert.equal(r.pack.label, 'verified');
  assert.deepEqual(validateEvidencePack(r.pack), []);
  assert.equal(r.pack.createdAt, '2026-12-01T12:00:00.000Z', 'time is injected');
  assert.equal(r.pack.redactionVersion, REDACTION_VERSION);
});

test('Q3 stale evidence: the tree hash changes with any file and a pack for an earlier tree fails the gate', async () => {
  const h1 = await treeHash({ ...FILES }, sha256);
  assert.equal(h1, await treeHash({ ...FILES }, sha256), 'deterministic');
  assert.equal(h1, await treeHash({ 'src/a.js': FILES['src/a.js'], 'package-lock.json': FILES['package-lock.json'], 'package.json': FILES['package.json'], 'node_modules/x/i.js': 'junk' }, sha256), 'node_modules is outside the hash');
  const h2 = await treeHash({ ...FILES, 'src/a.js': 'export const a = 2;\n' }, sha256);
  assert.notEqual(h1, h2);
  const r = await build({ treeHash: h1, currentTreeHash: h2 });
  assert.equal(r.ok, true);
  assert.equal(r.pack.decision, 'fail');
  assert.ok(r.gate.reasons.some((x) => /stale evidence \(Q3\)/.test(x)));
  assert.equal(r.pack.unverified, true);
  const g = qualityGate(plan(), r.pack, { treeHash: '' }, { now: NOW });
  assert.equal(g.decision, 'fail', 'an unknown current tree cannot support a pass');
  await assert.rejects(() => treeHash({ 'a/b': '1', 'a\\b': '2' }, sha256), /same name/);
});

test('Q7 convention evidence alone cannot satisfy a required kind; only a valid waiver lifts the block and the label says so', async () => {
  const conv = [{ result: testResult({ source: 'convention' }), command: testCmd(), output: 'ok' }, ...security()];
  const r = await build({ runs: conv });
  assert.equal(r.pack.decision, 'incomplete');
  assert.ok(r.gate.reasons.some((x) => /convention evidence alone \(Q7\)/.test(x)));
  const w = await build({ runs: conv, waivers: [approval()] }, { verifyApproval: confirm });
  assert.equal(w.pack.decision, 'pass');
  assert.match(w.pack.label, /^verified \(waived: test\)$/);
  assert.equal(w.pack.results.find((x) => x.id === 'test').state, 'pass', 'the waiver did not change the result');
  const declaredToo = await build({ runs: [{ result: testResult({ source: 'convention' }), command: testCmd(), output: '' }, { result: testResult({ id: 'test2' }), command: testCmd('test2'), output: '' }, ...security()] });
  assert.equal(declaredToo.pack.decision, 'pass', 'one declared pass in the kind is enough');
});

test('Q10 waivers: no helper channel, an agent author, the wrong tree, expiry, an unknown check, a forged channel and a long life are all refused, and a refused waiver fails the gate', async () => {
  const failing = [{ result: testResult({ state: 'fail', reason: '1 failed', exitCode: 1, counts: { total: 1, passed: 0, failed: 1, skipped: 0, todo: 0, unit: 'executed test' } }), command: { ...testCmd(), exitCode: 1 }, output: 'x' }, ...security()];
  const ctx = { treeHash: TH, now: NOW, resultIds: ['test'], verifyApproval: confirm, agentActors: ['forge-agent'] };
  const why = (w, c = ctx) => validateWaiver(w, c).why;
  assert.equal(validateWaiver(approval(), ctx).valid, true);
  assert.match(why(approval(), { ...ctx, verifyApproval: undefined }), /no paired helper approval channel/);
  assert.match(why(approval({ actor: 'forge-agent' })), /agent/);
  assert.match(why(approval({ actor: 'Agent-7' })), /agent/);
  assert.match(why(approval({ declaredBy: 'agent' })), /not declared by the user/);
  assert.match(why(approval({ treeHash: 'b'.repeat(64) })), /different tree/);
  assert.match(why(approval({ expiresAt: new Date(NOW - 1).toISOString() })), /expired/);
  assert.match(why(approval({ expiresAt: 'soon' })), /no valid expiry/);
  assert.match(why(approval({ expiresAt: new Date(NOW + 400 * 24 * 3600e3).toISOString() })), /allowed lifetime/);
  assert.match(why(approval({ checkId: 'other' })), /not in this pack/);
  assert.match(why(approval({ channel: 'in-page-confirm' })), /not recorded through the helper approval channel/);
  assert.match(why(approval({ approvalId: 'forged' })), /did not confirm/);
  assert.match(why(approval({ reason: '  ' })), /no actor or reason/);
  assert.match(why(approval(), { ...ctx, verifyApproval: () => { throw new Error('x'); } }), /did not confirm/);
  // through the gate: a failing required test with NO helper channel stays fail, and the waiver is listed as refused
  const nochan = await build({ runs: failing, waivers: [approval()] });
  assert.equal(nochan.pack.decision, 'fail');
  assert.ok(nochan.pack.verdict.waiversRejected.some((x) => /no paired helper/.test(x.why)));
  // a valid waiver lifts the block for a failing result but the result is still fail, never pass
  const ok = await build({ runs: failing, waivers: [approval()] }, { verifyApproval: confirm });
  assert.equal(ok.pack.decision, 'pass');
  assert.equal(ok.pack.results.find((x) => x.id === 'test').state, 'fail');
  assert.equal(ok.pack.verdict.waived[0].checkId, 'test');
  // waiver bound to another tree => the whole gate fails even though a valid-looking waiver exists
  const wrong = await build({ runs: failing, waivers: [approval({ treeHash: 'c'.repeat(64) })] }, { verifyApproval: confirm });
  assert.equal(wrong.pack.decision, 'fail');
  // a waiver for a PASSING check or a stray waiver that is invalid still fails the gate (never silently ignored)
  const stray = await build({ waivers: [approval({ checkId: 'ghost' })] }, { verifyApproval: confirm });
  assert.equal(stray.pack.decision, 'fail');
});

test('Q13 gate not invoked: a not-run gate and forge.gate off are unverified; the V5 gate outcome is one input', async () => {
  const off = await build({ gate: { status: 'not-run', reason: 'forge.gate off' } });
  assert.equal(off.pack.decision, 'incomplete');
  assert.equal(off.pack.unverified, true);
  assert.equal(off.pack.label, 'unverified');
  assert.ok(off.gate.reasons.some((x) => /forge\.gate off/.test(x)));
  assert.deepEqual([v5GateToResult({ off: true }).state, v5GateToResult({ off: true }).cause], ['not-run', 'gate-not-invoked']);
  // Changed deliberately: an outcome with no `ran` executed nothing, so it is inconclusive with the syntax-only cap. The
  // app passes ran:'runtime' only when its runtime check actually ran (runs 47652633806/47652639003: it did not).
  assert.deepEqual([v5GateToResult({ errs: [] }).state, v5GateToResult({ errs: [] }).cap], ['inconclusive', 'syntax-only']);
  assert.equal(v5GateToResult({ errs: [], ran: 'runtime' }).state, 'pass');
  const f = v5GateToResult({ errs: ['SyntaxError: ' + KEY] });
  assert.equal(f.state, 'fail');
  assert.ok(!JSON.stringify(f).includes(KEY), 'V5 error text is not recorded');
  assert.equal(v5GateToResult(undefined).state, 'inconclusive');
  // a V5 gate that was off makes a static-gate kind result not-run => the pack cannot be verified
  const withOff = await build({ runs: [...goodRuns(), { result: v5GateToResult({ off: true }) }] });
  assert.equal(withOff.pack.decision, 'incomplete');
  assert.equal(withOff.pack.results.find((x) => x.id === V5_GATE_ID).cause, 'gate-not-invoked');
  const withFail = await build({ runs: [...goodRuns(), { result: v5GateToResult({ errs: ['x'] }), inProcess: true }] });
  assert.equal(withFail.pack.decision, 'fail');
});

test('gate: Q12 nothing required, a required kind or required check with no result, and a result the pack does not require are not a pass', async () => {
  const good = await build();
  const vacuous = qualityGate({ required: [], requiredIds: [SECURITY_CHECK_IDS.secret] }, good.pack, { treeHash: TH }, { now: NOW });
  assert.equal(vacuous.decision, 'incomplete');
  assert.ok(vacuous.reasons.some((x) => /no required kind exists \(Q12\)/.test(x)));
  const missingSec = await build({ runs: goodRuns().slice(0, 2) });
  assert.equal(missingSec.pack.decision, 'incomplete');
  assert.ok(missingSec.gate.reasons.some((x) => /required (?:kind static-gate|check p6:static-risk) has no result/.test(x)));
  // the V5 gate passing is NOT the slice-5 static scan: the kind has a pass, the required check id does not
  const v5Only = await build({ runs: [...goodRuns().slice(0, 3), { result: v5GateToResult({ errs: [] }), inProcess: true }] });
  assert.equal(v5Only.pack.decision, 'incomplete');
  assert.ok(v5Only.gate.reasons.some((x) => /required check p6:static-risk has no result/.test(x)));
  const noTest = await build({ runs: security() });
  assert.ok(noTest.gate.reasons.some((x) => /required kind test has no result/.test(x)));
  const omit = await build({ plan: { ...plan(), required: plan().required } });
  const tampered = { ...omit.pack, requiredKinds: ['test'] };
  const g = qualityGate(plan(), tampered, { treeHash: TH }, { now: NOW });
  assert.equal(g.decision, 'fail');
  assert.ok(g.reasons.some((x) => /requiredKinds omits/.test(x)));
  for (const state of ['inconclusive', 'not-run', 'error']) {
    const r = state === 'not-run' ? { id: 'test', kind: 'test', state, cause: 'tool-missing', reason: 'no node', source: 'declared', adapter: 'node-tap' }
      : state === 'error' ? testResult({ state, cause: 'timeout', reason: 'timed out', counts: undefined, exitCode: null })
        : testResult({ state, reason: 'zero tests executed (Q1)', counts: { total: 0, passed: 0, failed: 0, skipped: 0, todo: 0, unit: 'executed test' } });
    const b = await build({ runs: [{ result: r, command: state === 'not-run' ? null : testCmd(), output: '' }, ...security()] });
    assert.equal(b.pack.decision, 'incomplete', state);
  }
});

test('plan extension: the three slice-5 kinds become required by rule, with required check ids', () => {
  const p = extendPlan(plan0, ['package.json', 'src/a.js']);
  assert.deepEqual(p.required.sort(), ['dependency', 'secret-scan', 'static-gate', 'test']);
  assert.deepEqual(p.requiredIds.sort(), ['p6:dependency', 'p6:secret-scan', 'p6:static-risk']);
  const none = extendPlan(plan0, ['README.md', 'node_modules/x/package.json', 'dist/a.js']);
  assert.deepEqual(none.required.sort(), ['secret-scan', 'test'], 'vendored manifests and build output do not require anything');
  assert.deepEqual(none.requiredIds, ['p6:secret-scan']);
  assert.equal(extendPlan({ ...plan0, status: 'incomplete' }, []).status, 'incomplete', 'the plan status is carried, not reset');
});

test('pack: output and argv are redacted BEFORE hashing, the version is recorded, and a secret reaches no part of the pack', async () => {
  const runs = [{ result: testResult({ reason: `1 passed ${KEY}` }), command: { ...testCmd(), argv: ['node', '--token', KEY] }, output: `line\nconst k = "${KEY}";\n` }, ...security()];
  const r = await build({ runs });
  assert.equal(r.ok, true, JSON.stringify(r.problems));
  const s = JSON.stringify(r.pack);
  assert.ok(!s.includes(KEY) && !s.includes(KEY.slice(3, 20)), 'no value or fragment anywhere');
  const log = r.pack.logs[0];
  assert.equal(log.redacted, true);
  assert.ok(log.redactions >= 1);
  assert.equal(log.sha256, await sha256(new TextEncoder().encode(log.text)), 'the hash is of the REDACTED text');
  assert.notEqual(log.sha256, await sha256(new TextEncoder().encode(`line\nconst k = "${KEY}";\n`)));
  // the last-line check: a redactor that misses a value cannot be trusted, so the pack is refused, not stored
  const blind = await build({ runs }, { redactFn: (t) => ({ text: t, redactions: 0 }) });
  assert.equal(blind.ok, false);
  assert.ok(blind.problems.some((x) => /still holds a secret-shaped value/.test(x)));
  assert.ok(!JSON.stringify(blind).includes(KEY), 'the refusal does not print the value');
  assert.equal(serialisedLeak(r.pack), null);
  const big = await build({ runs: [{ result: testResult(), command: testCmd(), output: 'x'.repeat(200) }, ...security()] }, { maxLogTextBytes: 50 });
  assert.equal(big.pack.logs[0].truncated, true);
  assert.equal(big.pack.logs[0].text.length, 50);
  assert.equal(big.pack.logs[0].size, 200, 'size and hash cover the full redacted log');
});

test('pack: an artifact with no stored path is refused (the artifact writer is required) and the refusal names it', async () => {
  const good = { step: 1, kind: 'screenshot', size: 3, sha256: 'd'.repeat(64), path: 'a/step-1-screenshot', check: 'e2e' };
  const ok = await build({ artifacts: [good] });
  assert.equal(ok.ok, true);
  assert.equal(ok.pack.artifacts[0].path, 'a/step-1-screenshot');
  const noPath = await build({ artifacts: [good, { ...good, kind: 'console', path: undefined }] });
  assert.equal(noPath.ok, false);
  assert.ok(noPath.problems.some((x) => /console.*no stored path/.test(x)));
  const empty = await build({ artifacts: [{ ...good, path: '' }] });
  assert.equal(empty.ok, false);
});

test('pack: refuses without an injected clock, a plan or the current tree hash (the stale check cannot be skipped)', async () => {
  assert.equal((await build({ now: undefined })).ok, false);
  assert.equal((await build({ currentTreeHash: undefined })).ok, false);
  assert.equal((await build({ plan: undefined })).ok, false);
  const r = await build({ runs: [{ result: testResult(), command: testCmd(), output: '' }, ...security()], plan: { ...plan(), gaps: [{ kind: 'lint', required: false, cause: 'no-command-detected', reason: 'no lint command was found in the manifests' }] } });
  assert.equal(r.pack.gaps[0].kind, 'lint', 'plan gaps are recorded, not dropped');
  assert.ok(r.pack.openRisks.some((x) => /Windows: deferred/.test(x)), 'what the plan does not cover travels with the pack');
  assert.ok(r.pack.nondeterminism.length >= 3);
});

test('pack store: per-pack cap refuses (never truncates), the oldest COMPLETED pack goes first, an open run is never dropped', async () => {
  const mem = new Map();
  const kv = { get: async (k) => mem.get(k), set: async (k, v) => { mem.set(k, v); }, delete: async (k) => { mem.delete(k); } };
  const mk = async (id, pad = 0) => { const r = await build({ runId: id, diffSummary: 'x'.repeat(1 + pad) }); assert.equal(r.ok, true); return r.pack; };
  const one = JSON.stringify(await mk('probe')).length;
  const store = createPackStore(kv, { maxPackBytes: one + 500, maxTotalBytes: one * 3 + 200 });
  assert.equal((await store.put(await mk('a'), { open: false })).ok, true);
  assert.equal((await store.put(await mk('b'), { open: true })).ok, true);
  assert.equal((await store.put(await mk('c'), { open: false })).ok, true);
  const d = await store.put(await mk('d'), { open: false });
  assert.deepEqual([d.ok, d.evicted], [true, ['a']], 'oldest completed dropped, the open run b kept');
  assert.equal(await store.get('a'), null);
  assert.ok(await store.get('b'));
  const big = await store.put(await mk('huge', 2000));
  assert.equal(big.ok, false);
  assert.match(big.why, /per-pack cap: refused, not truncated/);
  assert.equal(await store.get('huge'), null);
  assert.equal((await store.list()).map((e) => e.runId).sort().join(), 'b,c,d');
  // all slots held by open runs: the new pack is refused rather than dropping one
  const s2 = createPackStore({ get: async (k) => mem.get('2' + k), set: async (k, v) => { mem.set('2' + k, v); }, delete: async (k) => { mem.delete('2' + k); } }, { maxTotalBytes: one * 2 + 100 });
  await s2.put(await mk('o1'), { open: true }); await s2.put(await mk('o2'), { open: true });
  const refused = await s2.put(await mk('o3'), { open: false });
  assert.equal(refused.ok, false);
  assert.match(refused.why, /open runs, which are never dropped/);
  assert.ok(await s2.get('o1') && await s2.get('o2'));
  assert.equal(await s2.complete('o1'), true);
  assert.equal((await s2.put(await mk('o3'), { open: false })).evicted[0], 'o1', 'once completed it may be dropped');
  assert.equal((await store.put({ nonsense: true })).ok, false, 'an invalid pack is not stored');
});

test('export is user-initiated only, and carries the manifest with hashes', async () => {
  const { pack } = await build({ artifacts: [{ step: 1, kind: 'console', size: 2, sha256: 'e'.repeat(64), path: 'p/1' }] });
  assert.equal((await exportPack(pack, {}, { sha256 })).ok, false);
  assert.equal((await exportPack(pack, { userInitiated: 'yes' }, { sha256 })).ok, false, 'only a literal true counts');
  const e = await exportPack(pack, { userInitiated: true }, { sha256 });
  assert.equal(e.ok, true);
  assert.equal(e.manifest.packSha256, await sha256(new TextEncoder().encode(e.packJson)));
  assert.deepEqual(e.manifest.artifacts, [{ path: 'p/1', sha256: 'e'.repeat(64) }]);
  assert.equal((await exportPack({ nonsense: 1 }, { userInitiated: true }, { sha256 })).ok, false);
});

test('"Apply anyway": a reason is required; without a helper-confirmed approval it is an unverified write, not a waiver', () => {
  const base = { reason: 'the preview page is down, I checked by hand', treeHash: TH, now: NOW };
  assert.equal(applyAnywayRecord({ ...base, reason: '   ' }).allowed, false);
  assert.equal(applyAnywayRecord({ ...base, treeHash: 'x' }).allowed, false);
  const plain = applyAnywayRecord(base);
  assert.deepEqual([plain.allowed, plain.record.kind, plain.waiver], [true, 'unverified-write', null]);
  assert.equal(plain.record.treeHash, TH);
  const approved = { actor: 'mahmoud', expiresAt: new Date(NOW + 3600e3).toISOString(), channel: 'helper-approval', approvalId: 'appr-1' };
  assert.equal(applyAnywayRecord({ ...base, approval: approved }).waiver, null, 'no channel injected: no waiver');
  const w = applyAnywayRecord({ ...base, approval: approved }, { verifyApproval: confirm });
  assert.deepEqual([w.record.kind, w.waiver.checkId, w.waiver.treeHash], ['waived-write', V5_GATE_ID, TH]);
  assert.equal(applyAnywayRecord({ ...base, approval: { ...approved, approvalId: 'forged' } }, { verifyApproval: confirm }).waiver, null);
});

test('Q8 flaky pass: repeatRuns is off by default; with it on, differing states read inconclusive', async () => {
  const spec = NODE_SPEC('/r');
  let n = 0;
  const flaky = async () => { n += 1; return n % 2 ? { exitCode: 0, output: '# tests 1\n# pass 1\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\nTAP version 13\nok 1 - a\n1..1\n' } : { exitCode: 1, output: '# tests 1\n# pass 0\n# fail 1\n# cancelled 0\n# skipped 0\n# todo 0\nTAP version 13\nnot ok 1 - a\n1..1\n' }; };
  const off = await runWithRepeats(spec, { run: flaky, testFiles: [] });
  assert.equal(n, 1, 'default: one run');
  assert.ok(!(off.result.findings || []).some((f) => f.kind === 'repeat-runs'));
  n = 0;
  const on = await runWithRepeats(spec, { run: flaky, testFiles: [] }, { repeatRuns: 3 });
  assert.equal(n, 3);
  assert.equal(on.result.state, 'inconclusive');
  assert.match(on.result.reason, /flaky \(Q8\)/);
  const steady = await runWithRepeats(spec, { run: async () => ({ exitCode: 1, output: '# tests 1\n# pass 0\n# fail 1\n# cancelled 0\n# skipped 0\n# todo 0\nTAP version 13\nnot ok 1 - a\n1..1\n' }), testFiles: [] }, { repeatRuns: 2 });
  assert.equal(steady.result.state, 'fail');
  assert.ok(steady.result.findings.some((f) => f.kind === 'repeat-runs' && /not a proof of no flakiness/.test(f.message)));
});

test('repeatability, recorded: the same tree and environment give the same verdict, the same decision and the same output hashes', async () => {
  const runs = () => goodRuns();
  const a = await build({ runs: runs() }); const b = await build({ runs: runs() });
  assert.deepEqual([a.pack.decision, a.pack.logs.map((l) => l.sha256), a.pack.commands, a.pack.treeHash], [b.pack.decision, b.pack.logs.map((l) => l.sha256), b.pack.commands, b.pack.treeHash]);
  assert.deepEqual(a.pack, b.pack, 'whole pack equal when time is injected');
});

test('repeatability, LIVE: the same node --test fixture on one materialised tree through the real runner gives the same verdict twice, and the gate agrees', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qgate-'));
  const files = { 'a.test.js': "import test from 'node:test'; import assert from 'node:assert/strict';\ntest('x', () => assert.equal(1, 1));\n", 'package.json': '{"name":"t","version":"1.0.0","type":"module"}', 'package-lock.json': '{"packages":{"":{"name":"t","version":"1.0.0"}}}' };
  for (const [rel, body] of Object.entries(files)) fs.writeFileSync(path.join(root, rel), body);
  const realRun = async (argv, { cwd }) => { const r = spawnSync(argv[0], argv.slice(1), { cwd, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME, CI: '1' } }); return { exitCode: r.status, stdout: r.stdout, stderr: r.stderr }; };
  const th = await treeHash(files, sha256);
  const onePass = async () => {
    const run = await runCheck(NODE_SPEC(root), { run: realRun, testFiles: ['a.test.js'] });
    const input = mkInput({ runId: 'live', root, plan: extendPlan({ ...plan0 }, Object.keys(files)), runs: [run, ...security(files)], treeHash: th, currentTreeHash: th });
    return { run, built: await buildPack(input, { sha256 }) };
  };
  const one = await onePass(); const two = await onePass();
  assert.equal(one.run.result.state, 'pass');
  assert.deepEqual([two.run.result.state, two.run.result.counts, two.run.command.exitCode], [one.run.result.state, one.run.result.counts, one.run.command.exitCode]);
  assert.equal(one.built.ok, true, JSON.stringify(one.built.problems));
  assert.equal(one.built.pack.decision, 'pass');
  assert.equal(two.built.pack.decision, one.built.pack.decision);
  // honest: real tool output carries durations, so its hash is NOT required to repeat; the pack says so
  assert.ok(one.built.pack.nondeterminism.some((x) => /durations/.test(x)));
  // change the tree after the run: the same pack no longer passes (Q3, end to end)
  fs.writeFileSync(path.join(root, 'a.test.js'), files['a.test.js'] + '// edited\n');
  const now = await treeHash({ ...files, 'a.test.js': fs.readFileSync(path.join(root, 'a.test.js'), 'utf8') }, sha256);
  assert.equal(qualityGate(extendPlan(plan0, Object.keys(files)), one.built.pack, { treeHash: now }, { now: NOW }).decision, 'fail');
});

test('repo evidence writer: writes a valid pack under docs/TEST_EVIDENCE/P6 only, refuses invalid packs, unsafe run ids and secret-shaped content', async () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'qrepo-'));
  const { pack } = await build({ runId: 'p6-demo.1' });
  const w = writeRepoEvidence(repo, pack);
  assert.equal(w.ok, true);
  assert.ok(w.file.endsWith(path.join('docs', 'TEST_EVIDENCE', 'P6', 'p6-demo.1.json')));
  assert.equal(w.sha256, crypto.createHash('sha256').update(fs.readFileSync(w.file)).digest('hex'));
  assert.equal(writeRepoEvidence(repo, { ...pack, runId: '../escape' }).ok, false);
  assert.equal(writeRepoEvidence(repo, { ...pack, runId: '.hidden' }).ok, false);
  assert.equal(writeRepoEvidence(repo, { nonsense: 1 }).ok, false);
  const leaky = { ...pack, runId: 'leak', openRisks: [`token = "${KEY}"`] };
  const lr = writeRepoEvidence(repo, leaky);
  assert.equal(lr.ok, false);
  assert.ok(!fs.existsSync(path.join(repo, 'docs', 'TEST_EVIDENCE', 'P6', 'leak.json')));
  assert.ok(!JSON.stringify(lr).includes(KEY));
});

test('review B1: the gate and the waiver check refuse to run without a clock value, so an expired or 10-year waiver cannot pass', async () => {
  const clean = await build();
  assert.equal(qualityGate(plan(), clean.pack, { treeHash: TH }, {}).decision, 'fail', 'even a waiver-free pack: no clock, no pass');
  assert.equal(qualityGate(plan(), clean.pack, { treeHash: TH }, { now: NOW }).decision, 'pass', 'control');
  const failing = [{ result: testResult({ state: 'fail', reason: '1 failed', exitCode: 1, counts: { total: 1, passed: 0, failed: 1, skipped: 0, todo: 0, unit: 'executed test' } }), command: { ...testCmd(), exitCode: 1 }, output: 'x' }, ...security()];
  const expired = approval({ expiresAt: new Date(NOW - 1000).toISOString() });
  const tenYears = approval({ expiresAt: new Date(NOW + 3650 * 24 * 3600e3).toISOString() });
  for (const w of [expired, tenYears]) {
    const withClock = await build({ runs: failing, waivers: [w] }, { verifyApproval: confirm });
    assert.equal(withClock.pack.decision, 'fail', 'control: with the clock it fails');
    const g = qualityGate(plan(), { ...withClock.pack, waivers: [w] }, { treeHash: TH }, { verifyApproval: confirm });
    assert.notEqual(g.decision, 'pass', 'without now it must not pass');
    assert.ok(g.reasons.some((x) => /no clock value/.test(x)));
    assert.match(validateWaiver(w, { treeHash: TH, now: undefined, resultIds: ['test'], verifyApproval: confirm }).why, /no clock value/);
    for (const bad of [NaN, '2026-12-01', null]) assert.equal(validateWaiver(approval(), { treeHash: TH, now: bad, resultIds: ['test'], verifyApproval: confirm }).valid, false);
  }
});

test('review B2: a plan without required check ids (buildTestPlan output) is refused by buildPack and fails the gate; the secret layer cannot be lost by forgetting extendPlan', async () => {
  const leakyFiles = { ...FILES, 'src/k.js': `const k = "${KEY}";\n` };
  const runs = [{ result: testResult(), command: testCmd(), output: '' }, ...security(leakyFiles)];
  assert.equal(runs[1].result.state, 'fail', 'the scan result in the pack is a fail');
  const unextended = await buildPack(mkInput({ plan: plan0, runs }), { sha256 });
  assert.equal(unextended.ok, false);
  assert.ok(unextended.problems.some((x) => /no required check ids: apply extendPlan first/.test(x)));
  assert.equal((await buildPack(mkInput({ plan: { ...plan0, requiredIds: [] }, runs }), { sha256 })).ok, false);
  const ext = await buildPack(mkInput({ runs }), { sha256 });
  assert.equal(ext.ok, true);
  assert.equal(ext.pack.decision, 'fail', 'with the extended plan the same runs fail');
  const direct = qualityGate(plan0, ext.pack, { treeHash: TH }, { now: NOW });
  assert.equal(direct.decision, 'fail');
  assert.ok(direct.reasons.some((x) => /no required check ids/.test(x)));
});

test('gate: two results sharing one id fail; "Apply anyway" without a clock value is refused, not thrown', async () => {
  const { pack } = await build();
  const dup = { ...pack, results: [...pack.results, { ...pack.results[0] }] };
  const g = qualityGate(plan(), dup, { treeHash: TH }, { now: NOW });
  assert.equal(g.decision, 'fail');
  assert.ok(g.reasons.some((x) => /two results share one id/.test(x)));
  const r = applyAnywayRecord({ reason: 'checked by hand', treeHash: TH });
  assert.equal(r.allowed, false);
  assert.match(r.why, /no clock value/);
  assert.equal(applyAnywayRecord({ reason: 'x', treeHash: TH, now: NaN }).allowed, false);
});
