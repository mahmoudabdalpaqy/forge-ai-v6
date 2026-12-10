// P7 slice 9b (ADR-P7-09): the online transport's fixed host set, the Gemini adapter over a local stub, the notice strings,
// and the fallback-on corpus. No test here touches the real provider or a real key: every "online" answer comes from a
// loopback stub of the provider's API, and the deny-all transport proves the path is testable with no network at all.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { served, refused, unavailable } from '../../packages/model/contract.js';
import { classifyOnlineUrl, createOnlineTransport, createOnlineDenyAll, ONLINE_PROVIDER_HOSTS } from '../../packages/model/online-transport.js';
import { createGeminiAdapter, planOnlineRequest, resolveOnlineProfile } from '../../packages/model/online-adapters.js';
import { buildFallbackNotice, badgeLabel } from '../../packages/model/notice.js';
import { createFallback, MODE_KEY } from '../../packages/model/fallback.js';

const memStore = (mode) => ({ getItem: (k) => (k === MODE_KEY ? mode : null) });

test('online transport: the host set is fixed in code and the configuration must match it', () => {
  assert.deepEqual([...ONLINE_PROVIDER_HOSTS], ['generativelanguage.googleapis.com']);
  assert.equal(Object.isFrozen(ONLINE_PROVIDER_HOSTS), true, 'the set cannot be widened at runtime');
  assert.equal(classifyOnlineUrl('https://generativelanguage.googleapis.com/v1beta/models/x:generateContent').ok, true);
  // A configured host cannot be its own allowlist.
  const other = classifyOnlineUrl('https://example.com/v1beta/models/x:generateContent');
  assert.equal(other.ok, false);
  assert.equal(other.code, 'E_ONLINE_HOST_REFUSED');
  assert.match(other.reason, /cannot widen it/);
  assert.equal(classifyOnlineUrl('https://generativelanguage.googleapis.com.evil.test/x').code, 'E_ONLINE_HOST_REFUSED', 'a suffix trick is a different host');
  assert.equal(classifyOnlineUrl('http://generativelanguage.googleapis.com/x').code, 'E_BAD_URL', 'the online path is https only');
  assert.equal(classifyOnlineUrl('https://user:pw@generativelanguage.googleapis.com/x').code, 'E_BAD_URL', 'no userinfo');
  assert.equal(classifyOnlineUrl('https://generativelanguage.googleapis.com:8443/x').code, 'E_BAD_URL', 'no other port');
  assert.equal(classifyOnlineUrl('').code, 'E_BAD_URL');
});

test('online transport: an unlisted host is refused before any socket, and a redirect is never followed', async () => {
  let calls = 0;
  const t = createOnlineTransport({ fetchImpl: async () => { calls += 1; return { status: 200, text: async () => '{}' }; } });
  const blocked = await t.request({ url: 'https://example.com/v1beta/models/x:generateContent' });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, 'E_ONLINE_HOST_REFUSED');
  assert.equal(calls, 0, 'nothing was fetched: the refusal happens before the socket');

  const redirecting = createOnlineTransport({ fetchImpl: async () => ({ status: 302, text: async () => '' }) });
  const r = await redirecting.request({ url: 'https://generativelanguage.googleapis.com/v1beta/models/x:generateContent' });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'E_REDIRECT');

  const deny = createOnlineDenyAll();
  const d = await deny.request({ url: 'https://generativelanguage.googleapis.com/v1beta/models/x:generateContent' });
  assert.equal(d.code, 'E_EGRESS_DENIED');
  assert.equal(deny.attempts.length, 1, 'the deny-all records the attempt');
});

async function geminiStub(handler) {
  const seen = [];
  const srv = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, headers: req.headers, body: raw });
      const out = handler({ url: req.url, headers: req.headers, body: raw });
      res.writeHead(out.status, { 'content-type': 'application/json' });
      res.end(out.body);
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { base: `http://127.0.0.1:${srv.address().port}`, seen, close: () => new Promise((r) => { srv.closeAllConnections && srv.closeAllConnections(); srv.close(r); }) };
}
/** A transport that forwards to a loopback stub: the host rule is proven above, this proves the adapter's own behaviour. */
const stubTransport = (base) => ({
  request: async ({ url, method, headers, body, signal }) => {
    const res = await fetch(url.replace(/^https:\/\/generativelanguage\.googleapis\.com/, base), { method, headers, body, signal });
    return { ok: res.ok, status: res.status, body: await res.text(), url };
  },
});

test('gemini adapter: the key travels in a header and nowhere else, and the answer is a served contract result', async () => {
  const stub = await geminiStub(() => ({ status: 200, body: JSON.stringify({
    candidates: [{ content: { parts: [{ text: 'online hello' }] } }],
    usageMetadata: { promptTokenCount: 11, candidatesTokenCount: 3 },
    modelVersion: 'gemini-3.5-flash',
  }) }));
  try {
    const adapter = createGeminiAdapter({ transport: stubTransport(stub.base), apiKey: 'k-test-123' });
    const r = await adapter.invoke({ messages: [{ role: 'user', content: 'hi' }] });
    assert.equal(r.state, 'served');
    assert.equal(r.content, 'online hello');
    assert.equal(r.servedModelId, 'gemini-3.5-flash', 'the default model name is a live one (docs/MODEL_AVAILABILITY.md)');
    assert.equal(stub.seen.length, 1);
    assert.equal(stub.seen[0].headers['x-goog-api-key'], 'k-test-123');
    assert.equal(stub.seen[0].url.includes('k-test-123'), false, 'the key is not in the URL');
    assert.match(stub.seen[0].url, /\/v1beta\/models\/gemini-3\.5-flash:generateContent$/);
    assert.equal(JSON.parse(stub.seen[0].body).contents[0].parts[0].text, 'hi');
  } finally {
    await stub.close();
  }
});

test('gemini adapter: no key fails closed with a reason, a quota 429 is named, an empty answer is unverified', async () => {
  const noKey = createGeminiAdapter({ transport: { request: async () => { throw new Error('must not be called'); } } });
  const r0 = await noKey.invoke({ messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(r0.state, 'refused');
  assert.equal(r0.code, 'E_CLOUD_DISABLED');
  assert.match(r0.reason, /no key is configured/);

  const quota = await geminiStub(() => ({ status: 429, body: '{"error":"quota"}' }));
  try {
    const a = createGeminiAdapter({ transport: stubTransport(quota.base), apiKey: 'k' });
    const r1 = await a.invoke({ messages: [{ role: 'user', content: 'hi' }] });
    assert.equal(r1.state, 'unavailable');
    assert.equal(r1.code, 'E_ONLINE_UNAVAILABLE');
    assert.match(r1.reason, /free quota is exhausted/);
    assert.equal(quota.seen.length, 1, 'no retry after a quota refusal');
  } finally {
    await quota.close();
  }

  const empty = await geminiStub(() => ({ status: 200, body: JSON.stringify({ candidates: [{ content: { parts: [{ text: '' }] } }] }) }));
  try {
    const a = createGeminiAdapter({ transport: stubTransport(empty.base), apiKey: 'k' });
    const r2 = await a.invoke({ messages: [{ role: 'user', content: 'hi' }] });
    assert.equal(r2.state, 'unverified');
    assert.equal(r2.code, 'E_EMPTY_ANSWER');
  } finally {
    await empty.close();
  }
});

test('notice: the cause is named honestly, and the notice says what leaves the machine', () => {
  const cors = buildFallbackNotice({ cause: 'E_CORS', provider: 'gemini', model: 'gemini-2.0-flash' });
  assert.match(cors.title, /not allowed to read the daemon's answer|blocked the read/i, 'the cause is named: the page was blocked');
  assert.doesNotMatch(cors.title, /the daemon is down|nothing is listening/i, 'a CORS block is not "the daemon is down"');
  assert.match(cors.text, /including the contents and paths of any files this task has read/);
  assert.match(cors.text, /API keys/);
  assert.match(cors.text, /free tier, the provider may use what you send/i);
  const down = buildFallbackNotice({ cause: 'local-down', provider: 'gemini', model: 'm', downSince: '2026-12-01T15:41:00Z' });
  assert.match(down.title, /still marked down \(since 2026-12-01T15:41:00Z\)/);
  const wedged = buildFallbackNotice({ cause: 'E_STREAM_TIMEOUT', provider: 'gemini', model: 'm' });
  assert.match(wedged.title, /did not answer in time/i);
  assert.equal(badgeLabel({ provider: 'gemini', model: 'gemini-2.0-flash' }), 'answered online - gemini/gemini-2.0-flash');
  assert.equal(badgeLabel({ provider: 'gemini' }), 'answered online - gemini');
});

test('fallback-on corpus: a local stop goes online through the real adapter over a loopback stub, once, and is marked', async () => {
  const stub = await geminiStub(() => ({ status: 200, body: JSON.stringify({
    candidates: [{ content: { parts: [{ text: 'continued on online' }] } }],
    usageMetadata: { promptTokenCount: 30 },
    modelVersion: 'gemini-2.0-flash',
  }) }));
  try {
    const online = createGeminiAdapter({ transport: stubTransport(stub.base), apiKey: 'k-corpus' });
    const localStop = refused('E_NO_LOCAL_MODEL', 'no local model answered', { attempts: [{ kind: 'ollama', step: 'discover', state: 'unavailable', code: 'E_DAEMON_UNREACHABLE' }] });
    const fb = createFallback({
      gateway: { invoke: async () => localStop },
      store: memStore('fallback-online'),
      onlineFactory: () => online,
    });
    const r = await fb.invoke({ messages: [{ role: 'user', content: 'continue the task' }] });
    assert.equal(r.state, 'served');
    assert.equal(r.content, 'continued on online');
    assert.deepEqual(r.via, { where: 'online', provider: 'gemini', model: 'gemini-2.0-flash' });
    assert.equal(stub.seen.length, 1, 'exactly one online request');
    const notice = buildFallbackNotice({ cause: r.localStopped, provider: r.via.provider, model: r.via.model });
    assert.match(notice.title, /nothing is listening/i, 'the notice names the measured cause');
    assert.match(badgeLabel(r.via), /answered online - gemini\/gemini-2\.0-flash/);
  } finally {
    await stub.close();
  }
});

test('fallback-on corpus: online failing too leaves both attempts in order, and a cancel still spends nothing', async () => {
  const deny = createOnlineDenyAll();
  const online = createGeminiAdapter({ transport: deny, apiKey: 'k' });
  const localStop = refused('E_NO_LOCAL_MODEL', 'no local model answered', { attempts: [{ kind: 'ollama', step: 'discover', state: 'unavailable', code: 'E_DAEMON_UNREACHABLE' }] });
  const fb = createFallback({ gateway: { invoke: async () => localStop }, store: memStore('fallback-online'), onlineFactory: () => online });
  const r = await fb.invoke({ messages: [{ role: 'user', content: 'x' }] });
  assert.equal(r.state, 'refused', 'the deny-all transport refused the online attempt');
  assert.equal(r.code, 'E_EGRESS_DENIED');
  assert.equal(r.localStopped, 'E_DAEMON_UNREACHABLE');
  assert.equal(deny.attempts.length, 1, 'the online attempt was made once and refused');

  const cancelled = createFallback({
    gateway: { invoke: async () => refused('E_CANCELLED', 'the caller cancelled the request', { attempts: [] }) },
    store: memStore('fallback-online'),
    onlineFactory: () => online,
  });
  const r2 = await cancelled.invoke({ messages: [{ role: 'user', content: 'x' }] });
  assert.equal(r2.code, 'E_CANCELLED');
  assert.equal(deny.attempts.length, 1, 'a cancel adds no online attempt');
});

test('fallback-on corpus: the online output cap is what is sent, and a provider 400 is a named unavailability', async () => {
  const stub = await geminiStub(() => ({ status: 200, body: JSON.stringify({ candidates: [{ content: { parts: [{ text: 'ok' }] } }], modelVersion: 'gemini-2.0-flash' }) }));
  try {
    const online = createGeminiAdapter({ transport: stubTransport(stub.base), apiKey: 'k', model: 'gemini-2.0-flash', maxOutputTokens: 512 });
    const localStop = refused('E_NO_LOCAL_MODEL', 'no local model answered', { attempts: [{ kind: 'ollama', step: 'discover', state: 'unavailable', code: 'E_DAEMON_UNREACHABLE' }] });
    const fb = createFallback({ gateway: { invoke: async () => localStop }, store: memStore('fallback-online'), onlineFactory: () => online });
    const r = await fb.invoke({ messages: [{ role: 'user', content: 'x' }] });
    assert.equal(r.servedModelId, 'gemini-2.0-flash', 'the online model answers as itself');
    const sent = JSON.parse(stub.seen[0].body);
    assert.equal(sent.generationConfig.maxOutputTokens, 512, 'the online profile cap is what is sent');
    assert.equal(JSON.stringify(r).includes('llama3'), false, 'the local model id is nowhere on an online result');

    const tooBig = createGeminiAdapter({ transport: { request: async () => ({ ok: false, status: 400, body: '{"error":"too large"}' }) }, apiKey: 'k' });
    const r2 = await tooBig.invoke({ messages: [{ role: 'user', content: 'x' }] });
    assert.equal(r2.state, 'unavailable');
    assert.equal(r2.code, 'E_ONLINE_UNAVAILABLE');
    assert.match(r2.reason, /did not answer usefully/);
  } finally {
    await stub.close();
  }
});

test('gemini adapter: an answer that names no model is E_NO_MODEL_ID, and via.model stays empty rather than repeating the request', async () => {
  const stub = await geminiStub(() => ({ status: 200, body: JSON.stringify({ candidates: [{ content: { parts: [{ text: 'nameless' }] } }] }) }));
  try {
    const adapter = createGeminiAdapter({ transport: stubTransport(stub.base), apiKey: 'k', model: 'gemini-2.0-flash' });
    const r = await adapter.invoke({ messages: [{ role: 'user', content: 'x' }] });
    assert.equal(r.state, 'unverified');
    assert.equal(r.code, 'E_NO_MODEL_ID', 'the provider did not name a model, so the result cannot claim one');
    assert.equal(JSON.stringify(r).includes('nameless'), false, 'an unnamed answer is not presented as the answer');
  } finally {
    await stub.close();
  }
});

test('fallback: via.model is the served id only, never the configured one', async () => {
  const localStop = refused('E_NO_LOCAL_MODEL', 'no local model answered', { attempts: [{ kind: 'ollama', step: 'discover', state: 'unavailable', code: 'E_DAEMON_UNREACHABLE' }] });
  // The provider is configured with a model id on purpose: `via.model` must come from what the provider served, never from
  // what this side asked for.
  const nameless = { provider: 'gemini', model: 'gemini-2.0-flash', invoke: async () => ({ state: 'served', code: null, reason: null, content: 'x', requestedModelId: 'gemini-2.0-flash' }) };
  const fb = createFallback({ gateway: { invoke: async () => localStop }, store: memStore('fallback-online'), onlineFactory: () => nameless });
  const r = await fb.invoke({ messages: [] });
  assert.equal(r.via.model, null, 'no served id means no model claim');
  assert.equal(r.via.provider, 'gemini');

  const named = { provider: 'gemini', invoke: async () => ({ state: 'served', code: null, reason: null, content: 'x', servedModelId: 'gemini-2.0-flash-001' }) };
  const fb2 = createFallback({ gateway: { invoke: async () => localStop }, store: memStore('fallback-online'), onlineFactory: () => named });
  assert.equal((await fb2.invoke({ messages: [] })).via.model, 'gemini-2.0-flash-001', 'the served id is what is reported');
});

test('online profile: an over-window conversation is refused as E_CONTEXT_BUDGET before any request exists', async () => {
  let requests = 0;
  const stub = await geminiStub(() => { requests += 1; return { status: 200, body: JSON.stringify({ candidates: [{ content: { parts: [{ text: 'x' }] } }], modelVersion: 'gemini-2.0-flash' }) }; });
  try {
    const adapter = createGeminiAdapter({ transport: stubTransport(stub.base), apiKey: 'k' });
    const huge = 'x'.repeat(200000);
    const r = await adapter.invoke({ messages: [{ role: 'user', content: huge }] });
    assert.equal(r.state, 'refused');
    assert.equal(r.code, 'E_CONTEXT_BUDGET');
    assert.match(r.reason, /over the \d+ the online profile allows/, 'the reason says the profile is what refused it');
    assert.match(r.reason, /before sending/);
    assert.equal(requests, 0, 'nothing was sent: the refusal happens before the body exists');
  } finally {
    await stub.close();
  }

  // Between the budget and the raw window: ~3,500 estimated tokens fits a 4,096 window but not 4,096 minus the 1,024 output
  // cap, so this case pins that the output cap is subtracted from the budget rather than ignored.
  const between = await geminiStub(() => { requests += 1; return { status: 200, body: JSON.stringify({ candidates: [{ content: { parts: [{ text: 'x' }] } }], modelVersion: 'gemini-2.0-flash' }) }; });
  try {
    const adapter = createGeminiAdapter({ transport: stubTransport(between.base), apiKey: 'k' });
    const mid = await adapter.invoke({ messages: [{ role: 'user', content: 'y'.repeat(12600) }] });
    assert.equal(mid.code, 'E_CONTEXT_BUDGET', 'the output cap is part of the budget');
    assert.equal(requests, 0);
  } finally {
    await between.close();
  }

  // A short conversation on the same adapter still goes out: the budget refuses the oversized one only.
  const small = await geminiStub(() => ({ status: 200, body: JSON.stringify({ candidates: [{ content: { parts: [{ text: 'ok' }] } }], modelVersion: 'gemini-2.0-flash' }) }));
  try {
    const adapter = createGeminiAdapter({ transport: stubTransport(small.base), apiKey: 'k' });
    const r2 = await adapter.invoke({ messages: [{ role: 'user', content: 'short' }] });
    assert.equal(r2.state, 'served');
    assert.equal(small.seen.length, 1);
  } finally {
    await small.close();
  }
});

test('online profile: a resolved online profile is required to plan, and the plan is what the adapter sends', async () => {
  assert.throws(() => planOnlineRequest({ messages: [] }), /a resolved profile is required/);
  const profile = resolveOnlineProfile({ model: 'gemini-2.0-flash' });
  assert.equal(profile.profileId, 'conservative-4k', 'the online path starts from the same conservative profile as local');
  const plan = planOnlineRequest({ profile, messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(plan.ok, true);
  assert.equal(plan.body.generationConfig.maxOutputTokens, profile.maxOutput.value);
  const capped = planOnlineRequest({ profile, messages: [{ role: 'user', content: 'hi' }], maxOutputTokens: 64 });
  assert.equal(capped.body.generationConfig.maxOutputTokens, 64, 'a smaller cap is honored');
  const over = planOnlineRequest({ profile, messages: [{ role: 'user', content: 'x'.repeat(200000) }] });
  assert.equal(over.code, 'E_CONTEXT_BUDGET');
});

test('gemini adapter: a system message becomes the system instruction, never a user turn', async () => {
  const stub = await geminiStub(() => ({ status: 200, body: JSON.stringify({ candidates: [{ content: { parts: [{ text: 'ok' }] } }], modelVersion: 'gemini-2.0-flash' }) }));
  try {
    const adapter = createGeminiAdapter({ transport: stubTransport(stub.base), apiKey: 'k' });
    const r = await adapter.invoke({
      messages: [
        { role: 'system', content: 'You are the coder brain.' },
        { role: 'user', content: 'do the thing' },
        { role: 'assistant', content: 'done' },
        { role: 'user', content: 'and again' },
      ],
    });
    assert.equal(r.state, 'served');
    const body = JSON.parse(stub.seen[0].body);
    assert.equal(body.contents.length, 3, 'the conversation turns only');
    assert.equal(body.contents[0].parts[0].text, 'do the thing');
    assert.equal(body.contents[1].role, 'model', 'an assistant turn is a model turn');
    assert.ok(body.systemInstruction, 'the system text is carried as the system instruction');
    assert.match(JSON.stringify(body.systemInstruction), /coder brain/);
    assert.equal(JSON.stringify(body.contents).includes('coder brain'), false, 'the system text is not also a user turn');
  } finally {
    await stub.close();
  }
});

test('online transport: the host rule is an exact match, not a suffix or a prefix', () => {
  assert.equal(classifyOnlineUrl('https://evilgenerativelanguage.googleapis.com/x').code, 'E_ONLINE_HOST_REFUSED');
  assert.equal(classifyOnlineUrl('https://generativelanguage.googleapis.com.evil.test/x').code, 'E_ONLINE_HOST_REFUSED');
  assert.equal(classifyOnlineUrl('https://evil.test/generativelanguage.googleapis.com').code, 'E_ONLINE_HOST_REFUSED');
  assert.equal(classifyOnlineUrl('https://generativelanguage.googleapis.com./x').code, 'E_ONLINE_HOST_REFUSED', 'a trailing dot is a different host');
  assert.equal(classifyOnlineUrl('https://GENERATIVELANGUAGE.googleapis.com/x').ok, true, 'case is the same host');
  assert.equal(classifyOnlineUrl('https://generativelanguage.googleapis.com:443/x').ok, true, 'the https port is allowed');
});

test('online-only with no provider configured: a refusal that names the missing provider, with the skip on the record', async () => {
  let localCalls = 0;
  const fb = createFallback({
    gateway: { invoke: async () => { localCalls += 1; return served({ endpoint: 'http://127.0.0.1:11434', requestedModelId: 'llama3', servedModelId: 'llama3', content: 'local' }); } },
    store: memStore('online-only'),
  });
  const r = await fb.invoke({ messages: [{ role: 'user', content: 'x' }] });
  assert.equal(r.state, 'refused');
  assert.equal(r.code, 'E_CLOUD_DISABLED');
  assert.match(r.reason, /no online provider is configured/);
  assert.equal(localCalls, 0, 'online-only never touches the local model');
  assert.equal(r.attempts.length, 1, 'the local skip is on the record');
  assert.equal(r.attempts[0].step, 'skip');
  assert.equal(r.localSkipped, 'online-only');
});

test('composed: the adapter through the real transport to an injected fetch serves on the provider host only', async () => {
  const seen = [];
  const fakeFetch = async (url, init) => {
    seen.push({ url: String(url), headers: init && init.headers, redirect: init && init.redirect });
    return { ok: true, status: 200, text: async () => JSON.stringify({ candidates: [{ content: { parts: [{ text: 'composed' }] } }], modelVersion: 'gemini-2.0-flash' }) };
  };
  const transport = createOnlineTransport({ fetchImpl: fakeFetch });
  const adapter = createGeminiAdapter({ transport, apiKey: 'k' });
  const r = await adapter.invoke({ messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(r.state, 'served');
  assert.equal(seen.length, 1);
  assert.match(seen[0].url, /^https:\/\/generativelanguage\.googleapis\.com\//, 'the real transport builds the provider URL');
  assert.equal(seen[0].headers['x-goog-api-key'], 'k');
  assert.equal(seen[0].redirect, 'manual', 'the transport never follows a redirect');

  const loopback = createGeminiAdapter({ transport: createOnlineTransport({ fetchImpl: fakeFetch }), baseUrl: 'https://127.0.0.1', apiKey: 'k' });
  const r2 = await loopback.invoke({ messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(r2.state, 'refused');
  assert.equal(r2.code, 'E_ONLINE_HOST_REFUSED', 'a configured base URL cannot widen the fixed host set');
});

test('notice: the first line is a neutral frame with the real cause inside it, never a false "did not answer"', () => {
  const cors = buildFallbackNotice({ cause: 'E_CORS', provider: 'gemini', model: 'gemini-2.0-flash' });
  assert.equal(/did not answer/i.test(cors.title), false, 'a CORS block is not the daemon failing to answer');
  assert.match(cors.title, /The local model could not be used/);
  assert.match(cors.title, /CORS|browser blocked|may be running/, 'the cause sentence is inside the frame');
  assert.match(cors.title, /gemini\/gemini-2\.0-flash/, 'the title names where the reply came from');

  const down = buildFallbackNotice({ cause: 'local-down', provider: 'gemini', downSince: '2026-12-01T14:00:00Z' });
  assert.match(down.title, /still marked down/);
  assert.match(down.title, /2026-12-01/);

  const only = buildFallbackNotice({ cause: 'online-only', provider: 'gemini' });
  assert.match(only.title, /online model only/);

  const unknown = buildFallbackNotice({ cause: 'E_SOMETHING_NEW', provider: 'gemini' });
  assert.equal(/did not answer/i.test(unknown.title), false, 'even an unknown cause keeps the neutral frame');
});

// The name that started this: on 2026-12-10 gemini-2.0-flash answered HTTP 404 "no longer available to new users" for a
// fresh key. The adapter has to say the name is dead, with the provider's own sentence, rather than report it as the
// provider failing to answer usefully - otherwise the person retries a request that can never succeed.
test('gemini adapter: a retired model name is reported as dead, with the provider sentence', async () => {
  const stub = await geminiStub(() => ({ status: 404, body: JSON.stringify({
    error: { code: 404, message: 'This model models/gemini-2.0-flash is no longer available to new users. Please update your code to use models/gemini-3.5-flash-lite.' },
  }) }));
  try {
    const adapter = createGeminiAdapter({ transport: stubTransport(stub.base), apiKey: 'k', model: 'gemini-2.0-flash' });
    const r = await adapter.invoke({ messages: [{ role: 'user', content: 'hi' }] });
    assert.equal(r.state, 'unavailable');
    assert.match(String(r.reason), /this model name is dead/);
    assert.match(String(r.reason), /no longer available to new users/, 'the provider sentence is carried, not paraphrased away');
  } finally {
    await stub.close();
  }
});

// The provider's 503 in the middle of a row (2026-12-10, "This model is currently experiencing high demand") is not a
// wrong request: the notice has to say it is temporary and that trying again shortly is the fix.
test('gemini adapter: a 503 says the provider is busy and to try again, not that the request was wrong', async () => {
  const stub = await geminiStub(() => ({ status: 503, body: JSON.stringify({
    error: { code: 503, message: 'This model is currently experiencing high demand. Spikes in demand are usually temporary. Please try again later.' },
  }) }));
  try {
    const adapter = createGeminiAdapter({ transport: stubTransport(stub.base), apiKey: 'k' });
    const r = await adapter.invoke({ messages: [{ role: 'user', content: 'hi' }] });
    assert.equal(r.state, 'unavailable');
    assert.match(String(r.reason), /temporary problem/);
    assert.match(String(r.reason), /trying again in a minute is the fix/);
    assert.match(String(r.reason), /high demand/, 'the provider sentence is carried');
  } finally {
    await stub.close();
  }
});
