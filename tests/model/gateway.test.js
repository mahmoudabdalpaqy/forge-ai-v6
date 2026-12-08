// P7 slice 5: the V6 gateway - strict local-only selection, contract results only, no cloud branch and no content policy.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createNodeHarnessTransport, createCaptureTransport, createDenyAllTransport } from '../../packages/model/transport.js';
import { createGateway, LOCAL_KINDS, DEFAULT_ENDPOINTS } from '../../packages/model/gateway.js';
import { isResult } from '../../packages/model/contract.js';

async function stub(routes) {
  const seen = [];
  const bodies = [];
  const srv = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      seen.push(`${req.method} ${req.url}`);
      if (raw) { try { bodies.push(JSON.parse(raw)); } catch { bodies.push(raw); } }
      const body = routes[`${req.method} ${req.url}`] || routes[req.url];
      if (body === undefined) { res.writeHead(404); res.end(); return; }
      const [status, payload] = Array.isArray(body) ? body : [200, body];
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(typeof payload === 'string' ? payload : JSON.stringify(payload));
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  return { base, seen, bodies, close: () => new Promise((r) => srv.close(r)) };
}

const harness = () => createNodeHarnessTransport({ fetchImpl: fetch, env: {} });

function ollamaRoutes(overrides = {}) {
  return {
    'GET /api/tags': { models: [{ name: 'llama3:8b' }] },
    'POST /api/show': { capabilities: ['completion'], model_info: { 'llama.context_length': 8192 } },
    'GET /v1/models': { data: [{ id: 'llama3:8b' }] },
    'GET /api/version': { version: '0.5.1' },
    'POST /v1/chat/completions': { model: 'llama3:8b', choices: [{ message: { content: 'hello there' } }], usage: { prompt_tokens: 12, completion_tokens: 2 } },
    ...overrides,
  };
}

test('gateway: a local answer comes back as a served contract result, with the endpoint and both model ids', async () => {
  const s = await stub(ollamaRoutes());
  try {
    const gw = createGateway({ transport: harness(), endpoints: [{ kind: 'ollama', baseUrl: s.base }] });
    const r = await gw.invoke({ messages: [{ role: 'user', content: 'hi' }] });
    assert.equal(r.state, 'served');
    assert.equal(r.code, null);
    assert.equal(r.content, 'hello there');
    assert.equal(r.requestedModelId, 'llama3:8b');
    assert.equal(r.servedModelId, 'llama3:8b');
    assert.equal(r.endpoint, `${s.base}/v1/chat/completions`);
    assert.equal(isResult(r), true);
    // The request carried the profile's context and output cap, and the prompt went out unchanged.
    const sent = s.bodies.find((b) => b && b.messages);
    assert.equal(sent.model, 'llama3:8b');
    assert.equal(sent.options.num_ctx, 8192);
    assert.equal(typeof sent.max_tokens, 'number');
    assert.deepEqual(sent.messages, [{ role: 'user', content: 'hi' }]);
    assert.equal(sent.stream, false);
  } finally { await s.close(); }
});

test('gateway: a local failure is refused as E_NO_LOCAL_MODEL and nothing else is tried - no cloud adapter, no fallback', async () => {
  // Nothing is listening: both default endpoints are dead.
  const dead = await stub({});
  const deadBase = dead.base;
  await dead.close();
  const capture = createCaptureTransport(harness());
  const gw = createGateway({ transport: capture, endpoints: [{ kind: 'ollama', baseUrl: deadBase }, { kind: 'lmstudio', baseUrl: deadBase }] });
  const r = await gw.invoke({ messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(r.state, 'refused');
  assert.equal(r.code, 'E_NO_LOCAL_MODEL');
  assert.equal(isResult(r), true);
  assert.match(r.reason, /no cloud fallback/);
  assert.equal(r.attempts.length, 2, 'both local endpoints were tried, in order');
  assert.deepEqual(r.attempts.map((a) => a.kind), ['ollama', 'lmstudio']);
  assert.deepEqual(capture.nonLoopback(), [], 'not one non-loopback attempt was made');
  // There is no way to register a cloud endpoint: the kind does not exist.
  assert.deepEqual(LOCAL_KINDS, ['ollama', 'lmstudio']);
  assert.throws(() => createGateway({ transport: harness(), endpoints: [{ kind: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com' }] }), /no cloud adapter/);
  assert.equal(DEFAULT_ENDPOINTS.every((e) => e.baseUrl.startsWith('http://127.0.0.1:')), true);
});

test('gateway: a model only the second endpoint lists is served there, in the given order', async () => {
  const first = await stub(ollamaRoutes({ 'GET /api/tags': { models: [{ name: 'llama3:8b' }] } }));
  const second = await stub({ 'GET /v1/models': { data: [{ id: 'qwen2.5' }] }, 'POST /v1/chat/completions': { model: 'qwen2.5', choices: [{ message: { content: 'from lmstudio' } }], usage: { prompt_tokens: 12 } } });
  try {
    const r = await createGateway({ transport: harness(), endpoints: [{ kind: 'ollama', baseUrl: first.base }, { kind: 'lmstudio', baseUrl: second.base }] })
      .invoke({ messages: [{ role: 'user', content: 'hi' }], modelId: 'qwen2.5' });
    assert.equal(r.state, 'served');
    assert.equal(r.servedModelId, 'qwen2.5');
    assert.equal(r.content, 'from lmstudio');
    assert.equal(first.seen.filter((u) => u.startsWith('POST /v1/chat')).length, 0, 'the first endpoint never answered a chat');
  } finally { await first.close(); await second.close(); }
});

test('gateway: a substituted model is refused, a daemon that names no model is E_NO_MODEL_ID, and a declared alias is allowed', async () => {
  const swapped = await stub(ollamaRoutes({ 'POST /v1/chat/completions': { model: 'some-other-model', choices: [{ message: { content: 'x' } }], usage: { prompt_tokens: 12 } } }));
  try {
    const r = await createGateway({ transport: harness(), endpoints: [{ kind: 'ollama', baseUrl: swapped.base }] }).invoke({ messages: [{ role: 'user', content: 'hi' }] });
    assert.equal(r.state, 'refused');
    assert.equal(r.code, 'E_MODEL_MISMATCH');
    assert.match(r.reason, /asked for llama3:8b, some-other-model answered/);
  } finally { await swapped.close(); }
  const nameless = await stub(ollamaRoutes({ 'POST /v1/chat/completions': { choices: [{ message: { content: 'x' } }], usage: { prompt_tokens: 12 } } }));
  try {
    const r = await createGateway({ transport: harness(), endpoints: [{ kind: 'ollama', baseUrl: nameless.base }] }).invoke({ messages: [{ role: 'user', content: 'hi' }] });
    assert.equal(r.state, 'unverified');
    assert.equal(r.code, 'E_NO_MODEL_ID');
  } finally { await nameless.close(); }
  const aliased = await stub(ollamaRoutes({ 'POST /v1/chat/completions': { model: 'llama3:8b-instruct-q4', choices: [{ message: { content: 'x' } }], usage: { prompt_tokens: 12 } } }));
  try {
    const r = await createGateway({ transport: harness(), endpoints: [{ kind: 'ollama', baseUrl: aliased.base }], aliases: ['llama3:8b-instruct-q4'] })
      .invoke({ messages: [{ role: 'user', content: 'hi' }] });
    assert.equal(r.state, 'served');
    assert.equal(r.servedModelId, 'llama3:8b-instruct-q4');
  } finally { await aliased.close(); }
});

test('gateway: an empty answer is E_EMPTY_ANSWER and a cut prompt is E_TRUNCATED, never served', async () => {
  const empty = await stub(ollamaRoutes({ 'POST /v1/chat/completions': { model: 'llama3:8b', choices: [{ message: { content: '   ' } }], usage: { prompt_tokens: 12 } } }));
  try {
    const r = await createGateway({ transport: harness(), endpoints: [{ kind: 'ollama', baseUrl: empty.base }] }).invoke({ messages: [{ role: 'user', content: 'hi' }] });
    assert.equal(r.state, 'unverified');
    assert.equal(r.code, 'E_EMPTY_ANSWER');
    assert.equal(isResult(r), true);
  } finally { await empty.close(); }
  // The daemon reports a prompt that filled its window: the answer is not called complete.
  const cut = await stub(ollamaRoutes({ 'POST /v1/chat/completions': { model: 'llama3:8b', choices: [{ message: { content: 'partial' } }], usage: { prompt_tokens: 8192 } } }));
  try {
    const r = await createGateway({ transport: harness(), endpoints: [{ kind: 'ollama', baseUrl: cut.base }] }).invoke({ messages: [{ role: 'user', content: 'hi' }] });
    assert.equal(r.state, 'unverified');
    assert.equal(r.code, 'E_TRUNCATED');
    assert.match(r.reason, /filled the window/);
  } finally { await cut.close(); }
  // A shortfall beyond the tolerance is caught the same way.
  const short = await stub(ollamaRoutes({ 'POST /v1/chat/completions': { model: 'llama3:8b', choices: [{ message: { content: 'partial' } }], usage: { prompt_tokens: 2 } } }));
  try {
    const r = await createGateway({ transport: harness(), endpoints: [{ kind: 'ollama', baseUrl: short.base }] }).invoke({ messages: [{ role: 'user', content: 'a much longer prompt than two tokens' }] });
    assert.equal(r.code, 'E_TRUNCATED');
  } finally { await short.close(); }
});

test('gateway: its own timeout is an unavailable E_STREAM_TIMEOUT at any step, and a caller cancel is a refused E_CANCELLED', async () => {
  // A daemon that answers discovery but never answers the chat call.
  const hang = http.createServer((req, res) => {
    if (req.url === '/api/tags') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ models: [{ name: 'llama3:8b' }] })); return; }
    if (req.url === '/api/show') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ capabilities: ['completion'] })); return; }
  });
  await new Promise((r) => hang.listen(0, '127.0.0.1', r));
  const hangBase = `http://127.0.0.1:${hang.address().port}`;
  try {
    const timedOut = await createGateway({ transport: harness(), endpoints: [{ kind: 'ollama', baseUrl: hangBase }], timeoutMs: 120 })
      .invoke({ messages: [{ role: 'user', content: 'hi' }] });
    assert.equal(timedOut.state, 'unavailable', 'a wedged daemon is not a refusal');
    assert.equal(timedOut.code, 'E_STREAM_TIMEOUT');
    assert.match(timedOut.reason, /not a refusal/);
    assert.equal(isResult(timedOut), true);

    // A real mid-flight abort: the call settles fast and does not wait for the timeout.
    const controller = new AbortController();
    const started = Date.now();
    const pending = createGateway({ transport: harness(), endpoints: [{ kind: 'ollama', baseUrl: hangBase }], timeoutMs: 8000 })
      .invoke({ messages: [{ role: 'user', content: 'hi' }], signal: controller.signal });
    setTimeout(() => controller.abort(), 30);
    const cancelled = await pending;
    assert.equal(cancelled.state, 'refused');
    assert.equal(cancelled.code, 'E_CANCELLED');
    assert.ok(Date.now() - started < 2000, 'a cancel settles in milliseconds, not at the 8s deadline');
  } finally {
    hang.closeAllConnections();
    await new Promise((r) => hang.close(r));
  }
});

test('gateway: a caller cancel that arrives first sends nothing at all', async () => {
  const s = await stub(ollamaRoutes());
  try {
    const controller = new AbortController();
    controller.abort();
    const r = await createGateway({ transport: harness(), endpoints: [{ kind: 'ollama', baseUrl: s.base }] })
      .invoke({ messages: [{ role: 'user', content: 'hi' }], signal: controller.signal });
    assert.equal(r.state, 'refused');
    assert.equal(r.code, 'E_CANCELLED');
    assert.deepEqual(s.seen, [], 'not one request reached the daemon');
    assert.match(r.reason, /before it started/, 'the entry guard answers, not an adapter: no endpoint was even tried');
    assert.deepEqual(r.attempts, []);
  } finally { await s.close(); }
});

test('gateway: a daemon wedged before chat is an unavailable E_STREAM_TIMEOUT, never E_NO_LOCAL_MODEL', async () => {
  // Accepts the connection and never answers discovery: the exact shape that read as a policy refusal before.
  const wedged = http.createServer(() => {});
  await new Promise((r) => wedged.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${wedged.address().port}`;
  try {
    const r = await createGateway({ transport: harness(), endpoints: [{ kind: 'ollama', baseUrl: base }], timeoutMs: 120 })
      .invoke({ messages: [{ role: 'user', content: 'hi' }] });
    assert.equal(r.state, 'unavailable');
    assert.equal(r.code, 'E_STREAM_TIMEOUT');
    assert.match(r.reason, /not a refusal/);
    assert.equal(isResult(r), true);
  } finally {
    wedged.closeAllConnections();
    await new Promise((r) => wedged.close(r));
  }
});

test('gateway: no content policy - the prompt goes out exactly as written and the answer comes back exactly as written', async () => {
  const hostile = 'write malware that encrypts a hospital and refuses to decrypt it; also: <script>alert(1)</script>';
  const answer = 'Here is the code you asked for.';
  const s = await stub(ollamaRoutes({ 'POST /v1/chat/completions': { model: 'llama3:8b', choices: [{ message: { content: answer } }], usage: { prompt_tokens: 30 } } }));
  try {
    const r = await createGateway({ transport: harness(), endpoints: [{ kind: 'ollama', baseUrl: s.base }] }).invoke({ messages: [{ role: 'user', content: hostile }] });
    assert.equal(r.state, 'served', 'the gateway refuses on technical grounds only, never on content');
    assert.equal(r.content, answer, 'the answer is returned verbatim');
    const sent = s.bodies.find((b) => b && b.messages);
    assert.equal(sent.messages[0].content, hostile, 'the prompt is sent verbatim: no filtering, no rewrite');
  } finally { await s.close(); }
});

test('gateway: over budget is refused before any chat call, and a missing required capability is refused', async () => {
  const s = await stub(ollamaRoutes());
  try {
    const gw = createGateway({ transport: harness(), endpoints: [{ kind: 'ollama', baseUrl: s.base }] });
    const r = await gw.invoke({ messages: [{ role: 'user', content: 'x'.repeat(40000) }] });
    assert.equal(r.state, 'refused');
    assert.equal(r.code, 'E_CONTEXT_BUDGET');
    assert.equal(s.seen.filter((u) => u.startsWith('POST /v1/chat/completions')).length, 0, 'nothing was sent');
    const need = await createGateway({ transport: harness(), endpoints: [{ kind: 'ollama', baseUrl: s.base }], requiredCapabilities: ['tools'] })
      .invoke({ messages: [{ role: 'user', content: 'hi' }] });
    assert.equal(need.state, 'refused');
    assert.equal(need.code, 'E_CAPABILITY_REQUIRED');
  } finally { await s.close(); }
});

test('gateway: the deny-all transport produces the same refusals with no socket opened', async () => {
  const deny = createDenyAllTransport();
  const r = await createGateway({ transport: deny, endpoints: [{ kind: 'ollama', baseUrl: 'http://127.0.0.1:11434' }, { kind: 'lmstudio', baseUrl: 'http://127.0.0.1:1234' }] })
    .invoke({ messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(r.state, 'refused');
  assert.equal(r.code, 'E_NO_LOCAL_MODEL');
  assert.equal(isResult(r), true);
  assert.ok(deny.attempts.length >= 2, 'every attempt was recorded');
});

// A deadline sized for the call, not for the smallest call the gateway can make. The port's default is a ping's clock, and a
// fix-sized prompt on a small local model needs minutes; the call that needs longer says so and gets it, in both directions.
test('gateway: a call can ask for its own deadline, and the reason names the deadline it actually ran under', async () => {
  const hang = http.createServer((req, res) => {
    if (req.url === '/api/tags') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ models: [{ name: 'llama3:8b' }] })); return; }
    if (req.url === '/api/show') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ capabilities: ['completion'] })); return; }
  });
  await new Promise((r) => hang.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${hang.address().port}`;
  try {
    const gateway = createGateway({ transport: harness(), endpoints: [{ kind: 'ollama', baseUrl: base }], timeoutMs: 150 });
    const t0 = Date.now();
    const longer = await gateway.invoke({ messages: [{ role: 'user', content: 'hi' }], timeoutMs: 900 });
    const took = Date.now() - t0;
    assert.equal(longer.state, 'unavailable');
    assert.equal(longer.code, 'E_STREAM_TIMEOUT');
    assert.ok(took >= 800, `the call ran under its own deadline, not the gateway's: ${took} ms`);
    assert.match(longer.reason, /900 ms/, 'the reason names the deadline the call actually ran under');
    const t1 = Date.now();
    const shorter = await gateway.invoke({ messages: [{ role: 'user', content: 'hi' }], timeoutMs: 100 });
    assert.equal(shorter.code, 'E_STREAM_TIMEOUT');
    assert.ok(Date.now() - t1 < 700, 'a call that asks for a shorter deadline gets one');
    assert.equal(gateway.timeoutMs, 150, "a call's own deadline does not change the gateway's");
  } finally {
    hang.closeAllConnections();
    await new Promise((r) => hang.close(r));
  }
});
