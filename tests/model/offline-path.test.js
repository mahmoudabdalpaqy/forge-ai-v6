// P7 slice 6 (ADR-P7-06): the full V6 model path with egress captured and with egress denied.
// The assertion, phrased exactly as the design words it: zero non-loopback attempts on the V6 model path.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createNodeHarnessTransport, createBrowserTransport, createCaptureTransport, createDenyAllTransport, isLoopbackHost } from '../../packages/model/transport.js';
import { createGateway } from '../../packages/model/gateway.js';
import { createOllamaAdapter } from '../../packages/model/adapters.js';
import { isResult } from '../../packages/model/contract.js';

const harness = () => createNodeHarnessTransport({ fetchImpl: fetch, env: {} });

async function stub(routes) {
  const seen = [];
  const srv = http.createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`);
    const body = routes[`${req.method} ${req.url}`] || routes[req.url];
    if (body === undefined) { res.writeHead(404); res.end(); return; }
    const [status, payload, headers] = Array.isArray(body) ? body : [200, body, {}];
    res.writeHead(status, { 'content-type': 'application/json', ...(headers || {}) });
    res.end(typeof payload === 'string' ? payload : JSON.stringify(payload));
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { base: `http://127.0.0.1:${srv.address().port}`, seen, close: () => new Promise((r) => srv.close(r)) };
}

const ROUTES = (chat) => ({
  'GET /api/tags': { models: [{ name: 'llama3:8b' }] },
  'POST /api/show': { capabilities: ['completion'], model_info: { 'llama.context_length': 8192 } },
  'POST /v1/chat/completions': chat,
});

const ANSWER = { model: 'llama3:8b', choices: [{ message: { content: 'hello' } }], usage: { prompt_tokens: 12 } };

test('offline: the full V6 model path makes zero non-loopback attempts, case by case', async () => {
  const capture = createCaptureTransport(harness());
  const cases = [];
  const run = async (label, routes, messages = [{ role: 'user', content: 'hi' }], opts = {}) => {
    const s = await stub(routes);
    try {
      const gw = createGateway({ transport: capture, endpoints: [{ kind: 'ollama', baseUrl: s.base }, { kind: 'lmstudio', baseUrl: s.base }], timeoutMs: opts.timeoutMs || 8000, requiredCapabilities: opts.requiredCapabilities });
      const r = await gw.invoke({ messages, modelId: opts.modelId });
      assert.equal(isResult(r), true, `${label}: every answer is a contract result`);
      cases.push({ label, state: r.state, code: r.code });
      return { r, s };
    } finally { await s.close(); }
  };

  assert.equal((await run('served', ROUTES(ANSWER))).r.state, 'served');
  assert.equal((await run('wrong model', ROUTES({ ...ANSWER, model: 'other' }))).r.code, 'E_MODEL_MISMATCH');
  assert.equal((await run('empty answer', ROUTES({ ...ANSWER, choices: [{ message: { content: '' } }] }))).r.code, 'E_EMPTY_ANSWER');
  assert.equal((await run('no model id', ROUTES({ choices: [{ message: { content: 'x' } }], usage: { prompt_tokens: 12 } }))).r.code, 'E_NO_MODEL_ID');
  assert.equal((await run('truncation', ROUTES({ ...ANSWER, usage: { prompt_tokens: 8192 } }))).r.code, 'E_TRUNCATED');
  assert.equal((await run('capability gap', ROUTES(ANSWER), [{ role: 'user', content: 'hi' }], { requiredCapabilities: ['tools'] })).r.code, 'E_CAPABILITY_REQUIRED');
  assert.equal((await run('over budget', ROUTES(ANSWER), [{ role: 'user', content: 'x'.repeat(40000) }])).r.code, 'E_CONTEXT_BUDGET');
  const redirectRun = await run('redirect', { 'GET /api/tags': [302, '', { location: 'https://example.com/api/tags' }] });
  assert.equal(redirectRun.r.code, 'E_NO_LOCAL_MODEL');
  // The no-model sentence carries what each attempt meant, so copy built from it cannot call a redirect a daemon that
  // is not running (slice 6 r1). The refusal names the redirect and never the "nothing is listening" wording.
  assert.match(redirectRun.r.reason, /redirect/i);
  assert.match(redirectRun.r.reason, /refuses to follow it/i);
  assert.doesNotMatch(redirectRun.r.reason, /nothing is listening/i);
  // A daemon that accepts the connection and never answers: the deadline is the only way out.
  const wedged = http.createServer(() => {});
  await new Promise((r) => wedged.listen(0, '127.0.0.1', r));
  try {
    const r = await createGateway({ transport: capture, endpoints: [{ kind: 'ollama', baseUrl: `http://127.0.0.1:${wedged.address().port}` }], timeoutMs: 120 })
      .invoke({ messages: [{ role: 'user', content: 'hi' }] });
    assert.equal(r.code, 'E_STREAM_TIMEOUT');
    cases.push({ label: 'hung daemon', state: r.state, code: r.code });
  } finally {
    wedged.closeAllConnections();
    await new Promise((r) => wedged.close(r));
  }

  // The assertion the design words exactly this way.
  assert.deepEqual(capture.nonLoopback(), [], 'zero non-loopback attempts on the V6 model path');
  assert.ok(capture.attempts.length > 0, 'the capture saw the attempts it is judging');
  for (const a of capture.attempts) assert.equal(isLoopbackHost(a.host), true, `${a.url} was loopback`);
  assert.ok(cases.length >= 9);
});

test('offline: the deny-all transport produces refusals with no socket opened', async () => {
  const s = await stub(ROUTES(ANSWER));
  const deny = createDenyAllTransport();
  try {
    const gw = createGateway({ transport: deny, endpoints: [{ kind: 'ollama', baseUrl: s.base }] });
    const r = await gw.invoke({ messages: [{ role: 'user', content: 'hi' }] });
    assert.equal(isResult(r), true);
    assert.equal(r.state, 'refused');
    assert.equal(r.code, 'E_NO_LOCAL_MODEL');
    assert.ok(deny.attempts.length >= 1, 'the deny-all transport recorded the attempt');
    assert.deepEqual(s.seen, [], 'the server received nothing at all');
  } finally { await s.close(); }
});

test('offline: a cloud endpoint cannot even be registered on the V6 path', async () => {
  const capture = createCaptureTransport(harness());
  assert.throws(() => createGateway({ transport: capture, endpoints: [{ kind: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta' }] }), /no cloud adapter/);
  assert.throws(() => createGateway({ transport: capture, endpoints: [{ kind: 'openrouter', baseUrl: 'https://openrouter.ai/api/v1' }] }), /no cloud adapter/);
  assert.deepEqual(capture.attempts, [], 'nothing was even attempted');
});

test('offline: an adapter driven straight at a public URL is refused before any socket, and the capture records it', async () => {
  const capture = createCaptureTransport(harness());
  const adapter = createOllamaAdapter({ transport: capture, baseUrl: 'https://generativelanguage.googleapis.com/v1beta' });
  const r = await adapter.discover();
  assert.equal(r.state, 'refused');
  assert.equal(r.code, 'E_NON_LOOPBACK');
  const escapes = capture.nonLoopback();
  assert.equal(escapes.length, 1, 'the attempt is recorded as non-loopback');
  assert.equal(escapes[0].code, 'E_NON_LOOPBACK');
  assert.equal(escapes[0].decision, 'refused', 'and it never left: the transport refused it');
});

test('offline: a malformed URL counts as a non-loopback attempt, fail-closed, and is not an escape', async () => {
  const capture = createCaptureTransport(harness());
  const adapter = createOllamaAdapter({ transport: capture, baseUrl: 'http://' });
  const r = await adapter.discover();
  assert.equal(r.state, 'refused');
  assert.equal(capture.nonLoopback().length, 1, 'an unparseable URL is counted, so a malformed attempt cannot read as loopback');
});

test('offline: a base URL the parser cannot read at all is still counted, with an empty host', async () => {
  // The capture's own parse of the request URL fails here (unlike 'http://', which parses to the host 'api'), so this
  // pins the fail-closed fallback itself: an unreadable attempt is recorded with host '' and counted as non-loopback.
  const capture = createCaptureTransport(harness());
  const adapter = createOllamaAdapter({ transport: capture, baseUrl: 'http://[' });
  const r = await adapter.discover();
  assert.equal(r.state, 'refused');
  assert.equal(capture.attempts.length, 1, 'the attempt is recorded even though the inner transport refused it');
  assert.equal(capture.attempts[0].host, '', 'an unparseable URL records no host rather than an invented loopback one');
  assert.equal(capture.nonLoopback().length, 1, 'and it is counted as non-loopback, fail-closed');
});

test('offline: a CORS refusal reaches the caller as refused E_NO_LOCAL_MODEL, with E_CORS kept in the attempt trail, and stays loopback', async () => {
  const capture = createCaptureTransport(createBrowserTransport({ fetchImpl: async () => { throw new TypeError('Failed to fetch'); } }));
  const r = await createGateway({ transport: capture, endpoints: [{ kind: 'ollama', baseUrl: 'http://127.0.0.1:11434' }] })
    .invoke({ messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(r.state, 'refused');
  assert.equal(r.code, 'E_NO_LOCAL_MODEL');
  assert.equal(capture.attempts.some((a) => a.code === 'E_CORS'), true, 'the cause is not lost: E_CORS is in the attempt trail');
  // One line, one claim: the CORS sentence reaches the sentence a person would read, and it does not say the daemon is down.
  assert.match(r.reason, /may be running/i, 'the gateway reason carries the CORS sentence, which says the daemon may be running');
  assert.deepEqual(capture.nonLoopback(), []);
  assert.equal(capture.attempts.every((a) => isLoopbackHost(a.host)), true);
});

test('offline: a cancel while discovery hangs settles as E_CANCELLED, and the signal really reaches discover', async () => {
  const wedged = http.createServer(() => {});
  await new Promise((r) => wedged.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${wedged.address().port}`;
  try {
    const controller = new AbortController();
    const started = Date.now();
    const pending = createGateway({ transport: harness(), endpoints: [{ kind: 'ollama', baseUrl: base }], timeoutMs: 8000 })
      .invoke({ messages: [{ role: 'user', content: 'hi' }], signal: controller.signal });
    setTimeout(() => controller.abort(), 30);
    const r = await pending;
    assert.equal(r.state, 'refused');
    assert.equal(r.code, 'E_CANCELLED');
    assert.ok(Date.now() - started < 2000, 'a cancel during discovery does not wait for the deadline');
  } finally {
    wedged.closeAllConnections();
    await new Promise((r) => wedged.close(r));
  }
});
