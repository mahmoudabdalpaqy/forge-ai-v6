// P7 slice 2 (ADR-P7-02): one transport, two profiles, proven against a real loopback stub server.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {
  classifyBaseUrl, isLoopbackHost, createBrowserTransport, createNodeHarnessTransport,
  createCaptureTransport, createDenyAllTransport,
} from '../../packages/model/transport.js';

/** A real server on 127.0.0.1. Routes: /v1/models, /redirect, anything else 404. */
async function stub() {
  const seen = [];
  const srv = http.createServer((req, res) => {
    seen.push(req.url);
    if (req.url === '/redirect') { res.writeHead(302, { location: 'https://generativelanguage.googleapis.com/v1beta' }); res.end(); return; }
    if (req.url === '/v1/models') { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"data":[{"id":"llama3"}]}'); return; }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  return { base, seen, close: () => new Promise((r) => srv.close(r)) };
}

test('transport: classifyBaseUrl accepts only literal loopback addresses with an explicit port', () => {
  assert.equal(classifyBaseUrl('http://127.0.0.1:11434/v1').ok, true);
  assert.equal(classifyBaseUrl('http://[::1]:11434/v1').ok, true);
  const refused = {
    'http://localhost:11434/v1': 'E_NON_LOOPBACK',
    'http://0.0.0.0:11434/v1': 'E_NON_LOOPBACK',
    'http://169.254.169.254:80/v1': 'E_NON_LOOPBACK',
    'http://[::ffff:127.0.0.1]:11434/v1': 'E_NON_LOOPBACK',
    'https://box.tail1234.ts.net:443/v1': 'E_NON_LOOPBACK',
    'http://127.0.0.1.evil.example:11434/v1': 'E_NON_LOOPBACK',
    'http://user:pw@127.0.0.1:11434/v1': 'E_BAD_URL',
    'file:///v1/models': 'E_BAD_URL',
    'ws://127.0.0.1:11434/v1': 'E_BAD_URL',
    'http://127.0.0.1/v1': 'E_BAD_URL',
    'https://127.0.0.1:11434/v1': 'E_BAD_URL',
    'not a url': 'E_BAD_URL',
  };
  for (const [url, code] of Object.entries(refused)) {
    const r = classifyBaseUrl(url);
    assert.equal(r.ok, false, url);
    assert.equal(r.code, code, `${url} -> ${r.code}`);
  }
  assert.equal(classifyBaseUrl('https://127.0.0.1:11434/v1', { tls: true }).ok, true, 'https only when the endpoint is declared TLS');
  assert.equal(isLoopbackHost('127.0.0.1'), true);
  assert.equal(isLoopbackHost('127.255.255.255'), true);
  assert.equal(isLoopbackHost('127.0.0.256'), false);
  assert.equal(isLoopbackHost('128.0.0.1'), false);
});

test('transport: a public host is refused as E_NON_LOOPBACK before any socket is opened', async () => {
  let called = 0;
  const t = createBrowserTransport({ fetchImpl: async () => { called++; throw new Error('must not be called'); } });
  const r = await t.request({ url: 'https://generativelanguage.googleapis.com/v1beta/models?key=leak' });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'E_NON_LOOPBACK');
  assert.equal(called, 0, 'the fetch implementation is never reached, so no socket is opened');
});

test('transport: a 302 to a public URL is refused as E_REDIRECT and never followed', async () => {
  const s = await stub();
  try {
    const options = [];
    const t = createBrowserTransport({ fetchImpl: async (url, opts) => { options.push(opts); return fetch(url, opts); } });
    const r = await t.request({ url: `${s.base}/redirect` });
    assert.equal(r.ok, false);
    assert.equal(r.code, 'E_REDIRECT');
    assert.deepEqual(s.seen, ['/redirect'], 'the stub saw one request: nothing was followed');
    assert.equal(options[0].redirect, 'manual', 'the runtime inspects the 3xx itself rather than trusting a fetch error message');
    assert.equal(options[0].credentials, 'omit');
  } finally { await s.close(); }
});

test('transport: a 3xx returned by the fetch implementation is refused as E_REDIRECT even when the option is ignored', async () => {
  const t = createBrowserTransport({ fetchImpl: async () => ({ status: 302, headers: { get: () => 'https://public.example/v1' }, text: async () => '' }) });
  const r = await t.request({ url: 'http://127.0.0.1:11434/v1/models' });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'E_REDIRECT', 'defence in depth: the status is checked, not only the fetch option');
});

test('transport: a transport refuses construction without a fetch implementation', () => {
  assert.throws(() => createBrowserTransport({}), /fetch implementation is required/, 'the runtime never falls back to global fetch');
  assert.throws(() => createNodeHarnessTransport({ env: {} }), /fetch implementation is required/);
});

test('transport: an opaque redirect from a page fetch is E_REDIRECT, and an abort is E_CANCELLED', async () => {
  const opaque = createBrowserTransport({ fetchImpl: async () => ({ type: 'opaqueredirect', status: 0, text: async () => '' }) });
  const r = await opaque.request({ url: 'http://127.0.0.1:11434/v1/models' });
  assert.equal(r.code, 'E_REDIRECT', 'a page sees an opaque redirect and the runtime still refuses it');
  const aborted = createBrowserTransport({ fetchImpl: async () => { const e = new Error('aborted'); e.name = 'AbortError'; throw e; } });
  const a = await aborted.request({ url: 'http://127.0.0.1:11434/v1/models' });
  assert.equal(a.code, 'E_CANCELLED', 'a cancellation is its own code, not an unreachable daemon');
});

test('transport: the node-harness profile refuses a proxy environment variable as E_PROXY', async () => {
  let called = 0;
  const t = createNodeHarnessTransport({ fetchImpl: async () => { called++; throw new Error('must not be called'); }, env: { HTTPS_PROXY: 'http://proxy.example:8080' } });
  const r = await t.request({ url: 'http://127.0.0.1:11434/v1/models' });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'E_PROXY');
  assert.match(r.reason, /HTTPS_PROXY/);
  assert.equal(called, 0, 'a proxy is refused before any request');
  assert.throws(() => createNodeHarnessTransport({ fetchImpl: async () => {} }), /needs an env object/, 'it refuses to construct blind');
  const clean = createNodeHarnessTransport({ fetchImpl: async () => ({ status: 200, text: async () => '{}' }), env: {} });
  assert.equal((await clean.request({ url: 'http://127.0.0.1:11434/v1/models' })).ok, true);
});

test('transport: the browser profile ignores a proxy it cannot see, which is why proxy refusal is a harness fact', async () => {
  const s = await stub();
  try {
    const browser = createBrowserTransport({ fetchImpl: fetch });
    const r = await browser.request({ url: `${s.base}/v1/models` });
    assert.equal(r.ok, true, 'the page transport has no env to check and does not pretend otherwise');
    assert.equal(r.status, 200);
    assert.match(r.text, /llama3/);
    assert.equal(browser.profile, 'browser');
  } finally { await s.close(); }
});

test('transport: the capture transport records every attempt and no non-loopback attempt is made', async () => {
  const s = await stub();
  try {
    const cap = createCaptureTransport(createBrowserTransport({ fetchImpl: fetch }));
    assert.equal((await cap.request({ url: `${s.base}/v1/models` })).ok, true);
    const refused = await cap.request({ url: 'https://generativelanguage.googleapis.com/v1beta/models' });
    assert.equal(refused.code, 'E_NON_LOOPBACK');
    assert.equal(cap.attempts.length, 2);
    assert.deepEqual(cap.attempts.map((a) => a.decision), ['allowed', 'refused']);
    assert.equal(cap.attempts[1].host, 'generativelanguage.googleapis.com');
    assert.equal(cap.nonLoopback().length, 1, 'the capture log is what the harness asserts against');
    assert.match(cap.profile, /^capture:/);
  } finally { await s.close(); }
});

test('transport: the deny-all transport refuses everything as E_EGRESS_DENIED and opens no socket', async () => {
  const s = await stub();
  try {
    const deny = createDenyAllTransport();
    const r = await deny.request({ url: `${s.base}/v1/models` });
    assert.equal(r.ok, false);
    assert.equal(r.code, 'E_EGRESS_DENIED');
    assert.equal(deny.attempts.length, 1);
    assert.deepEqual(s.seen, [], 'the server received nothing');
  } finally { await s.close(); }
});
