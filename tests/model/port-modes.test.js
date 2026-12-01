// P7 slice 9c: the page-side port chooses the model mode. local-only builds nothing online (no factory, no key read);
// fallback-online and online-only wrap the gateway in the fallback, whose online side exists only when a key is set. The
// key never appears in status, events, or anything the port hands back.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const ROOT = path.resolve(import.meta.dirname, '../..');

function storage(values) {
  const map = { 'forge.model.enforce': 'on', ...values };
  return { getItem: (k) => (k in map ? map[k] : null), setItem: (k, v) => { map[k] = String(v); }, removeItem: (k) => { delete map[k]; } };
}

function makeBundle(record) {
  return {
    // The bundle's own readMode validates against the three modes and returns local-only for anything else; the stub keeps
    // that behaviour so the port is tested against the contract it actually depends on.
    readMode: (store) => {
      const v = store && store.getItem('forge.model.mode');
      return ['local-only', 'fallback-online', 'online-only'].includes(v) ? v : 'local-only';
    },
    createGateway: () => ({ endpoints: ['http://127.0.0.1:11434'], invoke: async () => { record.gatewayCalls += 1; return { state: 'served', content: 'local' }; } }),
    createBrowserTransport: () => ({ request: async () => ({ ok: false }) }),
    createFallback: (input) => {
      record.fallbackBuilt += 1;
      record.factory = input.onlineFactory;
      return { invoke: async (call) => input.gateway.invoke(call) };
    },
    createOnlineTransport: (deps) => { record.transportDeps = deps; return { request: async () => ({ ok: false }) }; },
    createGeminiAdapter: (deps) => { record.adapterDeps = deps; return { provider: 'gemini', model: deps.model, invoke: async () => ({ state: 'served' }) }; },
    buildFallbackNotice: (i) => ({ title: `notice ${i.cause}` }),
    badgeLabel: (i) => `answered online - ${i.provider}/${i.model}`,
  };
}

function loadPort(values, record) {
  const events = [];
  const Forge = { events: { emit: (name, payload) => events.push({ name, payload }) } };
  const bundle = makeBundle(record);
  const sandbox = { Forge, ForgeV6Model: bundle, localStorage: storage(values), fetch: async () => ({}), console };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'core/forge-model-port.js'), 'utf8'), sandbox);
  return { Forge, events };
}

test('port modes: local-only builds nothing online and answers from the gateway', async () => {
  const record = { gatewayCalls: 0, fallbackBuilt: 0 };
  const { Forge } = loadPort({}, record);
  assert.equal(Forge.modelPort.status().mode, 'local-only');
  const r = await Forge.modelInvoke({ intent: 'do the thing' });
  assert.equal(r.content, 'local');
  assert.equal(record.fallbackBuilt, 0, 'local-only never constructs the fallback');
  assert.equal(record.adapterDeps, undefined, 'and never builds the online adapter');
});

test('port modes: fallback-online wraps the gateway, and with no key the online side is not built', async () => {
  const record = { gatewayCalls: 0, fallbackBuilt: 0 };
  const { Forge } = loadPort({ 'forge.model.mode': 'fallback-online' }, record);
  assert.equal(Forge.modelPort.status().mode, 'fallback-online');
  assert.equal(record.fallbackBuilt, 1, 'the fallback is what answers in this mode');
  assert.equal(record.factory(), null, 'no key means no online side, so the wrapper reports the local result');
  assert.equal(record.adapterDeps, undefined);
});

test('port modes: a key builds the adapter on the fixed host set, and the key stays out of status and events', async () => {
  const record = { gatewayCalls: 0, fallbackBuilt: 0 };
  const key = 'test-key-never-logged';
  const { Forge, events } = loadPort({ 'forge.model.mode': 'fallback-online', 'forge.model.onlineKey': key, 'forge.model.onlineModel': 'gemini-2.0-flash' }, record);
  const online = record.factory();
  assert.ok(online, 'a key builds the online side');
  assert.equal(record.adapterDeps.apiKey, key, 'the adapter gets the key');
  assert.equal(record.adapterDeps.model, 'gemini-2.0-flash', 'and the configured model');
  assert.equal(typeof record.transportDeps.fetchImpl, 'function', 'the transport is given the page fetch');
  const serialized = JSON.stringify({ status: Forge.modelPort.status(), events });
  assert.equal(serialized.includes(key), false, 'the key is not in the status or in any event');
});

test('port modes: online-only is reported as such and still wraps the gateway', async () => {
  const record = { gatewayCalls: 0, fallbackBuilt: 0 };
  const { Forge } = loadPort({ 'forge.model.mode': 'online-only' }, record);
  assert.equal(Forge.modelPort.status().mode, 'online-only');
  assert.equal(record.fallbackBuilt, 1);
  await Forge.modelInvoke({ intent: 'x' });
  assert.equal(record.gatewayCalls, 1, 'the stub fallback delegates; the mode is what the wrapper reads');
});

test('port modes: an unknown mode falls back to local-only rather than guessing', () => {
  const record = { gatewayCalls: 0, fallbackBuilt: 0 };
  const { Forge } = loadPort({ 'forge.model.mode': 'cloud-magic' }, record);
  assert.equal(Forge.modelPort.status().mode, 'local-only');
  assert.equal(record.fallbackBuilt, 0);
});

test('port modes: the mode alone turns nothing on - with the enforce flag off the P4 refusal stays byte-identical', async () => {
  const V5_MESSAGE = 'brains port invoke is not wired to a model gateway yet (P4 slice 7 wires identity, checksums and the registry; model runs come with the measurement harness)';
  const record = { gatewayCalls: 0, fallbackBuilt: 0 };
  const events = [];
  const Forge = { events: { emit: (name, payload) => events.push({ name, payload }) }, brainsPorts: { invoke: async () => { throw new Error(V5_MESSAGE); } } };
  const map = { 'forge.model.mode': 'fallback-online', 'forge.model.onlineKey': 'k' };
  const sandbox = {
    Forge,
    ForgeV6Model: makeBundle(record),
    localStorage: { getItem: (k) => (k in map ? map[k] : null), setItem: () => {}, removeItem: () => {} },
    fetch: async () => ({}),
    console,
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'core/forge-model-port.js'), 'utf8'), sandbox);
  assert.equal(Forge.modelInvoke, undefined, 'no hook: the mode cannot install anything on its own');
  assert.equal(Forge.modelPort.status().installed, false);
  assert.match(Forge.modelPort.status().reason, /flag is off/);
  await assert.rejects(() => Forge.brainsPorts.invoke({ intent: 'x' }), (err) => err.message === V5_MESSAGE, 'the P4 refusal is unchanged, character for character');
  assert.equal(record.fallbackBuilt, 0);
  assert.equal(record.adapterDeps, undefined);
});

test('port modes: a configured online window reaches the adapter as a measured value, and no value keeps the conservative profile', () => {
  const record = { gatewayCalls: 0, fallbackBuilt: 0 };
  const wide = loadPort({ 'forge.model.mode': 'fallback-online', 'forge.model.onlineKey': 'k', 'forge.model.onlineWindow': '1048576', 'forge.model.onlineMaxOutput': '8192' }, record);
  wide.Forge.modelPort.install();
  record.factory();
  // The object was built inside the vm realm, so compare fields rather than prototypes.
  assert.equal(record.adapterDeps.measured.contextWindow, 1048576, 'the declared window is what the plan uses');
  assert.equal(record.adapterDeps.measured.maxOutput, 8192);

  const record2 = { gatewayCalls: 0, fallbackBuilt: 0 };
  const narrow = loadPort({ 'forge.model.mode': 'fallback-online', 'forge.model.onlineKey': 'k' }, record2);
  narrow.Forge.modelPort.install();
  record2.factory();
  assert.equal(record2.adapterDeps.measured, undefined, 'no value means the conservative profile, never a guess');
});
