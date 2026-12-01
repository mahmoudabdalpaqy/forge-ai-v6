// P5 slice 3: helper trust (ADR-P5-03; threat model T2/T3/T4/T6/T7).
// App-side contract proven against a STUB helper only. What the real desktop helper does is verified on the user's
// device (docs/HELPER_TRUST.md ships the contract). Page-callable approve/kill stays a threat row (T2): the only
// claim proven here is the stub refusing a page-driven approval plus the app-side token protocol. Flag off by
// default: every wrapper is a V5 pass-through until forge.helper.trust is on.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createForgeRuntime } from '../helpers/fixtures.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A fetch stub that records every request (URL + headers) and answers per path. */
function makeFetch(routes) {
  const seen = [];
  const fetch = async (url, opts = {}) => {
    seen.push({ url, method: opts.method || 'GET', authorization: (opts.headers && opts.headers.authorization) || null });
    const path = new URL(url).pathname;
    const route = routes[path];
    if (!route) return { ok: false, status: 404, json: async () => ({ error: 'no route ' + path }) };
    const out = typeof route === 'function' ? await route(opts) : route;
    if (out && out.throw) throw out.throw;
    return { ok: out.status ? out.status < 400 : true, status: out.status || 200, json: async () => out.body !== undefined ? out.body : out };
  };
  return { fetch, seen };
}

function pairRoutes(extra = {}) {
  return { '/pair': { body: { token: 'tok-1' } }, '/health': { body: { ok: true } }, '/info': { body: { name: 'stub-helper' } }, ...extra };
}

test('P5 slice 3 (T3): origin pinning and client-side token expiry keep the token off the wrong host', async () => {
  const rt = createForgeRuntime();
  try {
    const F = rt.ctx.Forge;
    const stub = makeFetch(pairRoutes());
    F.helper.configure({ fetch: stub.fetch });
    assert.equal(F.helperTrust.enforcing(), false, 'flag off by default');
    assert.equal(F.helperTrust.enable(), true);
    await F.helper.pair('1234');
    assert.equal(F.helperTrust.pinnedOrigin(), 'http://127.0.0.1:8765');
    await F.helper.call('/info', {});
    assert.ok(stub.seen.some((r) => r.url.endsWith('/info') && r.authorization === 'Bearer tok-1'), 'paired calls carry the token to the paired origin');

    // setUrl to another allowed-looking host refuses outright while a token is pinned.
    assert.throws(() => F.helper.setUrl('https://evil-device.ts.net'), (e) => e.code === 'E_HELPER_ORIGIN');
    assert.equal(F.helper.url(), 'http://127.0.0.1:8765', 'the URL did not move');

    // Direct localStorage tampering does not get the token sent: the check runs before the network.
    rt.ctx.localStorage.setItem('forge.helper.url', 'https://evil-device.ts.net');
    const before = stub.seen.length;
    await assert.rejects(() => F.helper.call('/info', {}), (e) => e.code === 'E_HELPER_ORIGIN');
    assert.equal(stub.seen.length, before, 'no request left the page, so the token cannot leak to the new host');

    // P5-6: the pin is a CLOSURE value, not localStorage - rewriting storage meta AND url together changes nothing.
    rt.ctx.localStorage.setItem('forge.helper.token.meta', JSON.stringify({ origin: 'https://evil-device.ts.net', expiresAt: Date.now() + 1e9 }));
    await assert.rejects(() => F.helper.call('/info', {}), (e) => e.code === 'E_HELPER_ORIGIN');
    assert.equal(stub.seen.length, before, 'meta+url tampered together: still zero requests (the pin is not in storage)');
    rt.ctx.localStorage.setItem('forge.helper.url', 'http://127.0.0.1:8765');

    // Client-side expiry: an expired token is never sent. (Fresh session whose helper says the token is already dead.)
    const rt2 = createForgeRuntime();
    try {
      const F2 = rt2.ctx.Forge;
      const stub2 = makeFetch({ '/pair': { body: { token: 'tok-2' } }, '/health': { body: { ok: true } }, '/info': { body: { name: 'stub-helper', expiresAt: Date.now() - 1000 } } });
      F2.helper.configure({ fetch: stub2.fetch });
      F2.helperTrust.enable();
      await F2.helper.pair('1234');
      const before2 = stub2.seen.length;
      await assert.rejects(() => F2.helper.call('/health', {}), (e) => e.code === 'E_HELPER_TOKEN_EXPIRED');
      assert.equal(stub2.seen.length, before2, 'expired token: no request leaves');
    } finally { rt2.destroy(); }

    // No pin record in this session (a token from before the module loaded / a reload): fail closed.
    const rt3 = createForgeRuntime();
    try {
      const F3 = rt3.ctx.Forge;
      const stub3 = makeFetch(pairRoutes());
      F3.helper.configure({ fetch: stub3.fetch });
      F3.helperTrust.enable();
      rt3.ctx.localStorage.setItem('forge.helper.token', 'leftover-token');
      await assert.rejects(() => F3.helper.call('/info', {}), (e) => e.code === 'E_HELPER_UNPINNED');
    } finally { rt3.destroy(); }

    // Flag off: V5 pass-through - the call reaches the network and answers for itself.
    assert.equal(F.helperTrust.disable(), true);
    await F.helper.call('/info', {});
    assert.ok(stub.seen.length > before, 'flag off: V5 behaviour, the call reaches the network');
  } finally { rt.destroy(); }
});

test('P5 slice 3 (P5-7): a helper-issued expiry on /info beats the client-side default', async () => {
  const rt = createForgeRuntime();
  try {
    const F = rt.ctx.Forge;
    const stub = makeFetch({ '/pair': { body: { token: 'tok-1' } }, '/health': { body: { ok: true } }, '/info': { body: { name: 'stub-helper', expiresAt: Date.now() + 60000 } } });
    F.helper.configure({ fetch: stub.fetch });
    F.helperTrust.enable();
    await F.helper.pair('1234');
    const left = F.helperTrust.tokenExpiresAt() - Date.now();
    assert.ok(left > 30000 && left < 120000, `the stored expiry follows the helper's ~60s, not the 12h default: ${(left / 1000).toFixed(1)}s`);
    // An older helper exposes no expiry: the client-side default stands.
    const rt2 = createForgeRuntime();
    try {
      const F2 = rt2.ctx.Forge;
      const stub2 = makeFetch(pairRoutes());
      F2.helper.configure({ fetch: stub2.fetch });
      F2.helperTrust.enable();
      await F2.helper.pair('1234');
      const left2 = F2.helperTrust.tokenExpiresAt() - Date.now();
      assert.ok(left2 > 11 * 3600000, `no helper expiry: the 12h client-side default stands (${(left2 / 3600000).toFixed(2)}h)`);
    } finally { rt2.destroy(); }
  } finally { rt.destroy(); }
});

test('P5 slice 3: paired() is a live health + token-accepting call, never !!token', async () => {
  const rt = createForgeRuntime();
  try {
    const F = rt.ctx.Forge;
    let down = false;
    const stub = makeFetch({
      '/pair': { body: { token: 'tok-1' } },
      '/health': () => (down ? { throw: new Error('connection refused') } : { body: { ok: true } }),
      '/info': () => (down ? { throw: new Error('connection refused') } : { body: { name: 'stub-helper' } }),
    });
    F.helper.configure({ fetch: stub.fetch });
    await F.helper.pair('1234');
    assert.equal(await F.helperTrust.paired(), true, 'live helper + accepted token = paired');
    down = true;
    assert.equal(F.helper.connected(), true, 'a token still sits in storage (V5 connected() is not pairing)');
    assert.equal(await F.helperTrust.paired(), false, 'helper down: not paired, token or no token');

    // Mutation: a health ping alone must NOT pass paired() - the token-carrying /info call is load-bearing.
    const rt2 = createForgeRuntime();
    try {
      const F2 = rt2.ctx.Forge;
      const stub2 = makeFetch({
        '/pair': { body: { token: 'tok-1' } },
        '/health': { body: { ok: true } },
        '/info': { status: 401, body: { error: 'bad token' } },
      });
      F2.helper.configure({ fetch: stub2.fetch });
      await F2.helper.pair('1234');
      assert.equal(await F2.helperTrust.paired(), false, 'health ok but the token is rejected on /info: not paired');
      assert.ok(stub2.seen.some((r) => r.url.endsWith('/info') && r.authorization === 'Bearer tok-1'), 'the /info check really carried the token');
    } finally { rt2.destroy(); }
  } finally { rt.destroy(); }
});

test('P5 slice 3 (T6/T7): the app-side execution-token protocol - one-time, scope-bound, expiring', () => {
  const rt = createForgeRuntime();
  try {
    const T = rt.ctx.Forge.execTokens;
    const scope = { program: 'node', args: ['build.js'], cwd: '/proj' };
    const tok = T.mint();
    assert.equal(T.issue('', { commandId: 'c1', scope }).ok, false, 'empty token refused at issue');
    assert.equal(T.issue(tok, { scope }).ok, false, 'a grant without a command id refused at issue');
    assert.equal(T.issue(tok, { commandId: 'c1', scope, expiresAt: Date.now() + 60000 }).ok, true);
    assert.equal(T.issue(tok, { commandId: 'c1', scope }).ok, false, 'the same token cannot be recorded twice');

    assert.equal(T.redeem('nope', { commandId: 'c1', scope }).code, 'E_TOKEN_UNKNOWN');
    assert.equal(T.redeem(tok, { commandId: 'c2', scope }).code, 'E_TOKEN_WRONG_COMMAND');
    assert.equal(T.redeem(tok, { commandId: 'c1', scope: { program: 'node', args: ['other.js'], cwd: '/proj' } }).code, 'E_TOKEN_SCOPE');
    assert.equal(T.redeem(tok, { commandId: 'c1', scope }).ok, true, 'the right command, scope and time redeems');
    assert.equal(T.redeem(tok, { commandId: 'c1', scope }).code, 'E_TOKEN_SPENT', 'a spent token redeems for nothing (outside replay authorises nothing)');

    const expired = T.mint();
    T.issue(expired, { commandId: 'c9', scope, expiresAt: Date.now() - 1 });
    assert.equal(T.redeem(expired, { commandId: 'c9', scope }).code, 'E_TOKEN_EXPIRED');
  } finally { rt.destroy(); }
});

test('P5 slice 3 (T2/T6): the stub helper refuses page-driven approvals and approval races', async () => {
  const rt = createForgeRuntime();
  try {
    const F = rt.ctx.Forge;
    // A stub helper whose approval channel is its own UI: POST /approve with the page's bearer token is refused.
    // humanApprove() simulates that UI channel; it issues a one-time scope-bound token through Forge.execTokens.
    const approvals = new Map();
    let nextId = 0;
    const stub = makeFetch({
      '/pair': { body: { token: 'tok-1' } },
      '/approve': () => ({ status: 403, body: { error: 'approvals are granted in the helper UI, not by the page' } }),
      '/run': () => { nextId += 1; const id = 'ap-' + nextId; approvals.set(id, { status: 'pending', requestedAt: Date.now() }); return { body: { id, command: 'node build.js', approveMode: 'helper-ui' } }; },
      '/run/finalize': (opts) => {
        const { id, token, program, args } = JSON.parse(opts.body);
        const a = approvals.get(id);
        if (!a || a.status !== 'approved') return { status: 403, body: { error: 'not approved' } };
        const r = F.execTokens.redeem(token, { commandId: id, scope: { program, args } });
        if (!r.ok) return { status: 403, body: { error: 'token refused: ' + r.code } };
        return { body: { ok: true } };
      },
    });
    F.helper.configure({ fetch: stub.fetch });
    await F.helper.pair('1234');

    // T2: a page-driven approval is refused by the helper, bearer token or not.
    await assert.rejects(() => F.helper.approve('ap-1', true), /helper UI, not by the page/);

    // The human's channel issues a one-time scope-bound token.
    const scope = { program: 'node', args: ['build.js'] };
    const humanApprove = (id, deadline = Date.now() + 60000) => {
      const a = approvals.get(id);
      if (!a) return { ok: false, code: 'E_APPROVAL_UNKNOWN' };
      if (a.status !== 'pending') return { ok: false, code: 'E_APPROVAL_RESOLVED', reason: 'already ' + a.status }; // double-approve
      if (Date.now() > deadline) return { ok: false, code: 'E_APPROVAL_EXPIRED' }; // approve-after-expiry
      a.status = 'approved';
      const token = F.execTokens.mint();
      F.execTokens.issue(token, { commandId: id, scope, expiresAt: Date.now() + 60000 });
      return { ok: true, token };
    };

    const runId = (await F.helper.call('/run', { program: 'node', args: ['build.js'] })).id;
    const grant = humanApprove(runId);
    assert.equal(grant.ok, true);
    assert.equal(humanApprove(runId).code, 'E_APPROVAL_RESOLVED', 'double-approve refused');
    assert.equal(humanApprove(runId, Date.now() - 1).code, 'E_APPROVAL_RESOLVED', 'a resolved approval cannot be re-raced');

    const finalize = (id, token) => F.helper.call('/run/finalize', { id, token, program: 'node', args: ['build.js'] });
    assert.equal((await finalize(runId, grant.token)).ok, true, 'the helper-issued token finalizes its one execution');
    await assert.rejects(() => finalize(runId, grant.token), /E_TOKEN_SPENT/, 'outside replay of the spent token authorises nothing (T7)');

    // approve-wrong-id: a token bound to one command finalizes no other.
    const other = (await F.helper.call('/run', { program: 'node', args: ['build.js'] })).id;
    const g2 = humanApprove(other);
    await assert.rejects(() => F.helper.call('/run/finalize', { id: runId, token: g2.token, program: 'node', args: ['build.js'] }), /E_TOKEN_WRONG_COMMAND/, 'a token is bound to its command id');

    // approve-after-expiry on a fresh pending id.
    const third = (await F.helper.call('/run', { program: 'node', args: ['build.js'] })).id;
    assert.equal(humanApprove(third, Date.now() - 1).code, 'E_APPROVAL_EXPIRED', 'approve-after-expiry refused');
  } finally { rt.destroy(); }
});

test('P5 slice 3 (T4): emergency stop refuses run+writes, keeps reads and the stop button open, and a failed kill is loud', async () => {
  const rt = createForgeRuntime();
  try {
    const F = rt.ctx.Forge;
    const killed = new Set();
    let killBrokenFor = null;
    const stub = makeFetch({
      '/pair': { body: { token: 'tok-1' } },
      '/health': { body: { ok: true } },
      '/info': { body: { name: 'stub-helper' } },
      '/fs/read': { body: { content: 'x' } },
      '/fs/write': { body: { ok: true } },
      '/run': (opts) => { const id = 'r-' + (stub.seen.filter((s) => s.url.endsWith('/run')).length); return { body: { id, command: 'sleep', approveMode: 'auto' } }; },
      '/run/status': (opts) => { const { id } = JSON.parse(opts.body); return { body: killed.has(id) ? { status: 'done', result: { output: '' } } : { status: 'running' } }; },
      '/run/kill': (opts) => { const { id } = JSON.parse(opts.body); if (killBrokenFor === id) return { status: 500, body: { error: 'kill broken on the helper' } }; killed.add(id); return { body: { ok: true } }; },
    });
    F.helper.configure({ fetch: stub.fetch });
    const events = [];
    F.events.on('helper:estop-kill-failed', (d) => events.push(d));
    F.helperTrust.enable();
    await F.helper.pair('1234');

    // A running command the page has seen.
    const p1 = F.helper.run('sleep', ['9']);
    await sleep(900); // one status poll, so the run registered its id
    // JSON-normalized: arrays built inside the runtime carry that realm's prototype, which trips deepStrictEqual.
    assert.deepEqual(JSON.parse(JSON.stringify(F.helperTrust.runningIds())), ['r-1']);

    const report = JSON.parse(JSON.stringify(await F.helperTrust.emergencyStop()));
    assert.deepEqual(report.killed, ['r-1']);
    assert.deepEqual(report.failed, []);
    assert.equal(F.helperTrust.stopped(), true);
    await p1; // the stub answers done after the kill, so the run resolves

    // While stopped: run and writes refuse, reads and the human's approve/kill stay open.
    await assert.rejects(() => F.helper.run('sleep', ['1']), (e) => e.code === 'E_HELPER_ESTOP');
    await assert.rejects(() => F.helper.call('/fs/write', { path: 'a', content: 'b' }), (e) => e.code === 'E_HELPER_ESTOP');
    const before = stub.seen.length;
    await F.helper.call('/fs/read', { path: 'a' });
    assert.ok(stub.seen.length > before, 'reads stay open during the stop (read/plan-only)');
    await F.helper.kill('r-x').then(() => {}, () => {}); // the stop button is never refused by the trust layer

    // Lift, then a run whose kill FAILS: the failure surfaces, never "cancelled".
    assert.equal(F.helperTrust.liftStop(), true);
    killBrokenFor = 'r-2';
    const p2 = F.helper.run('sleep', ['9']);
    p2.catch(() => {}); // handled below via emergencyStop assertions
    await sleep(900);
    await assert.rejects(() => F.helperTrust.emergencyStop(), (e) => {
      assert.equal(e.code, 'E_HELPER_KILL_FAILED');
      assert.ok(/r-2/.test(e.message) && /may still be running/.test(e.message), 'the failed kill names the id and says the process may still be running');
      assert.ok(!/cancelled/.test(e.message), 'a failed kill is never reported as "cancelled"');
      return true;
    });
    assert.deepEqual(JSON.parse(JSON.stringify(F.helperTrust.runningIds())), ['r-2'], 'a failed kill leaves the id in the running set');
    assert.equal(events.length, 1, 'the kill failure is also emitted as an event');
    killBrokenFor = null;
    await F.helper.kill('r-2'); // human retry works; the run can now resolve
    await p2;
  } finally { rt.destroy(); }
});

test('P5 slice 3 (T4): a kill that fails inside run()\'s own timeout path replaces the quiet "cancelled"', async () => {
  const mk = () => makeFetch({
    '/pair': { body: { token: 'tok-1' } },
    '/run': { body: { id: 'r-slow', command: 'sleep', approveMode: 'auto' } },
    '/run/status': { body: { status: 'running' } },
    '/run/kill': { status: 500, body: { error: 'kill broken on the helper' } },
  });
  // timeout -299 is a time shortcut: run()'s own limit is (timeout+300)s, so the poll loop exits after ~1s and the
  // run takes its timeout path, where V5 swallows the kill error and reports "command cancelled".
  {
    const rt = createForgeRuntime();
    try {
      const F = rt.ctx.Forge;
      const stub = mk();
      F.helper.configure({ fetch: stub.fetch });
      F.helperTrust.enable();
      await F.helper.pair('1234');
      await assert.rejects(() => F.helper.run('sleep', ['9'], null, -299), (e) => {
        assert.equal(e.code, 'E_HELPER_KILL_FAILED');
        assert.ok(/may still be running/.test(e.message), 'loud: the process may still be running');
        return true;
      });
      assert.equal(F.helperTrust.killFailures().length, 1, 'the kill failure is recorded');
    } finally { rt.destroy(); }
  }
  {
    const rt = createForgeRuntime();
    try {
      const F = rt.ctx.Forge;
      const stub = mk();
      F.helper.configure({ fetch: stub.fetch });
      // Flag off: V5 behaviour, unchanged - the timeout message is the quiet one.
      await assert.rejects(() => F.helper.run('sleep', ['9'], null, -299), (e) => /no answer in time; command cancelled/.test(e.message) && e.code !== 'E_HELPER_KILL_FAILED');
    } finally { rt.destroy(); }
  }
});

test('P5 review (P5-1): estop refuses direct call("/run") and unknown paths - not only the run() wrapper', async () => {
  const rt = createForgeRuntime();
  try {
    const F = rt.ctx.Forge;
    const stub = makeFetch(pairRoutes({ '/run': { body: { id: 'r-1', command: 'x', approveMode: 'auto' } }, '/fs/read': { body: { content: 'x' } } }));
    F.helper.configure({ fetch: stub.fetch });
    F.helperTrust.enable();
    await F.helper.pair('1234');
    await F.helperTrust.emergencyStop();
    await assert.rejects(() => F.helper.run('node', ['-v']), (e) => e.code === 'E_HELPER_ESTOP');
    const before = stub.seen.length;
    await assert.rejects(() => F.helper.call('/run', { program: 'node', args: ['-v'] }), (e) => e.code === 'E_HELPER_ESTOP', 'a DIRECT call("/run") is refused too');
    await assert.rejects(() => F.helper.call('/fs/write', { path: 'a', content: 'b' }), (e) => e.code === 'E_HELPER_ESTOP');
    await assert.rejects(() => F.helper.call('/new-helper-path', {}), (e) => e.code === 'E_HELPER_ESTOP', 'an unknown path refuses closed during the stop');
    assert.equal(stub.seen.length, before, 'nothing reached the helper while stopped');
    const read = await F.helper.call('/fs/read', { path: 'a' });
    assert.ok(read, 'reads stay open');
    await F.helper.kill('r-x').then(() => {}, () => {}); // the stop button is never refused
  } finally { rt.destroy(); }
});

test('P5 review (P5-2): emergency stop kills commands started by DIRECT call("/run"), not only run()', async () => {
  const rt = createForgeRuntime();
  try {
    const F = rt.ctx.Forge;
    const killed = [];
    const stub = makeFetch({
      ...pairRoutes(),
      '/run': { body: { id: 'r-direct', command: 'x', approveMode: 'auto' } },
      '/run/kill': (opts) => { killed.push(JSON.parse(opts.body).id); return { body: { ok: true } }; },
    });
    F.helper.configure({ fetch: stub.fetch });
    F.helperTrust.enable();
    await F.helper.pair('1234');
    await F.helper.call('/run', { program: 'x' }); // direct start, never through run()
    assert.deepEqual(JSON.parse(JSON.stringify(F.helperTrust.runningIds())), ['r-direct'], 'the tracker learned the id from the /run response');
    const report = JSON.parse(JSON.stringify(await F.helperTrust.emergencyStop()));
    assert.deepEqual(report.killed, ['r-direct'], 'estop killed the directly-started command');
    assert.deepEqual(killed, ['r-direct'], 'a kill request really reached the helper');
    // Terminal status and successful kills drop ids from the tracker.
    assert.deepEqual(JSON.parse(JSON.stringify(F.helperTrust.runningIds())), [], 'killed ids leave the tracked set');
  } finally { rt.destroy(); }
});

test('P5 review (round 2): paired() and the capability report agree with what the app refuses (reload -> unpinned)', async () => {
  const rt = createForgeRuntime();
  try {
    const F = rt.ctx.Forge;
    const stub = makeFetch(pairRoutes({ '/fs/read': { body: { content: 'x' } } }));
    F.helper.configure({ fetch: stub.fetch });
    F.helperTrust.enable(); F.policy.enable();
    await F.helper.pair('1234');
    assert.equal(await F.helperTrust.paired(), true);
    // Simulate a reload on the same storage: a fresh runtime with the old token and no closure pin.
    const rt2 = createForgeRuntime();
    try {
      const F2 = rt2.ctx.Forge;
      const stub2 = makeFetch(pairRoutes({ '/fs/read': { body: { content: 'x' } } }));
      F2.helper.configure({ fetch: stub2.fetch });
      F2.helperTrust.enable(); F2.policy.enable();
      rt2.ctx.localStorage.setItem('forge.helper.token', 'leftover-token');
      await assert.rejects(() => F2.helper.call('/fs/read', { path: 'a' }), (e) => e.code === 'E_HELPER_UNPINNED');
      assert.equal(await F2.helperTrust.paired(), false, 'paired() is false while the app refuses the token');
      assert.equal((await F2.policy.capabilityReport()).helperPaired, false, 'the report does not claim a helper the app refuses');
      F2.helperTrust.disable(); // flag off = V5 pass-through: the token is used, so paired reflects the live helper
      assert.equal(await F2.helperTrust.paired(), true);
    } finally { rt2.destroy(); }
  } finally { rt.destroy(); }
});

test('P5 slice 3 (ADR-P5-06): the sandbox adapter contract - stub isolates nothing, malformed adapters fail closed', async () => {
  const rt = createForgeRuntime();
  try {
    const S = rt.ctx.Forge.sandbox;
    assert.equal(S.current().name, 'stub-no-os-sandbox');
    const stubReport = await S.probe();
    assert.equal(stubReport.available, false, 'the stub isolates nothing');
    // Field-by-field, not deepEqual: objects built inside the runtime carry that realm's prototype.
    assert.deepEqual(JSON.parse(JSON.stringify(stubReport.isolates)), { filesystem: false, network: false, process: false, resources: false });
    assert.ok(/Windows testing/.test(stubReport.notes), 'the stub says why: the OS adapter choice is deferred');

    assert.equal(S.register({}).ok, false, 'a malformed adapter is refused');
    assert.equal(S.register({ name: 'x' }).ok, false, 'an adapter without probe() is refused');
    assert.equal(S.current().name, 'stub-no-os-sandbox', 'a refused adapter never replaces the current one');

    S.register({ name: 'malformed-report', probe: async () => ({ available: 'yes' }) });
    const bad = await S.probe();
    assert.equal(bad.available, false, 'a malformed report probes as unavailable (fail closed)');
    assert.ok(/malformed/.test(bad.notes));

    S.register({ name: 'throwing', probe: async () => { throw new Error('boom'); } });
    assert.equal((await S.probe()).available, false, 'a throwing probe is unavailable, never trusted');

    S.register({ name: 'honest-fake', probe: async () => ({ available: true, isolates: { filesystem: true, network: false, process: true, resources: false }, notes: 'contract-shaped fake' }) });
    const good = await S.probe();
    assert.equal(good.available, true);
    assert.equal(good.adapter, 'honest-fake');
    assert.deepEqual(JSON.parse(JSON.stringify(good.isolates)), { filesystem: true, network: false, process: true, resources: false }, 'a contract-shaped report passes through verbatim');
  } finally { rt.destroy(); }
});
