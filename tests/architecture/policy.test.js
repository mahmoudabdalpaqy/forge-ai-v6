// P5 slice 4: capability probe, read/plan-only fail-closed, egress policy, resource policy (ADR-P5-04; T9/T10).
// The word "isolation" is NOT claimed anywhere in this phase. Flag forge.policy.enforce is off by default: every
// wrapper is a V5 pass-through until it is on. The capability report is live state, re-checked, never a cached claim.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createForgeRuntime } from '../helpers/fixtures.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function makeFetch(routes) {
  const seen = [];
  const fetch = async (url, opts = {}) => {
    seen.push({ url: String(url), method: opts.method || 'GET', body: opts.body || null });
    const path = new URL(url).pathname;
    const route = routes[path];
    if (!route) return { ok: false, status: 404, json: async () => ({ error: 'no route ' + path }) };
    const out = typeof route === 'function' ? await route(opts) : route;
    if (out && out.throw) throw out.throw;
    return { ok: out.status ? out.status < 400 : true, status: out.status || 200, json: async () => out.body !== undefined ? out.body : out };
  };
  return { fetch, seen };
}

const liveRoutes = {
  '/pair': { body: { token: 'tok-1' } },
  '/health': { body: { ok: true } },
  '/info': { body: { name: 'stub-helper' } },
  '/fs/read': { body: { content: 'x' } },
  '/fs/write': { body: { ok: true } },
};

test('P5 slice 4: the capability report is live and honest about what is NOT isolated', async () => {
  const rt = createForgeRuntime();
  try {
    const F = rt.ctx.Forge;
    let down = true;
    const stub = makeFetch({
      '/pair': { body: { token: 'tok-1' } },
      '/health': () => (down ? { throw: new Error('connection refused') } : { body: { ok: true } }),
      '/info': () => (down ? { throw: new Error('connection refused') } : { body: { name: 'stub-helper' } }),
    });
    F.helper.configure({ fetch: stub.fetch });
    await F.helper.pair('1234');

    const r1 = await F.policy.capabilityReport();
    assert.equal(r1.sandbox.available, false, 'the stub sandbox isolates nothing');
    assert.equal(r1.helperPaired, false, 'helper down: not paired, token or no token');
    assert.equal(r1.policyEnforcing, false, 'flag off by default');
    assert.ok(r1.resources && typeof r1.resources.runTimeoutMs === 'number', 'the resource policy is in the report');

    down = false;
    const r2 = await F.policy.capabilityReport();
    assert.equal(r2.helperPaired, true, 'live re-check: the helper came up and the report changed');
  } finally { rt.destroy(); }
});

test('P5 slice 4 (ADR-P5-04): no live paired helper -> run and writes fail closed, reads and plans stay open', async () => {
  const rt = createForgeRuntime();
  try {
    const F = rt.ctx.Forge;
    let down = true;
    const stub = makeFetch({
      '/pair': { body: { token: 'tok-1' } },
      '/health': () => (down ? { throw: new Error('connection refused') } : { body: { ok: true } }),
      '/info': () => (down ? { throw: new Error('connection refused') } : { body: { name: 'stub-helper' } }),
      '/fs/read': { body: { content: 'x' } },
      '/fs/write': { body: { ok: true } },
      '/run': { body: { id: 'r-1', command: 'node -v', approveMode: 'auto' } },
      '/run/status': { body: { status: 'done', result: { output: 'v22' } } },
    });
    F.helper.configure({ fetch: stub.fetch });
    await F.helper.pair('1234');
    assert.equal(F.policy.enable(), true);

    // Helper DOWN: run and helper writes refuse closed with the policy code, before the network.
    await assert.rejects(() => F.helper.run('node', ['-v']), (e) => e.code === 'E_POLICY_NO_BOUNDARY' && /read\/plan-only/.test(e.message));
    await assert.rejects(() => F.helper.call('/fs/write', { path: 'a', content: 'b' }), (e) => e.code === 'E_POLICY_NO_BOUNDARY');
    assert.equal(stub.seen.filter((s) => s.url.endsWith('/run')).length, 0, 'no /run request reached the network');
    assert.equal(stub.seen.filter((s) => s.url.endsWith('/fs/write')).length, 0, 'no write request reached the network');

    // Reads and plans stay open: the read passes the policy layer and the stub answers it.
    const read = await F.helper.call('/fs/read', { path: 'a' });
    assert.equal(read.content, 'x', 'a read is not refused by the policy while the boundary is absent');
    assert.equal((await F.policy.executionBoundary('read')).ok, true, 'reads are always allowed');

    // Bridge destructive writes: the boundary is the in-page guard; no guard means refuse closed.
    assert.equal((await F.policy.executionBoundary('bridge-write')).ok, true, 'guard present: the bridge write has its boundary');
    const guard = F.brain.permissions;
    F.brain.permissions = null;
    assert.equal((await F.policy.executionBoundary('bridge-write')).code, 'E_POLICY_NO_BOUNDARY', 'guard absent: destructive write fails closed');
    F.brain.permissions = guard;

    // Helper UP and paired: the boundary exists and execution passes the policy.
    down = false;
    const out = await F.helper.run('node', ['-v']);
    assert.equal(out.output, 'v22', 'paired helper: run passes the policy and the stub answers');
    await F.helper.call('/fs/write', { path: 'a', content: 'b' });
    assert.ok(stub.seen.some((s) => s.url.endsWith('/fs/write')), 'paired helper: the write goes through');

    // Flag off: V5 pass-through - the policy refuses nothing and the stub answers the run.
    assert.equal(F.policy.disable(), true);
    const offOut = await F.helper.run('node', ['-v']);
    assert.equal(offOut.output, 'v22', 'flag off: no policy refusal, the run reaches the helper as in V5');
  } finally { rt.destroy(); }
});

test('P5 slice 4 (T9): the egress policy bounds which hosts the page may talk to, and which may receive keys', async () => {
  const rt = createForgeRuntime();
  try {
    const F = rt.ctx.Forge;
    // The pure decision, proven apart from the wrapper.
    assert.equal(F.policy.checkEgress('https://pypi.org/pypi/requests/json').ok, true, 'censused registry host allowed');
    assert.equal(F.policy.checkEgress('https://pypi.org/pypi/requests/json', { authorization: 'Bearer k' }).code, 'E_EGRESS_KEYS', 'a registry must not receive keys');
    assert.equal(F.policy.checkEgress('https://evil.example.com/x').code, 'E_EGRESS_HOST', 'an unknown host refuses');
    assert.equal(F.policy.checkEgress('https://api.groq.com/v1/chat', { authorization: 'Bearer k' }).ok, true, 'a V5 model provider may receive its key (P7 removes cloud from the execution path)');
    assert.equal(F.policy.checkEgress('https://my-device.ts.net/health', { authorization: 'Bearer t' }).ok, true, 'the helper over tailscale may receive the pairing token');
    assert.equal(F.policy.checkEgress('http://127.0.0.1:8765/run', { authorization: 'Bearer t' }).ok, true, 'the loopback helper may receive the pairing token');
    assert.equal(F.policy.checkEgress('not a url').code, 'E_EGRESS_HOST', 'unparseable refuses');

    // The wrapper, flag on: an unknown host never reaches the network - the refusal IS the evidence.
    assert.equal(F.policy.enable(), true);
    await assert.rejects(() => rt.ctx.fetch('https://evil.example.com/x'), (e) => e.code === 'E_EGRESS_HOST');
    await assert.rejects(() => rt.ctx.fetch('https://pypi.org/pypi/requests/json', { headers: { 'x-api-key': 'k' } }), (e) => e.code === 'E_EGRESS_KEYS');
    // Flag off: V5 pass-through - the failure (if any) is the network's own, never a policy code.
    assert.equal(F.policy.disable(), true);
    await rt.ctx.fetch('http://127.0.0.1:9/unreachable').then(
      () => {},
      (e) => assert.equal(e.code === 'E_EGRESS_HOST' || e.code === 'E_EGRESS_KEYS', false, 'flag off: not a policy refusal'),
    );
  } finally { rt.destroy(); }
});

test('P5 slice 4 (T10): the resource policy clamps timeouts, caps output loudly, and refuses excess concurrency', async () => {
  const rt = createForgeRuntime();
  try {
    const F = rt.ctx.Forge;
    let hang = false;
    let doneOutput = 'v22';
    const stub = makeFetch({
      ...liveRoutes,
      '/run': (opts) => { const b = JSON.parse(opts.body); return { body: { id: 'r-1', command: b.program, approveMode: 'auto', seenTimeout: b.timeout } }; },
      '/run/status': () => ({ body: hang ? { status: 'running' } : { status: 'done', result: { output: doneOutput } } }),
    });
    F.helper.configure({ fetch: stub.fetch });
    await F.helper.pair('1234');
    F.policy.enable();

    // Validation.
    assert.equal(F.policy.setResources({ nope: 1 }).ok, false, 'unknown knob refused');
    assert.equal(F.policy.setResources({ runTimeoutMs: -5 }).ok, false, 'negative refused');
    assert.equal(F.policy.setResources({ maxConcurrentModelCalls: 3 }).ok, true, 'the model knob maps onto the gateway pool');

    // Timeout clamp: V5 passes the requested seconds to /run; the policy clamps to the policy maximum.
    F.policy.setResources({ runTimeoutMs: 5000 });
    await F.helper.run('node', ['-v'], null, 600);
    const runBody = JSON.parse(stub.seen.find((s) => s.url.endsWith('/run')).body);
    assert.equal(runBody.timeout, 5, 'requested 600s clamped to the policy 5s');

    // Output cap: truncation is recorded on the result and emitted, never silent.
    const truncations = [];
    F.events.on('policy:output-truncated', (d) => truncations.push(d));
    F.policy.setResources({ maxOutputBytes: 16 });
    doneOutput = 'x'.repeat(100);
    const res = await F.helper.run('node', ['-v']);
    assert.equal(res.output.length, 16, 'output capped at the policy maximum');
    assert.equal(res.outputTruncated, true, 'the truncation is marked on the result');
    assert.equal(truncations.length, 1, 'and emitted as an event');

    // Concurrency: fail closed, no queue.
    F.policy.setResources({ maxConcurrentRuns: 1 });
    hang = true;
    const p1 = F.helper.run('sleep', ['9']);
    await sleep(100); // the boundary check and the /run POST land
    await assert.rejects(() => F.helper.run('sleep', ['8']), (e) => e.code === 'E_POLICY_CONCURRENCY' && /refuse, not queue/.test(e.message));
    hang = false;
    await p1; // resolves once the stub reports done

    // Flag off: the same knobs are V5's own - no clamp.
    F.policy.disable();
    await F.helper.run('node', ['-v'], null, 600);
    const runBody2 = JSON.parse(stub.seen.filter((s) => s.url.endsWith('/run')).pop().body);
    assert.equal(runBody2.timeout, 600, 'flag off: requested timeout passes through unclamped');
  } finally { rt.destroy(); }
});
