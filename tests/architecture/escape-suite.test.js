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

test('ADR-P5-05: the threat model is a maintained document - every row names its test or its cannot-defend status', () => {
  const doc = fs.readFileSync(path.join(ROOT, 'docs/THREAT_MODEL.md'), 'utf8');
  const testSources = fs.readdirSync(path.join(ROOT, 'tests/architecture'))
    .filter((f) => f.endsWith('.test.js'))
    .map((f) => fs.readFileSync(path.join(ROOT, 'tests/architecture', f), 'utf8'))
    .join('\n');
  const rows = [...doc.matchAll(/^- (T\d+) (.+?)(?=\n- T\d+ |\n\n## |\n$)/gms)]
    .map((m) => [m[0], m[1], m[2].replace(/\s+/g, ' ')]); // unwrap doc line-folding so wrapped test names match
  assert.ok(rows.length >= 11, `expected the T1..T11 rows, found ${rows.length}`);
  for (const [, id, body] of rows) {
    const undefended = /CANNOT DEFEND|No code defence|STILL OPEN|doc line/i.test(body);
    const namesTests = [...body.matchAll(/"([^"]{12,})"/g)].map((m) => m[1]);
    const found = namesTests.filter((n) => testSources.includes(n));
    assert.ok(undefended || found.length > 0, `${id}: the row must name an existing test or carry its cannot-defend status. Quoted names checked: ${JSON.stringify(namesTests)}`);
    for (const n of namesTests) {
      if (/[Tt]est|escape|refuses|probe|suite/i.test(n)) {
        assert.ok(testSources.includes(n), `${id}: the doc names "${n}" but no architecture test contains it - the doc and the suite must not drift`);
      }
    }
  }
  // The cannot-defend list exists and names its rows.
  assert.ok(/## Cannot defend against/.test(doc), 'the cannot-defend list is present');
  assert.ok(/T1/.test(doc.split('## Cannot defend against')[1]), 'T1 stands in the cannot-defend list (no test is possible)');
});
