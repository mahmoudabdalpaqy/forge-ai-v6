// P7 slice 9c: the fallback-on corpus driven through the page port end to end, with the REAL model package as the bundle and
// an injected fetch - no network, no key beyond a test string, no provider. The local daemon is unreachable, the online
// answer comes from the fake fetch, and the port is asserted on what the page would see: the result, the event, the badge,
// the notice and the session counter.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createGateway } from '../../packages/model/gateway.js';
import { createBrowserTransport } from '../../packages/model/transport.js';
import { createFallback, readMode } from '../../packages/model/fallback.js';
import { createOnlineTransport } from '../../packages/model/online-transport.js';
import { createGeminiAdapter } from '../../packages/model/online-adapters.js';
import { buildFallbackNotice, badgeLabel } from '../../packages/model/notice.js';

const ROOT = path.resolve(import.meta.dirname, '../..');
const KEY = 'test-key-for-the-port-corpus';

const realBundle = {
  createGateway, createBrowserTransport, readMode, createFallback, createOnlineTransport, createGeminiAdapter,
  buildFallbackNotice, badgeLabel,
};

/** A fetch that refuses loopback and answers the provider host as a stub would. Nothing leaves the process. */
function fakeFetch(seen) {
  return async (url) => {
    seen.push(String(url));
    if (String(url).includes('127.0.0.1') || String(url).includes('localhost')) throw new TypeError('fetch failed');
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        candidates: [{ content: { parts: [{ text: 'answered by the stub' }] } }],
        modelVersion: 'gemini-2.0-flash',
        usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 4 },
      }),
    };
  };
}

function loadPort(values, fetchImpl) {
  const events = [];
  const Forge = { events: { emit: (name, payload) => events.push({ name, payload }) } };
  const sandbox = {
    Forge,
    ForgeV6Model: realBundle,
    localStorage: { getItem: (k) => (k in values ? values[k] : null), setItem: () => {}, removeItem: () => {} },
    fetch: fetchImpl,
    console,
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'core/forge-model-port.js'), 'utf8'), sandbox);
  return { Forge, events };
}

test('port corpus: fallback-online answers from the online side when local is unreachable, and the page hears why', async () => {
  const seen = [];
  const { Forge, events } = loadPort(
    { 'forge.model.enforce': 'on', 'forge.model.mode': 'fallback-online', 'forge.model.onlineKey': KEY },
    fakeFetch(seen),
  );
  const r = await Forge.modelInvoke({ intent: 'do the thing', role: 'coder' });
  assert.equal(r.state, 'served');
  assert.equal(r.content, 'answered by the stub');
  assert.equal(r.via.where, 'online');
  assert.equal(r.via.provider, 'gemini');
  assert.equal(r.via.model, 'gemini-2.0-flash', 'the served model, named by the provider');
  assert.equal(r.attempts[0].kind, 'ollama', 'the local attempt is on the record');
  assert.equal(seen.some((u) => u.startsWith('https://generativelanguage.googleapis.com/')), true, 'the online call went to the provider host');

  const fallback = events.find((e) => e.name === 'model:fallback');
  assert.ok(fallback, 'the page is told the reply came from online');
  assert.match(fallback.payload.notice.title, /The local model could not be used/);
  assert.match(fallback.payload.notice.text, /free tier/);
  assert.equal(fallback.payload.badge, 'answered online - gemini/gemini-2.0-flash');
  assert.equal(events.filter((e) => e.name === 'model:served-online').length, 1, 'the badge event goes with the answer');
  assert.equal(Forge.modelPort.status().onlineCount, 1, 'the session counter counts answers, once');

  // A second online answer: the badge again, the notice not again (it is first-per-session).
  await Forge.modelInvoke({ intent: 'and again' });
  assert.equal(events.filter((e) => e.name === 'model:fallback').length, 1, 'the notice is not repeated');
  assert.equal(events.filter((e) => e.name === 'model:served-online').length, 2);
  assert.equal(Forge.modelPort.status().onlineCount, 2);
  assert.equal(JSON.stringify(events).includes(KEY), false, 'the key is not in any event');
});

test('port corpus: local-only never reaches the provider, even when the local daemon is down', async () => {
  const seen = [];
  const { Forge, events } = loadPort(
    { 'forge.model.enforce': 'on', 'forge.model.onlineKey': KEY },
    fakeFetch(seen),
  );
  const r = await Forge.modelInvoke({ intent: 'do the thing' });
  assert.equal(r.state, 'refused');
  assert.equal(r.code, 'E_NO_LOCAL_MODEL');
  assert.equal(seen.every((u) => u.includes('127.0.0.1') || u.includes('localhost')), true, 'every attempt stayed on loopback');
  assert.equal(events.some((e) => e.name === 'model:fallback'), false, 'no fallback event in local-only');
  assert.equal(Forge.modelPort.status().onlineCount, 0);
});

test('port corpus: online-only with no key refuses and names the missing provider, without touching the provider', async () => {
  const seen = [];
  const { Forge, events } = loadPort({ 'forge.model.enforce': 'on', 'forge.model.mode': 'online-only' }, fakeFetch(seen));
  const r = await Forge.modelInvoke({ intent: 'do the thing' });
  assert.equal(r.state, 'refused');
  assert.equal(r.code, 'E_CLOUD_DISABLED');
  assert.match(r.reason, /no online provider is configured/);
  assert.equal(seen.length, 0, 'nothing was fetched at all');
  assert.equal(events.some((e) => e.name === 'model:fallback'), false);
});

test('port corpus: a provider failure and an over-budget refusal never claim the reply came from online', async () => {
  const failing = (status) => async (url) => {
    if (String(url).includes('127.0.0.1')) throw new TypeError('fetch failed');
    return { ok: false, status, text: async () => '{"error":"boom"}' };
  };
  const fail500 = loadPort({ 'forge.model.enforce': 'on', 'forge.model.mode': 'fallback-online', 'forge.model.onlineKey': KEY }, failing(500));
  const r = await fail500.Forge.modelInvoke({ intent: 'do the thing' });
  assert.equal(r.state, 'unavailable');
  assert.equal(r.code, 'E_ONLINE_UNAVAILABLE');
  assert.equal(fail500.events.some((e) => e.name === 'model:fallback'), false, 'no notice for an online attempt that did not answer');
  assert.equal(fail500.events.some((e) => e.name === 'model:served-online'), false, 'and no badge');
  const failed = fail500.events.find((e) => e.name === 'model:online-failed');
  assert.ok(failed, 'the page is told the online attempt failed');
  assert.equal(failed.payload.code, 'E_ONLINE_UNAVAILABLE');
  assert.equal(fail500.Forge.modelPort.status().onlineCount, 0, 'a failure is not an answer');
  assert.equal(fail500.Forge.modelPort.status().onlineFailures, 1);

  // Over budget: the adapter refuses before sending, so nothing served and nothing claimed.
  const seen = [];
  const over = loadPort({ 'forge.model.enforce': 'on', 'forge.model.mode': 'fallback-online', 'forge.model.onlineKey': KEY }, fakeFetch(seen));
  const big = await over.Forge.modelInvoke({ intent: 'x'.repeat(200000) });
  assert.equal(big.state, 'refused');
  assert.equal(big.code, 'E_CONTEXT_BUDGET');
  assert.equal(over.events.some((e) => e.name === 'model:fallback'), false);
  assert.equal(over.events.some((e) => e.name === 'model:served-online'), false);
  assert.equal(over.Forge.modelPort.status().onlineCount, 0);
  assert.equal(seen.filter((u) => u.startsWith('https://generativelanguage')).length, 0, 'nothing was sent');
  assert.equal(JSON.stringify(over.events).includes(KEY), false, 'the key is not in the payload');
});

test('port corpus: local-only reads no key at all, and an unknown mode is local-only through the real readMode', async () => {
  const reads = [];
  const seen = [];
  const map = { 'forge.model.enforce': 'on', 'forge.model.onlineKey': KEY, 'forge.model.mode': 'cloud-magic' };
  const Forge = { events: { emit: () => {} } };
  const sandbox = {
    Forge,
    ForgeV6Model: realBundle,
    localStorage: { getItem: (k) => { reads.push(k); return k in map ? map[k] : null; }, setItem: () => {}, removeItem: () => {} },
    fetch: fakeFetch(seen),
    console,
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'core/forge-model-port.js'), 'utf8'), sandbox);
  assert.equal(Forge.modelPort.status().mode, 'local-only', 'the real readMode rejects an unknown mode');
  await Forge.modelInvoke({ intent: 'do the thing' });
  assert.equal(reads.includes('forge.model.onlineKey'), false, 'local-only never reads the key');
  assert.equal(seen.every((u) => u.includes('127.0.0.1') || u.includes('localhost')), true, 'and never leaves loopback');
});
