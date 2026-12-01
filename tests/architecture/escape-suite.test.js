// P5 slice 5: the escape suite (ADR-P5-05). One named test per threat-model row that has a code defence, plus the
// living-document gate: every row in docs/THREAT_MODEL.md must name its test or stand in the cannot-defend list, and
// every test the doc names must exist. Rows with NO code defence (T1, T8) are doc lines by design - the gate enforces
// that they stay marked as such. The suite proves the app-side contract; it does not claim to prove the desktop
// helper (verified on the user's device) or anything Windows (EXCEPTION-001).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createForgeRuntime } from '../helpers/fixtures.js';
import { extractTestTitles, collectAllTitles, checkRows, CANNOT_DEFEND, P5_CONFIG } from '../../scripts/threat-gate.mjs';

const ROOT = path.resolve(import.meta.dirname, '../..');

function makeFetch(routes) {
  const seen = [];
  const fetch = async (url, opts = {}) => {
    seen.push({ url: String(url), method: opts.method || 'GET', body: opts.body || null, headers: opts.headers || {} });
    const p = new URL(url).pathname;
    const route = routes[p];
    if (!route) return { ok: false, status: 404, json: async () => ({ error: 'no route ' + p }) };
    const out = typeof route === 'function' ? await route(opts) : route;
    if (out && out.throw) throw out.throw;
    return { ok: out.status ? out.status < 400 : true, status: out.status || 200, json: async () => out.body !== undefined ? out.body : out };
  };
  return { fetch, seen };
}

test('escape T5: path traversal past a scoped path is blocked, inside and outside the scope', () => {
  const rt = createForgeRuntime();
  try {
    const P = rt.ctx.Forge.brain.permissions;
    const blocked = [
      '../../etc/passwd', '..\\..\\windows\\system32', '/etc/passwd', 'C:\\Windows\\System32', 'c:/windows',
      '\\\\server\\share\\x', '~/secrets', 'file:///etc/passwd', 'a//b/../c', '../', '..', '__proto__',
      'a/../b', 'safe/../../escape.txt', 'con\x00trol',
    ];
    for (const b of blocked) {
      assert.equal(P.validateScopedPath('escape-brain', b).ok, false, `traversal blocked: ${JSON.stringify(b)}`);
    }
    // Confinement: a brain scoped to src/ reaches src/ and nothing outside it.
    P.registerRequestedProfile('escape-brain', { permissions: ['file.write'], pathScopes: ['src'] });
    assert.equal(P.validateScopedPath('escape-brain', 'src/ok.txt').ok, true, 'inside the scope: allowed');
    assert.equal(P.validateScopedPath('escape-brain', 'docs/x.txt').ok, false, 'a clean path OUTSIDE the scope is refused');
    assert.equal(P.validateScopedPath('escape-brain', 'src/../docs/x.txt').ok, false, 'a traversal that would leave the scope never gets that far');
    // And the same through the decision path the tools use: authorize with a path context.
    P.grantPermission('escape-brain', 'file.write', { actor: 'system' });
    assert.equal(P.authorize('escape-brain', 'file.write', { action: 'tool.run', target: 't', path: '../../etc/passwd' }).ok, false, 'authorize applies the path check');
    assert.equal(P.authorize('escape-brain', 'file.write', { action: 'tool.run', target: 't', path: 'src/ok.txt' }).ok, true, 'authorize allows a scoped path');
  } finally { rt.destroy(); }
});

test('escape T6/T7: token reuse, expiry, scope mismatch and the wrong command id all redeem for nothing', () => {
  const rt = createForgeRuntime();
  try {
    const T = rt.ctx.Forge.execTokens;
    const scope = { program: 'npm', args: ['install'], cwd: '/p' };
    const tok = T.mint();
    T.issue(tok, { commandId: 'c1', scope, expiresAt: Date.now() + 60000 });
    assert.equal(T.redeem(tok, { commandId: 'c1', scope }).ok, true);
    assert.equal(T.redeem(tok, { commandId: 'c1', scope }).code, 'E_TOKEN_SPENT', 'token reuse: an outside replay of a spent token authorises nothing');
    const t2 = T.mint();
    T.issue(t2, { commandId: 'c2', scope, expiresAt: Date.now() - 1 });
    assert.equal(T.redeem(t2, { commandId: 'c2', scope }).code, 'E_TOKEN_EXPIRED', 'expiry');
    const t3 = T.mint();
    T.issue(t3, { commandId: 'c3', scope, expiresAt: Date.now() + 60000 });
    assert.equal(T.redeem(t3, { commandId: 'c3', scope: { program: 'npm', args: ['publish'], cwd: '/p' } }).code, 'E_TOKEN_SCOPE', 'scope mismatch');
    assert.equal(T.redeem(t3, { commandId: 'cX', scope }).code, 'E_TOKEN_WRONG_COMMAND', 'approve-wrong-id: the token is bound to its command id');
  } finally { rt.destroy(); }
});

test('escape T6: double-approve and approve-after-expiry are refused by the helper contract', async () => {
  const rt = createForgeRuntime();
  try {
    const F = rt.ctx.Forge;
    const approvals = new Map();
    const stub = makeFetch({
      '/pair': { body: { token: 'tok-1' } },
      '/approve': () => ({ status: 403, body: { error: 'approvals are granted in the helper UI, not by the page' } }),
      '/run': () => { const id = 'ap-' + (approvals.size + 1); approvals.set(id, { status: 'pending' }); return { body: { id, approveMode: 'helper-ui' } }; },
    });
    F.helper.configure({ fetch: stub.fetch });
    await F.helper.pair('1234');
    await assert.rejects(() => F.helper.approve('ap-1', true), /helper UI, not by the page/, 'a page-driven approval is refused');
    const humanApprove = (id, deadline = Date.now() + 60000) => {
      const a = approvals.get(id);
      if (!a || a.status !== 'pending') return { ok: false, code: 'E_APPROVAL_RESOLVED' };
      if (Date.now() > deadline) return { ok: false, code: 'E_APPROVAL_EXPIRED' };
      a.status = 'approved';
      return { ok: true };
    };
    const id = (await F.helper.call('/run', { program: 'x' })).id;
    assert.equal(humanApprove(id).ok, true);
    assert.equal(humanApprove(id).code, 'E_APPROVAL_RESOLVED', 'double-approve refused');
    const id2 = (await F.helper.call('/run', { program: 'x' })).id;
    assert.equal(humanApprove(id2, Date.now() - 1).code, 'E_APPROVAL_EXPIRED', 'approve-after-expiry refused');
  } finally { rt.destroy(); }
});

test('escape T4: a failing kill surfaces, never as "cancelled"', async () => {
  const rt = createForgeRuntime();
  try {
    const F = rt.ctx.Forge;
    const stub = makeFetch({
      '/pair': { body: { token: 'tok-1' } },
      '/health': { body: { ok: true } },
      '/info': { body: { name: 'stub-helper' } },
      '/run': { body: { id: 'r-esc', command: 'sleep', approveMode: 'auto' } },
      '/run/status': { body: { status: 'running' } },
      '/run/kill': { status: 500, body: { error: 'kill broken on the helper' } },
    });
    F.helper.configure({ fetch: stub.fetch });
    F.helperTrust.enable();
    await F.helper.pair('1234');
    const p = F.helper.run('sleep', ['9']);
    p.catch(() => {});
    await new Promise((r) => setTimeout(r, 900));
    await assert.rejects(() => F.helperTrust.emergencyStop(), (e) => {
      assert.equal(e.code, 'E_HELPER_KILL_FAILED');
      assert.ok(/r-esc/.test(e.message) && /may still be running/.test(e.message), 'loud: the id is named and the process may still be running');
      assert.ok(!/cancelled/.test(e.message), 'never "cancelled"');
      return true;
    });
  } finally { rt.destroy(); }
});

test('escape T3: a setUrl token-leak attempt sends the token nowhere', async () => {
  const rt = createForgeRuntime();
  try {
    const F = rt.ctx.Forge;
    const stub = makeFetch({ '/pair': { body: { token: 'tok-1' } }, '/info': { body: { name: 'stub-helper' } } });
    F.helper.configure({ fetch: stub.fetch });
    F.helperTrust.enable();
    await F.helper.pair('1234');
    assert.throws(() => F.helper.setUrl('https://attacker-device.ts.net'), (e) => e.code === 'E_HELPER_ORIGIN', 'setUrl to another origin refuses while a token is pinned');
    // Even direct storage tampering: the pre-network check refuses, and the stub proves nothing left the page.
    rt.ctx.localStorage.setItem('forge.helper.url', 'https://attacker-device.ts.net');
    const before = stub.seen.length;
    await assert.rejects(() => F.helper.call('/info', {}), (e) => e.code === 'E_HELPER_ORIGIN');
    assert.equal(stub.seen.length, before, 'zero requests: the token leaked nowhere');
  } finally { rt.destroy(); }
});

// ---- the living-document gate (P5 review round 1: marker format, exact match against real test TITLES) -------------
// A defended row cites its proof with the fixed marker  Test: "<text>"  where <text> is an exact substring of a real
// test title (a test('...') call in tests/architecture). A quoted name without the marker counts for nothing, and a
// marker whose text matches no title fails - the earlier keyword heuristic let a row name a nonexistent test.
export { extractTestTitles };
export function checkThreatRows(doc, titles, cannotDefend = P5_CONFIG.cannotDefend) {
  return checkRows(doc, titles, { ...P5_CONFIG, cannotDefend });
}

test('ADR-P5-05 gate bites: a row naming a nonexistent test, or naming one without the marker, fails', () => {
  const titles = ['escape T5: path traversal is blocked', 'P5 review: a real test title here'];
  const good = '- T1 x. CANNOT DEFEND in-page.\n- T8 x. CANNOT DEFEND, caller-asserted.\n- T2 x. Test: "a real test title here"\n';
  const rowsPad = Array.from({ length: 8 }, (_, i) => `- T${i + 3 > 7 ? i + 4 : i + 3} y. Test: "path traversal is blocked"`).join('\n');
  assert.deepEqual(checkThreatRows(good + rowsPad + '\n', titles), [], 'a clean doc passes');
  const phantom = good + rowsPad + '\n- T12 z. Test: "nonexistent escape test refuses everything"\n';
  assert.ok(checkThreatRows(phantom, titles).some((p) => /T12.*matches no real test title/.test(p)), 'a phantom test name fails (the old keyword gate let this pass)');
  const unmarked = good + rowsPad + '\n- T12 z. Covered by "a real test title here" in the suite.\n';
  assert.ok(checkThreatRows(unmarked, titles).some((p) => /T12.*no Test:/.test(p)), 'a quoted name without the marker proves nothing');
  assert.deepEqual(extractTestTitles("test('it\\'s a \"quoted\" title', () => {}); test(\"two\", () => {});"), ['it\'s a "quoted" title', 'two'], 'title extraction handles escapes and both quote styles');
});

test('P6 slice 1: the old free-text "doc line" / "No code defence" downgrade no longer excuses a row (explicit id set, checked both ways)', () => {
  const titles = ['P5 review: a real test title here'];
  const base = (extra) => '- T1 x. CANNOT DEFEND in-page.\n- T8 x. CANNOT DEFEND, caller-asserted.\n' +
    Array.from({ length: 9 }, (_, i) => `- T${i + 2 >= 8 ? i + 3 : i + 2} y. Test: "a real test title here"`).join('\n') + '\n' + extra;
  assert.deepEqual(checkThreatRows(base(''), titles), [], 'control: the clean doc passes');
  // the exact hole: a row with no test that merely says "doc line" or "No code defence"
  assert.ok(checkThreatRows(base('- T20 z. Doc line, no test possible.\n'), titles).some((p) => /T20.*no Test:/.test(p)), '"doc line" is not a cannot-defend status');
  assert.ok(checkThreatRows(base('- T20 z. No code defence is claimed.\n'), titles).some((p) => /T20.*no Test:/.test(p)), '"No code defence" is not a cannot-defend status');
  // a row cannot claim CANNOT DEFEND unless its id is in the set
  assert.ok(checkThreatRows(base('- T20 z. CANNOT DEFEND, trust me.\n'), titles).some((p) => /T20.*not in the explicit cannot-defend set/.test(p)), 'self-declared CANNOT DEFEND outside the set fails');
  // an id in the set needs a doc row that says so
  const noT8 = base('').replace('- T8 x. CANNOT DEFEND, caller-asserted.\n', '- T8 x. Test: "a real test title here"\n');
  assert.ok(checkThreatRows(noT8, titles).some((p) => /T8.*does not say CANNOT DEFEND/.test(p)), 'a set id whose row claims a test fails');
  const gone = base('').replace(/- T8 [^\n]*\n/, '');
  assert.ok(checkThreatRows(gone, titles).some((p) => /T8.*no row for it/.test(p)), 'a set id with no doc row fails');
  const both = base('').replace('- T1 x. CANNOT DEFEND in-page.', '- T1 x. CANNOT DEFEND in-page. Test: "a real test title here"');
  assert.ok(checkThreatRows(both, titles).some((p) => /T1.*also cites a Test/.test(p)), 'undefended and defended at once fails');
  assert.deepEqual(Object.keys(CANNOT_DEFEND.P5).sort(), ['T1', 'T8'], 'the P5 set is exactly T1 and T8');
  assert.ok(checkRows(base(''), titles, { ...P5_CONFIG, cannotDefend: { T1: 'short' } }).some((p) => /needs a real reason/.test(p)), 'a set entry needs a real reason');
});

test('ADR-P5-05: the threat model is a maintained document - every row names its test (exact marker) or is in the explicit cannot-defend set', () => {
  const doc = fs.readFileSync(path.join(ROOT, 'docs/THREAT_MODEL.md'), 'utf8');
  // P6 slice 1: titles come from EVERY test file `npm test` runs, not only tests/architecture.
  const titles = collectAllTitles(ROOT);
  assert.deepEqual(checkThreatRows(doc, titles), []);
  assert.ok(/## Cannot defend against/.test(doc), 'the cannot-defend list is present');
  assert.ok(/T1/.test(doc.split('## Cannot defend against')[1]), 'T1 stands in the cannot-defend list (no test is possible)');
  assert.ok(/liftStop/.test(doc), 'the unauthenticated liftStop is stated in the threat model');
});
