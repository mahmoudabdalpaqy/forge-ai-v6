// P7 slice 9a (ADR-P7-09): the ordered trigger rule, the mode switch, the sticky local-down state, and the inertness proof
// for `local-only`. Every local-result shape here is the MEASURED shape the gateway produces (the conflation probe's
// thirteen rows), not a guess: six causes arrive as the aggregate E_NO_LOCAL_MODEL with the cause only in the trail.
import test from 'node:test';
import assert from 'node:assert/strict';
import { served, refused, unavailable, unverified } from '../../packages/model/contract.js';
import { MODES, MODE_KEY, createFallback, classifyLocalResult, readMode, SECURITY_REFUSALS } from '../../packages/model/fallback.js';

const memStore = (mode) => ({ getItem: (k) => (k === MODE_KEY ? mode : null) });
const OK = served({ endpoint: 'http://127.0.0.1:11434', requestedModelId: 'llama3:8b', servedModelId: 'llama3:8b', content: 'hi', usage: { prompt_tokens: 12 } });

/** A gateway stub that returns one result and counts its calls. */
const gatewayReturning = (result) => {
  const calls = [];
  return { calls, invoke: async (call) => { calls.push(call); return result; } };
};
/** An online stub that counts calls and returns a served answer. */
const onlineStub = (result) => {
  const calls = [];
  return {
    calls,
    provider: 'gemini',
    model: 'gemini-2.0-flash',
    invoke: async (call) => { calls.push(call); return result || served({ endpoint: 'https://generativelanguage.googleapis.com', requestedModelId: 'gemini-2.0-flash', servedModelId: 'gemini-2.0-flash', content: 'online answer', usage: { prompt_tokens: 9 } }); },
  };
};

// The measured shapes, one per probe row that matters to the rule.
const aggregate = (code) => refused('E_NO_LOCAL_MODEL', `no local model answered (ollama/discover: ${code})`, { attempts: [{ kind: 'ollama', step: 'discover', state: 'refused', code }] });
const SHAPES = {
  'nothing listening': aggregate('E_DAEMON_UNREACHABLE'),
  'unhealthy daemon': aggregate('E_HEALTH_FAILED'),
  'redirect': aggregate('E_REDIRECT'),
  'CORS block': aggregate('E_CORS'),
  'non-loopback endpoint': aggregate('E_NON_LOOPBACK'),
  'deny-all transport': aggregate('E_EGRESS_DENIED'),
  'capability gap': refused('E_CAPABILITY_REQUIRED', 'the daemon did not declare tools', { attempts: [] }),
  'over budget': refused('E_CONTEXT_BUDGET', 'the request does not fit', { attempts: [] }),
  'wrong model': refused('E_MODEL_MISMATCH', 'a different model answered', { attempts: [] }),
  'empty answer': unverified('E_EMPTY_ANSWER', 'the daemon answered with an empty message', { attempts: [] }),
  'no model id': unverified('E_NO_MODEL_ID', 'the daemon did not say which model answered', { attempts: [] }),
  'wedged past deadline': unavailable('E_STREAM_TIMEOUT', 'the daemon did not answer in time', { attempts: [{ kind: 'ollama', step: 'chat', state: 'refused', code: 'E_CANCELLED' }] }),
  'caller cancel': refused('E_CANCELLED', 'the caller cancelled the request', { attempts: [] }),
};

const FALLBACK_YES = ['nothing listening', 'unhealthy daemon', 'CORS block', 'wedged past deadline'];
const FALLBACK_NO = ['redirect', 'non-loopback endpoint', 'deny-all transport', 'capability gap', 'over budget', 'wrong model', 'empty answer', 'no model id', 'caller cancel'];

test('fallback: the mode is read every call, and an unset or unreadable mode is local-only', () => {
  assert.deepEqual([...MODES], ['local-only', 'fallback-online', 'online-only']);
  assert.equal(readMode(memStore('fallback-online')), 'fallback-online');
  assert.equal(readMode(memStore('online-only')), 'online-only');
  assert.equal(readMode(memStore('nonsense')), 'local-only', 'an unknown value is the safe mode');
  assert.equal(readMode(memStore(undefined)), 'local-only', 'unset is the safe mode');
  assert.equal(readMode(null), 'local-only');
  assert.equal(readMode({ getItem: () => { throw new Error('no storage'); } }), 'local-only', 'a throwing store is a store that says nothing');
});

test('fallback: local-only never builds the online side, never calls the factory, and returns the gateway result untouched', async () => {
  let built = 0;
  const gateway = gatewayReturning(SHAPES['nothing listening']);
  const fb = createFallback({ gateway, store: memStore('local-only'), onlineFactory: () => { built += 1; return onlineStub(); } });
  const r = await fb.invoke({ messages: [] });
  assert.equal(r.code, 'E_NO_LOCAL_MODEL');
  assert.equal(built, 0, 'the online factory is never called in local-only mode');
  assert.equal(fb.state().onlineBuilt, false);
  assert.equal(fb.state().onlineCalls, 0);
  assert.equal(gateway.calls.length, 1, 'the local gateway is still the only thing that runs');
  assert.equal('via' in r, false, 'a local result carries no online marker');
});

test('fallback: a local stop falls back exactly once, and the answer is marked online with its provider and model', async () => {
  const gateway = gatewayReturning(SHAPES['nothing listening']);
  const online = onlineStub();
  const fb = createFallback({ gateway, store: memStore('fallback-online'), onlineFactory: () => online });
  const r = await fb.invoke({ messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(r.state, 'served');
  assert.equal(r.content, 'online answer');
  assert.deepEqual(r.via, { where: 'online', provider: 'gemini', model: 'gemini-2.0-flash' });
  assert.equal(r.localStopped, 'E_DAEMON_UNREACHABLE', 'the local cause is on the result');
  assert.equal(online.calls.length, 1, 'exactly one online attempt');
  assert.equal(fb.state().onlineCalls, 1);
});

test('fallback: every measured cause is classified as the table says, cause by cause', () => {
  for (const label of FALLBACK_YES) {
    const v = classifyLocalResult(SHAPES[label]);
    assert.equal(v.fallback, true, `${label} must fall back`);
  }
  for (const label of FALLBACK_NO) {
    const v = classifyLocalResult(SHAPES[label]);
    assert.equal(v.fallback, false, `${label} must NOT fall back (got ${v.why})`);
  }
});

test('fallback: a guard refusal anywhere in the trail wins over availability, and spends no external call', async () => {
  for (const code of SECURITY_REFUSALS) {
    const gateway = gatewayReturning(aggregate(code));
    const online = onlineStub();
    const fb = createFallback({ gateway, store: memStore('fallback-online'), onlineFactory: () => online });
    const r = await fb.invoke({ messages: [] });
    assert.equal(online.calls.length, 0, `${code} must not spend an external call`);
    assert.equal(r.code, 'E_NO_LOCAL_MODEL');
  }
  // The precedence itself: availability first in the trail, a guard second, still no fallback.
  const mixed = refused('E_NO_LOCAL_MODEL', 'no local model answered', { attempts: [
    { kind: 'ollama', step: 'discover', state: 'unavailable', code: 'E_DAEMON_UNREACHABLE' },
    { kind: 'lmstudio', step: 'discover', state: 'refused', code: 'E_REDIRECT' },
  ] });
  assert.equal(classifyLocalResult(mixed).fallback, false, 'a redirect on any endpoint is a guard, not a stop');
});

test('fallback: a caller cancel never falls back, and a wedged daemon is not mistaken for one', async () => {
  const cancelled = gatewayReturning(SHAPES['caller cancel']);
  const online1 = onlineStub();
  const fb1 = createFallback({ gateway: cancelled, store: memStore('fallback-online'), onlineFactory: () => online1 });
  await fb1.invoke({ messages: [] });
  assert.equal(online1.calls.length, 0, 'the user stopped it; nothing goes online');

  const wedged = gatewayReturning(SHAPES['wedged past deadline']);
  const online2 = onlineStub();
  const fb2 = createFallback({ gateway: wedged, store: memStore('fallback-online'), onlineFactory: () => online2 });
  const r = await fb2.invoke({ messages: [] });
  assert.equal(online2.calls.length, 1, 'a trail E_CANCELLED under E_STREAM_TIMEOUT is the adapter deadline, not a cancel');
  assert.equal(r.localStopped, 'E_STREAM_TIMEOUT');
});

test('fallback: an unrecognised code spends no external call', async () => {
  const odd = unverified('E_CAPABILITY_UNVERIFIED', 'the daemon said nothing about capabilities', { attempts: [] });
  const gateway = gatewayReturning(odd);
  const online = onlineStub();
  const fb = createFallback({ gateway, store: memStore('fallback-online'), onlineFactory: () => online });
  await fb.invoke({ messages: [] });
  assert.equal(online.calls.length, 0);
  assert.equal(classifyLocalResult({ state: 'refused', code: 'E_SOMETHING_NEW' }).fallback, false, 'an unknown code is fail-closed');
  assert.equal(classifyLocalResult({}).fallback, false, 'an empty result is fail-closed');
});

test('fallback: after a stop the local attempt is skipped until a health probe says it is back', async () => {
  let now = 1000;
  let healthy = false;
  const gateway = gatewayReturning(SHAPES['nothing listening']);
  const online = onlineStub();
  const fb = createFallback({
    gateway, store: memStore('fallback-online'), onlineFactory: () => online,
    now: () => now, probeIntervalMs: 60000, healthProbe: async () => healthy,
  });
  await fb.invoke({ messages: [] });
  assert.equal(gateway.calls.length, 1);
  // Second call: the endpoint is down, the probe is not due (no time passed) and local is skipped, not re-waited.
  const r2 = await fb.invoke({ messages: [] });
  assert.equal(gateway.calls.length, 1, 'the local gateway is not called again while the endpoint is down');
  assert.match(r2.attempts[0].note, /local skipped: down since/, 'the skip is on the record');
  assert.equal(r2.localStopped, 'local-down');
  // A minute later the probe runs, says no: still down, still skipped.
  now += 60000;
  await fb.invoke({ messages: [] });
  assert.equal(gateway.calls.length, 1);
  // The daemon comes back: the probe says yes, and the next call tries local first again.
  healthy = true;
  now += 60000;
  const r4 = await fb.invoke({ messages: [] });
  assert.equal(gateway.calls.length, 2, 'local is tried again after a successful probe');
  assert.equal(r4.localStopped, 'E_DAEMON_UNREACHABLE');
});

test('fallback: online-only skips the local attempt entirely and says so, and no provider configured fails closed', async () => {
  const gateway = gatewayReturning(OK);
  const online = onlineStub();
  const fb = createFallback({ gateway, store: memStore('online-only'), onlineFactory: () => online });
  const r = await fb.invoke({ messages: [] });
  assert.equal(gateway.calls.length, 0, 'online-only makes zero local attempts');
  assert.equal(online.calls.length, 1);
  assert.equal(r.localSkipped, 'online-only');
  assert.equal(r.via.where, 'online');

  const bare = createFallback({ gateway: gatewayReturning(OK), store: memStore('fallback-online') });
  const r2 = await bare.invoke({ messages: [] });
  assert.equal(r2.state, 'served', 'with no online factory and a working local model, nothing changes');

  // No provider configured: the local result is returned with a reason saying why nothing else happened, and the endpoint
  // is NOT marked down - otherwise the only working path would be disabled for the rest of the session (review 3, F1a).
  const noProviderGateway = gatewayReturning(SHAPES['nothing listening']);
  const noProvider = createFallback({ gateway: noProviderGateway, store: memStore('fallback-online') });
  const r3 = await noProvider.invoke({ messages: [] });
  assert.equal(r3.code, 'E_NO_LOCAL_MODEL', 'the local failure is still the truth that is reported');
  assert.match(r3.reason, /no online provider is configured/, 'and the reason says why nothing else was tried');
  assert.equal(noProvider.state().downSince, null, 'nothing can fall back, so nothing is marked down');
  for (let i = 0; i < 5; i += 1) await noProvider.invoke({ messages: [] });
  assert.equal(noProviderGateway.calls.length, 6, 'six calls, six local attempts: local is never abandoned without an online side');
});

test('fallback: a throwing online provider is a contract result with both trails, not a rejection (review 3, F2a)', async () => {
  const localStop = SHAPES['nothing listening'];
  const throwingProvider = { provider: 'gemini', invoke: async () => { throw new TypeError('Failed to fetch'); } };
  const fb = createFallback({ gateway: gatewayReturning(localStop), store: memStore('fallback-online'), onlineFactory: () => throwingProvider });
  const r = await fb.invoke({ messages: [] });
  assert.equal(r.state, 'unavailable');
  assert.equal(r.code, 'E_ONLINE_UNAVAILABLE');
  assert.match(r.reason, /TypeError/, 'the failure class is named');
  assert.doesNotMatch(r.reason, /Failed to fetch/, 'the provider message is not echoed');
  assert.equal(r.attempts.length, 1, 'the local attempt is on the record');
  assert.equal(r.localStopped, 'E_DAEMON_UNREACHABLE');
  assert.equal(r.via.provider, 'gemini');
});

test('fallback: a throwing online factory is a contract result, not a rejection and not "nothing configured" (review 3, F2b)', async () => {
  const throwingFactory = createFallback({ gateway: gatewayReturning(SHAPES['nothing listening']), store: memStore('fallback-online'), onlineFactory: () => { throw new Error('no key store'); } });
  const r2 = await throwingFactory.invoke({ messages: [] });
  assert.equal(r2.state, 'unavailable');
  assert.equal(r2.code, 'E_ONLINE_UNAVAILABLE');
  assert.match(r2.reason, /could not be set up/);
  assert.doesNotMatch(r2.reason, /no key store/, 'the factory message is not echoed');
  assert.equal(r2.localStopped, 'E_DAEMON_UNREACHABLE');
  assert.equal(r2.fallbackUnavailable, undefined, 'this is a failure to set up, not an absent provider');
});

test('fallback: with no health probe injected, a marked-down endpoint is retried after the interval (review 3, F1b)', async () => {
  let now = 1000;
  const gateway = gatewayReturning(SHAPES['nothing listening']);
  const online = onlineStub();
  const fb = createFallback({ gateway, store: memStore('fallback-online'), onlineFactory: () => online, now: () => now, probeIntervalMs: 60000 });
  await fb.invoke({ messages: [] });
  assert.equal(gateway.calls.length, 1);
  assert.notEqual(fb.state().downSince, null, 'the endpoint is marked down after the stop');
  now += 30000;
  await fb.invoke({ messages: [] });
  assert.equal(gateway.calls.length, 1, 'inside the interval it is still skipped');
  now += 30001;
  await fb.invoke({ messages: [] });
  assert.equal(gateway.calls.length, 2, 'past the interval with no probe, local is retried on a timer');
});

test('fallback: when online fails too, both attempts are on one result, in order, and it is not a plain local failure', async () => {
  const onlineDown = unavailable('E_DAEMON_UNREACHABLE', 'the online provider did not answer', { attempts: [{ kind: 'gemini', step: 'chat', state: 'unavailable', code: 'E_DAEMON_UNREACHABLE' }] });
  const gateway = gatewayReturning(SHAPES['nothing listening']);
  const fb = createFallback({ gateway, store: memStore('fallback-online'), onlineFactory: () => onlineStub(onlineDown) });
  const r = await fb.invoke({ messages: [] });
  assert.equal(r.state, 'unavailable');
  assert.equal(r.localStopped, 'E_DAEMON_UNREACHABLE');
  assert.equal(r.attempts.length, 2, 'local trail first, then the online attempt');
  assert.equal(r.attempts[0].kind, 'ollama');
  assert.equal(r.attempts[1].kind, 'gemini');
});

test('fallback: a fallback with no gateway is refused at construction, and the gateway result is never mutated', async () => {
  assert.throws(() => createFallback({}), /a gateway is required/);
  const original = SHAPES['nothing listening'];
  const frozen = JSON.stringify(original);
  const fb = createFallback({ gateway: gatewayReturning(original), store: memStore('fallback-online'), onlineFactory: () => onlineStub() });
  await fb.invoke({ messages: [] });
  assert.equal(JSON.stringify(original), frozen, 'the local result is passed through, not edited');
});
