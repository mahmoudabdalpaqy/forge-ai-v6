// P6 slice 4: scenario runner proven (a) with a scripted adapter, mutation-style, and (b) LIVE against headless Chrome through
// playwright-core in this Node harness. The in-app adapter has no real browser path and is not claimed. Live tests skip visibly.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { validateScenario, runScenario, createUnavailableAdapter, ARTIFACT_KINDS } from '../../packages/quality/browser.js';
import { createPlaywrightAdapter, CHROME_CANDIDATES } from '../../packages/quality/browser-playwright.js';
import { clickTestToResult } from '../../packages/quality/click-test.js';
import { validateCheckResult } from '../../packages/quality/index.js';
import { createForgeRuntime } from '../helpers/fixtures.js';

const sha256 = async (b) => crypto.createHash('sha256').update(b).digest('hex');
const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]);
const goodCap = (over = {}) => ({ screenshot: PNG, console: [], pageErrors: [], failedRequests: [], visibleText: 'Hello', url: 'http://127.0.0.1:1/', ...over });
const adapterOf = (caps, over = {}) => { let i = 0; return { available: true, async open() {}, async act() { if (over.actError) throw new Error(over.actError); }, async capture() { const c = caps[Math.min(i++, caps.length - 1)]; if (c instanceof Error) throw c; return c; }, async close() { over.closed && over.closed(); }, ...over.extra }; };
const sc = (steps, over = {}) => ({ id: 's1', url: 'http://127.0.0.1:8080/', steps, ...over });
const stored = [];
const deps = { sha256, writeArtifact: async (n) => { stored.push(n); return `/art/${n}`; } };

test('scenario validation: a remote URL, no steps, an unknown action or a missing selector is refused before any browser starts', async () => {
  for (const bad of [sc([{ action: 'click', selector: '#a' }], { url: 'https://example.com/' }), sc([]), sc([{ action: 'drag' }]), sc([{ action: 'click' }]), sc([{ action: 'fill', selector: '#a' }]), null]) {
    assert.ok(validateScenario(bad).length, JSON.stringify(bad));
  }
  let opened = 0;
  const r = await runScenario(sc([]), { available: true, async open() { opened++; }, async act() {}, async capture() {}, async close() {} }, deps);
  assert.equal(r.result.state, 'not-run');
  assert.equal(r.result.cause, 'policy-refusal');
  assert.equal(opened, 0);
});

test('a missing browser is not-run tool-missing and says it is not a pass; the unavailable adapter returns no evidence', async () => {
  const r = await runScenario(sc([{ action: 'click', selector: '#a' }]), createUnavailableAdapter('no chrome here'), deps);
  assert.equal(r.result.state, 'not-run');
  assert.equal(r.result.cause, 'tool-missing');
  assert.match(r.result.reason, /not a pass/);
  assert.deepEqual(validateCheckResult(r.result), []);
  assert.equal(r.artifacts.length, 0);
});

test('a passing step produces all five artifacts, each hashed and sized, and the result validates', async () => {
  let closed = 0;
  const r = await runScenario(sc([{ action: 'click', selector: '#a', expect: { text: 'Hello' } }]), adapterOf([goodCap()], { closed: () => closed++ }), deps);
  assert.equal(r.result.state, 'pass');
  assert.deepEqual(validateCheckResult(r.result), []);
  assert.deepEqual(r.artifacts.map((a) => a.kind).sort(), [...ARTIFACT_KINDS].sort());
  for (const a of r.artifacts) { assert.match(a.sha256, /^[0-9a-f]{64}$/); assert.ok(a.size > 0 || a.kind !== 'screenshot'); }
  assert.equal(r.artifacts.find((a) => a.kind === 'screenshot').sha256, crypto.createHash('sha256').update(PNG).digest('hex'));
  assert.equal(closed, 1, 'the browser is always closed');
  assert.ok(r.result.findings.some((f) => f.kind === 'screenshot-not-redacted'), 'the screenshot limit is stated in the result');
});

test('a step without its artifact is inconclusive, never pass: each missing artifact kind is caught', async () => {
  for (const [k, cap] of [['screenshot', goodCap({ screenshot: undefined })], ['console', goodCap({ console: undefined })], ['page-errors', goodCap({ pageErrors: undefined })], ['failed-requests', goodCap({ failedRequests: undefined })], ['visible-text', goodCap({ visibleText: undefined })]]) {
    const r = await runScenario(sc([{ action: 'click', selector: '#a' }]), adapterOf([cap]), deps);
    assert.equal(r.result.state, 'inconclusive', k);
    assert.match(r.result.reason, new RegExp(k));
  }
  const noCap = await runScenario(sc([{ action: 'click', selector: '#a' }]), adapterOf([new Error('crashed')]), deps);
  assert.equal(noCap.result.state, 'inconclusive');
});

test('an uncaught page error, a failed action and an unmet expectation fail the scenario; console errors and failed requests are recorded findings only', async () => {
  const one = (cap, over, expect) => runScenario(sc([{ action: 'click', selector: '#a', expect }]), adapterOf([cap], over), deps);
  assert.equal((await one(goodCap({ pageErrors: ['TypeError: x'] }))).result.state, 'fail');
  assert.equal((await one(goodCap(), { actError: 'selector not found' })).result.state, 'fail');
  assert.equal((await one(goodCap(), {}, { text: 'Goodbye' })).result.state, 'fail');
  assert.equal((await one(goodCap(), {}, { notText: 'Hello' })).result.state, 'fail');
  assert.equal((await one(goodCap(), {}, { urlIncludes: 'nope' })).result.state, 'fail');
  const soft = await one(goodCap({ console: [{ type: 'error', text: 'e' }], failedRequests: ['GET /x: HTTP 404'] }));
  assert.equal(soft.result.state, 'pass');
  assert.ok(soft.result.findings.some((f) => f.kind === 'console-errors') && soft.result.findings.some((f) => f.kind === 'failed-requests'));
  assert.equal((await one(goodCap({ failedRequests: ['GET /x: HTTP 404'] }), {}, { noFailedRequests: true })).result.state, 'fail');
  const failed = await one(goodCap({ pageErrors: ['boom'] }));
  assert.deepEqual(validateCheckResult(failed.result), []);
});

test('text artifacts are redacted BEFORE hashing and storage: a secret in visible text, console and an error never reaches the stored bytes', async () => {
  const secret = 'sk-' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6';
  const writes = [];
  const r = await runScenario(sc([{ action: 'click', selector: '#a', expect: { noPageErrors: false } }]), adapterOf([goodCap({ visibleText: `token ${secret}`, console: [{ type: 'log', text: `key=${secret}` }], pageErrors: [`bad ${secret}`] })]), { sha256, writeArtifact: async (n, bytes) => { writes.push(Buffer.from(bytes).toString('latin1')); return n; } });
  assert.ok(writes.length === 5);
  assert.ok(writes.every((w) => !w.includes(secret)), 'no stored artifact contains the secret');
  assert.ok(r.artifacts.filter((a) => a.kind !== 'screenshot').some((a) => a.redactions > 0));
});

test('a browser session that throws mid-run is an error (the browser is still closed), not a pass and not a silent drop', async () => {
  let closed = 0;
  const r = await runScenario(sc([{ action: 'click', selector: '#a' }]), { available: true, async open() { throw new Error('launch failed'); }, async act() {}, async capture() {}, async close() { closed++; } }, deps);
  assert.equal(r.result.state, 'error');
  assert.equal(closed, 1);
  assert.deepEqual(validateCheckResult(r.result), []);
});

test('click-test wrapper: the REAL V5 clickErrors output (app13 in the V5 runtime) maps to a click-test result; errors fail, zero controls is inconclusive, a timeout is not a pass', async () => {
  const rt = createForgeRuntime();
  try {
    const run = (msgs) => rt.run(`clickErrors(${JSON.stringify(msgs)})`);
    const good = run(['CLICKTEST 2 elements (skipped 1)', 'CLICKSKIP x (reason)', 'CLICK #1 A', 'CLICKOK #1 A', 'CLICK #2 B', 'CLICKOK #2 B']);
    const secret = 'sk-' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6';
    const writes = [];
    const w = await clickTestToResult('ct2', run([`CLICKTEST 1 elements`, `CLICK #1 key=${secret}`, `CLICKOK #1 key=${secret}`]), { sha256, writeArtifact: async (n, b) => { writes.push([n, Buffer.from(b).toString('utf8')]); return `/art/${n}`; } });
    assert.equal(writes.length, 1, 'the log is stored through the writer');
    assert.ok(!writes[0][1].includes(secret), 'the stored log is redacted');
    assert.equal(w.artifacts[0].sha256, crypto.createHash('sha256').update(writes[0][1]).digest('hex'), 'the hash is of the REDACTED bytes that were stored');
    assert.ok(w.artifacts[0].redactions > 0);
    assert.equal(w.artifacts[0].path, '/art/ct2/click-log');
    const g = await clickTestToResult('ct', good, { sha256 });
    assert.equal(g.result.state, 'pass');
    assert.deepEqual([g.result.counts.total, g.result.counts.passed, g.result.counts.skipped], [3, 2, 1], 'skipped controls are counted as skipped, not as exercised');
    assert.deepEqual(validateCheckResult(g.result), []);
    assert.equal(g.artifacts[0].kind, 'click-log');
    assert.ok(g.result.findings.some((f) => f.kind === 'click-skipped'));
    const bad = await clickTestToResult('ct', run(['CLICKTEST 2 elements', 'CLICK #1 A', 'ERROR boom', 'CLICK #2 B', 'CLICKOK #2 B']));
    assert.equal(bad.result.state, 'fail');
    assert.deepEqual(validateCheckResult(bad.result), []);
    assert.equal((await clickTestToResult('ct', run(['CLICKTEST 0 elements (skipped 3)']))).result.state, 'inconclusive');
    assert.equal((await clickTestToResult('ct', run(['CLICKTEST 3 elements', 'CLICK #1 A', 'CLICKOK #1 A', 'CLICKTIMEOUT 1/3']))).result.state, 'inconclusive');
    assert.equal((await clickTestToResult('ct', null)).result.state, 'inconclusive');
  } finally { rt.destroy(); }
});

const HAVE_BROWSER = CHROME_CANDIDATES.some((p) => fs.existsSync(p));
const serve = (html) => new Promise((resolve) => { const s = http.createServer((q, r) => { if (q.url === '/missing.png') { r.statusCode = 404; r.end(); return; } r.setHeader('content-type', 'text/html'); r.end(html); }); s.listen(0, '127.0.0.1', () => resolve(s)); });
const PAGE = '<!doctype html><title>t</title><button id="b" onclick="document.getElementById(\'o\').textContent=\'clicked\'">Go</button><div id="o">idle</div><input id="i"><img src="/missing.png"><script>console.log("hi")</script>';

test('LIVE headless Chrome via playwright-core: a real click changes the page, every artifact is real and hashed, and the same scenario fails when the expectation is wrong', { skip: !HAVE_BROWSER && 'no installed Chrome on this machine: the real adapter is unproven here' }, async () => {
  const srv = await serve(PAGE);
  try {
    const url = `http://127.0.0.1:${srv.address().port}/`;
    const run = async (expectText) => { const a = await createPlaywrightAdapter(); assert.equal(a.available, true); return runScenario({ id: 'live', url, steps: [{ action: 'click', selector: '#b', expect: { text: expectText } }, { action: 'fill', selector: '#i', value: 'abc' }] }, a, deps); };
    const ok = await run('clicked');
    assert.equal(ok.result.state, 'pass', ok.result.reason);
    assert.equal(ok.artifacts.length, 10, 'five artifacts for each of two steps');
    const shot = ok.artifacts.find((a) => a.kind === 'screenshot');
    assert.ok(shot.size > 500, 'a real PNG, not a placeholder');
    assert.ok(ok.result.findings.some((f) => f.kind === 'failed-requests'), 'the real 404 for /missing.png was observed');
    const wrong = await run('never shown');
    assert.equal(wrong.result.state, 'fail');
  } finally { srv.close(); }
});

test('LIVE headless Chrome: a real uncaught page error fails the scenario; a selector that does not exist fails it; neither passes', { skip: !HAVE_BROWSER && 'no installed Chrome on this machine' }, async () => {
  const srv = await serve('<!doctype html><button id="b" onclick="throw new Error(\'real boom\')">Go</button>');
  try {
    const url = `http://127.0.0.1:${srv.address().port}/`;
    const a = await createPlaywrightAdapter({ timeoutMs: 1500 });
    const err = await runScenario({ id: 'e', url, steps: [{ action: 'click', selector: '#b' }] }, a, deps);
    assert.equal(err.result.state, 'fail');
    assert.match(err.result.reason, /page error/);
    const a2 = await createPlaywrightAdapter({ timeoutMs: 1500 });
    const none = await runScenario({ id: 'n', url, steps: [{ action: 'click', selector: '#nope' }] }, a2, deps);
    assert.equal(none.result.state, 'fail');
  } finally { srv.close(); }
});

test('LIVE: a browser path that does not exist gives an unavailable adapter and not-run tool-missing, with nothing started - never a pass', async () => {
  const a = await createPlaywrightAdapter({ executablePath: '/nonexistent/chrome' });
  assert.equal(a.available, false);
  const r = await runScenario(sc([{ action: 'click', selector: '#a' }]), a, deps);
  assert.equal(r.result.state, 'not-run');
  assert.equal(r.result.cause, 'tool-missing');
});
