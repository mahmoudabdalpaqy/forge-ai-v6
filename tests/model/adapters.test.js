// P7 slice 3 (ADR-P7-03): Ollama and LM Studio adapters over the injected transport, against a real loopback stub.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createBrowserTransport, createNodeHarnessTransport } from '../../packages/model/transport.js';
import { createOllamaAdapter, createLmStudioAdapter, requireCapabilities } from '../../packages/model/adapters.js';
import { isResult } from '../../packages/model/contract.js';

async function stub(routes) {
  const seen = [];
  const srv = http.createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`);
    const body = routes[`${req.method} ${req.url}`] || routes[req.url];
    if (!body) { res.writeHead(404); res.end(); return; }
    const [status, payload] = Array.isArray(body) ? body : [200, body];
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(typeof payload === 'string' ? payload : JSON.stringify(payload));
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  return { base, seen, close: () => new Promise((r) => srv.close(r)) };
}

const harness = () => createNodeHarnessTransport({ fetchImpl: fetch, env: {} });

test('adapters: Ollama discovery lists real models and never pulls or downloads one', async () => {
  const s = await stub({
    'GET /api/tags': { models: [{ name: 'llama3:8b', digest: 'sha256:abc', size: 4700000000, details: { family: 'llama' } }] },
    'POST /api/pull': [200, {}],
  });
  try {
    const a = createOllamaAdapter({ transport: harness(), baseUrl: s.base });
    const r = await a.discover();
    assert.equal(r.ok, true);
    assert.deepEqual(r.models.map((m) => m.id), ['llama3:8b']);
    assert.equal(r.models[0].digest, 'sha256:abc');
    assert.equal(r.models[0].size, 4700000000);
    assert.deepEqual(s.seen, ['GET /api/tags'], 'discovery is read-only: nothing was pulled');
  } finally { await s.close(); }
});

test('adapters: a capability the daemon did not declare is refused as E_CAPABILITY_REQUIRED, never assumed', async () => {
  const s = await stub({ 'POST /api/show': { capabilities: ['completion'], model_info: { 'llama.context_length': 8192 } } });
  try {
    const a = createOllamaAdapter({ transport: harness(), baseUrl: s.base });
    const c = await a.capabilities('llama3');
    assert.equal(c.capabilities.streaming.value, true);
    assert.equal(c.capabilities.streaming.source, 'declared');
    assert.equal(c.capabilities.tools.value, false, 'the daemon said what it supports: tools is not in it');
    assert.equal(c.capabilities.contextWindow.value, 8192);
    assert.equal(c.capabilities.maxOutput.source, 'unverified', 'nothing declared the output cap');
    assert.equal(requireCapabilities(c.capabilities, ['streaming', 'contextWindow']).ok, true);
    const refused = requireCapabilities(c.capabilities, ['maxOutput']);
    assert.equal(refused.state, 'refused');
    assert.equal(refused.code, 'E_CAPABILITY_REQUIRED');
    assert.deepEqual(refused.missing, ['maxOutput']);
    assert.equal(requireCapabilities(c.capabilities, ['tools']).code, 'E_CAPABILITY_REQUIRED', 'a declared absence is a refusal too');
  } finally { await s.close(); }
});

test('adapters: a daemon that reports no capabilities leaves every field unverified', async () => {
  const s = await stub({ 'POST /api/show': { model_info: {} } });
  try {
    const a = createOllamaAdapter({ transport: harness(), baseUrl: s.base });
    const c = await a.capabilities('mystery');
    for (const field of ['streaming', 'tools', 'contextWindow', 'maxOutput']) {
      assert.equal(c.capabilities[field].source, 'unverified', `${field} is unverified`);
    }
    assert.equal(requireCapabilities(c.capabilities, ['streaming']).code, 'E_CAPABILITY_REQUIRED');
  } finally { await s.close(); }
});

test('adapters: LM Studio discovery and capabilities read the OpenAI-compatible model list', async () => {
  const s = await stub({ 'GET /v1/models': { data: [{ id: 'qwen2.5', max_context_length: 32768 }, { id: 'other' }] } });
  try {
    const a = createLmStudioAdapter({ transport: harness(), baseUrl: s.base });
    const d = await a.discover();
    assert.deepEqual(d.models.map((m) => m.id), ['qwen2.5', 'other']);
    assert.equal(d.models[0].contextWindow, 32768);
    const c = await a.capabilities('qwen2.5');
    assert.equal(c.capabilities.contextWindow.value, 32768);
    assert.equal(c.capabilities.tools.source, 'unverified', 'the entry did not declare tools');
    const mismatch = await a.capabilities('not-installed');
    assert.equal(mismatch.code, 'E_MODEL_MISMATCH');
  } finally { await s.close(); }
});

test('adapters: health reports latency and version, and a failing endpoint is unavailable, not healthy', async () => {
  const ok = await stub({ 'GET /v1/models': { data: [] }, 'GET /api/version': { version: '0.5.1' } });
  try {
    const h = await createOllamaAdapter({ transport: harness(), baseUrl: ok.base }).health();
    assert.equal(h.ok, true);
    assert.equal(h.version, '0.5.1');
    assert.equal(typeof h.latencyMs, 'number');
  } finally { await ok.close(); }
  const bad = await stub({ 'GET /v1/models': [500, { error: 'boom' }] });
  try {
    const h = await createOllamaAdapter({ transport: harness(), baseUrl: bad.base }).health();
    assert.equal(h.state, 'unavailable', 'a 500 is not health');
    assert.equal(h.code, 'E_HEALTH_FAILED');
    assert.match(h.reason, /HTTP 500/);
  } finally { await bad.close(); }
});

test('adapters: a daemon that is not running is unavailable - unreachable in the harness, a CORS refusal in the page', async () => {
  const s = await stub({});
  const base = s.base;
  await s.close();
  const node = await createOllamaAdapter({ transport: harness(), baseUrl: base }).discover();
  assert.equal(node.state, 'unavailable');
  assert.equal(node.code, 'E_DAEMON_UNREACHABLE');
  const page = await createLmStudioAdapter({ transport: createBrowserTransport({ fetchImpl: fetch }), baseUrl: base }).discover();
  assert.equal(page.state, 'unavailable');
  assert.equal(page.code, 'E_CORS');
  assert.match(page.reason, /CORS/, 'the reason names CORS, and the ambiguity a page cannot resolve');
});

test('adapters: an adapter cannot bypass the transport - a public base URL is refused as E_NON_LOOPBACK', async () => {
  const a = createOllamaAdapter({ transport: harness(), baseUrl: 'https://generativelanguage.googleapis.com/v1beta' });
  const r = await a.discover();
  assert.equal(r.state, 'refused', 'a transport refusal stays a refusal, not an unavailable daemon');
  assert.equal(r.code, 'E_NON_LOOPBACK');
});

test('adapters: LM Studio does not claim streaming as declared when the daemon never declared it', async () => {
  const s = await stub({ 'GET /v1/models': { data: [{ id: 'bare' }] } });
  try {
    const a = createLmStudioAdapter({ transport: harness(), baseUrl: s.base });
    const c = await a.capabilities('bare');
    assert.equal(c.capabilities.streaming.source, 'unverified', 'a bare entry declares nothing');
    assert.equal(c.capabilities.streaming.value, null);
    assert.equal(requireCapabilities(c.capabilities, ['streaming']).code, 'E_CAPABILITY_REQUIRED');
  } finally { await s.close(); }
});

test('adapters: a malformed model list yields a state, never a throw and never a nameless model', async () => {
  const o = await stub({ 'GET /api/tags': { models: [null, {}, { name: '   ' }, { name: 'good:1b' }] } });
  try {
    const r = await createOllamaAdapter({ transport: harness(), baseUrl: o.base }).discover();
    assert.equal(r.ok, true);
    assert.deepEqual(r.models.map((m) => m.id), ['good:1b'], 'null, empty and blank entries are dropped');
  } finally { await o.close(); }
  const l = await stub({ 'GET /v1/models': { data: [null, {}, { id: '' }, { id: 'real' }] } });
  try {
    const r = await createLmStudioAdapter({ transport: harness(), baseUrl: l.base }).discover();
    assert.deepEqual(r.models.map((m) => m.id), ['real']);
  } finally { await l.close(); }
});

test('adapters: a model the daemon does not know is E_MODEL_MISMATCH, not an unhealthy daemon', async () => {
  const s = await stub({ 'POST /api/show': [404, { error: 'model not found' }] });
  try {
    const c = await createOllamaAdapter({ transport: harness(), baseUrl: s.base }).capabilities('missing');
    assert.equal(c.state, 'refused');
    assert.equal(c.code, 'E_MODEL_MISMATCH');
  } finally { await s.close(); }
});

test('adapters: an empty capability requirement fails closed instead of passing', async () => {
  const record = { streaming: { value: true, source: 'declared' } };
  assert.equal(requireCapabilities(record).code, 'E_CAPABILITY_REQUIRED', 'no list is not a pass');
  assert.equal(requireCapabilities(record, []).code, 'E_CAPABILITY_REQUIRED');
  assert.equal(requireCapabilities(record, ['streaming']).ok, true);
});

test('adapters: an adapter refuses construction without a transport, and its results are not contract results', async () => {
  assert.throws(() => createOllamaAdapter({ baseUrl: 'http://127.0.0.1:11434' }), /transport is required/);
  assert.throws(() => createLmStudioAdapter({}), /transport is required/);
  assert.throws(() => createOllamaAdapter({ transport: harness() }), /base URL is required/);
  const s = await stub({ 'GET /v1/models': { data: [] } });
  try {
    const r = await createOllamaAdapter({ transport: harness(), baseUrl: s.base }).health();
    assert.equal(r.ok, true);
    assert.equal('state' in r, false, 'an adapter success is not a served answer: only the gateway produces those');
    assert.equal(isResult(r), false);
  } finally { await s.close(); }
});

test('adapters: a 404 on discovery or health is a missing endpoint, not a missing model', async () => {
  const s = await stub({});
  try {
    for (const make of [createOllamaAdapter, createLmStudioAdapter]) {
      const d = await make({ transport: harness(), baseUrl: s.base }).discover();
      assert.equal(d.state, 'unavailable', `${make.name}: a daemon that does not serve discovery is unavailable`);
      assert.equal(d.code, 'E_HEALTH_FAILED');
      const h = await make({ transport: harness(), baseUrl: s.base }).health();
      assert.equal(h.state, 'unavailable', `${make.name}: a daemon that does not serve health is unavailable`);
      assert.equal(h.code, 'E_HEALTH_FAILED');
      const c = await make({ transport: harness(), baseUrl: s.base }).capabilities('missing');
      assert.equal(c.state, 'refused', `${make.name}: a per-model 404 still means the model is not installed`);
      assert.equal(c.code, 'E_MODEL_MISMATCH');
    }
  } finally { await s.close(); }
});

test('adapters: a capability check that passes carries no state of its own', () => {
  const pass = requireCapabilities({ streaming: { value: true, source: 'declared' } }, ['streaming']);
  assert.equal(pass.ok, true);
  assert.equal('state' in pass, false, 'a pass is not a served answer: only the gateway produces those');
  assert.equal(isResult(pass), false);
});

test('adapters: LM Studio reads a declared capability array in the vocabulary it speaks', async () => {
  const s = await stub({ 'GET /v1/models': { data: [
    { id: 'declares-stream', capabilities: ['completion', 'tools'] },
    { id: 'declares-tools-only', capabilities: ['tools'] },
  ] } });
  try {
    const a = createLmStudioAdapter({ transport: harness(), baseUrl: s.base });
    const yes = await a.capabilities('declares-stream');
    assert.equal(yes.capabilities.streaming.value, true);
    assert.equal(yes.capabilities.streaming.source, 'declared');
    assert.equal(yes.capabilities.tools.value, true);
    const no = await a.capabilities('declares-tools-only');
    assert.equal(no.capabilities.streaming.value, false, 'a declared absence is a declared false, never a guess');
    assert.equal(no.capabilities.streaming.source, 'declared');
    assert.equal(requireCapabilities(no.capabilities, ['streaming']).code, 'E_CAPABILITY_REQUIRED');
  } finally { await s.close(); }
});

test('adapters: a base URL with a trailing slash reaches the same path, not a doubled one', async () => {
  const s = await stub({ 'GET /api/tags': { models: [{ name: 'llama3:8b' }] } });
  try {
    const r = await createOllamaAdapter({ transport: harness(), baseUrl: `${s.base}/` }).discover();
    assert.equal(r.ok, true);
    assert.deepEqual(r.models.map((m) => m.id), ['llama3:8b']);
    assert.deepEqual(s.seen, ['GET /api/tags'], 'no //api/tags reached the daemon');
  } finally { await s.close(); }
});

test('adapters: a daemon that never answers is cancelled by the timeout, as E_CANCELLED', async () => {
  const srv = http.createServer(() => {});
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    const r = await createOllamaAdapter({ transport: harness(), baseUrl: base, timeoutMs: 80 }).discover();
    assert.equal(r.code, 'E_CANCELLED', 'the timeout path exists and reaches the transport');
    assert.equal(r.state, 'refused', 'N4: the adapter cannot tell its own timeout from a caller abort; slice 5 owns the copy');
  } finally {
    srv.closeAllConnections();
    await new Promise((r) => srv.close(r));
  }
});

test('adapters: a daemon that answers without a model list is unavailable, not an empty library', async () => {
  const o = await stub({ 'GET /api/tags': {} });
  const l = await stub({ 'GET /v1/models': { object: 'list' } });
  try {
    const ro = await createOllamaAdapter({ transport: harness(), baseUrl: o.base }).discover();
    assert.equal(ro.state, 'unavailable');
    assert.equal(ro.code, 'E_HEALTH_FAILED');
    assert.match(ro.reason, /without a model list/);
    const rl = await createLmStudioAdapter({ transport: harness(), baseUrl: l.base }).discover();
    assert.equal(rl.state, 'unavailable');
    assert.equal(rl.code, 'E_HEALTH_FAILED');
  } finally { await o.close(); await l.close(); }
});
