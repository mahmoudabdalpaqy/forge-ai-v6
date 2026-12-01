// P7 slice 5: the page-side wiring - forge.model.enforce off means nothing changes, on means the brain port is answered
// by the V6 gateway, and the V5 refusal message survives untouched when no hook is installed.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const ROOT = path.resolve(import.meta.dirname, '../..');
const V5_MESSAGE = 'brains port invoke is not wired to a model gateway yet (P4 slice 7 wires identity, checksums and the registry; model runs come with the measurement harness)';

function storage(flagOn) {
  const map = flagOn ? { 'forge.model.enforce': 'on' } : {};
  return { getItem: (k) => (k in map ? map[k] : null), setItem: (k, v) => { map[k] = String(v); }, removeItem: (k) => { delete map[k]; } };
}

function loadPort({ flagOn, bundle = null, fetchImpl = async () => ({}) }) {
  const Forge = { events: { emit() {} } };
  const sandbox = { Forge, ForgeV6Model: bundle, localStorage: storage(flagOn), fetch: fetchImpl, console };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'core/forge-model-port.js'), 'utf8'), sandbox);
  return { Forge, sandbox };
}

test('model port: with forge.model.enforce off, nothing is installed and V5 behaviour is untouched', () => {
  const { Forge } = loadPort({ flagOn: false });
  assert.equal(Forge.modelInvoke, undefined, 'no hook: the brain port keeps throwing what it threw before');
  assert.equal(Forge.modelPort.status().installed, false);
  assert.match(Forge.modelPort.status().reason, /flag is off/);
  assert.equal(Forge.modelPort.flag, 'forge.model.enforce');
});

test('model port: with the flag on but no bundle, it says which file is missing instead of pretending', () => {
  const { Forge } = loadPort({ flagOn: true, bundle: null });
  assert.equal(Forge.modelInvoke, undefined);
  assert.equal(Forge.modelPort.status().installed, false);
  assert.match(Forge.modelPort.status().reason, /forge-v6-model\.bundle\.js is not loaded/);
});

test('model port: with the flag on, a port invoke is answered by the gateway and the intent is the prompt', async () => {
  const calls = [];
  const bundle = {
    createBrowserTransport: (deps) => ({ profile: 'browser', deps }),
    createGateway: (deps) => ({
      endpoints: [{ kind: 'ollama' }, { kind: 'lmstudio' }],
      timeoutMs: 1,
      invoke: async (call) => { calls.push(call); return { state: 'refused', code: 'E_NO_LOCAL_MODEL', reason: 'no local model answered', attempts: [] }; },
    }),
  };
  const { Forge } = loadPort({ flagOn: true, bundle });
  assert.equal(Forge.modelPort.status().installed, true);
  const result = await Forge.modelInvoke({ intent: 'summarise this', runId: 'r1', taskId: 't1' });
  assert.equal(result.code, 'E_NO_LOCAL_MODEL');
  assert.equal(calls[0].messages.length, 1);
  assert.equal(calls[0].messages[0].role, 'user');
  assert.equal(calls[0].messages[0].content, 'summarise this');
  assert.equal(typeof Forge.modelPort.status().endpoints, 'number');
  assert.throws(() => Forge.modelInvoke({}), /an intent is required/, 'an empty prompt is a caller error');
  const withRole = await Forge.modelInvoke({ intent: 'build the page', role: 'engineering' });
  assert.equal(withRole.code, 'E_NO_LOCAL_MODEL');
  assert.equal(calls[1].messages.length, 2, 'role plus intent');
  assert.equal(calls[1].messages[0].role, 'system');
  assert.match(calls[1].messages[0].content, /engineering brain/);
  assert.equal(calls[1].messages[1].content, 'build the page');
  await Forge.modelInvoke({ intent: 'no role here' });
  assert.equal(calls[2].messages.length, 1, 'without a role the prompt is the intent alone');
  assert.throws(() => Forge.modelInvoke({ intent: '   ' }), /an intent is required/);
});

test('model port: the bundle the page loads exports the gateway and the browser transport', async () => {
  const sandbox = { console, AbortController, setTimeout, clearTimeout };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'core/forge-v6-model.bundle.js'), 'utf8'), sandbox);
  const bundle = sandbox.ForgeV6Model;
  assert.equal(typeof bundle.createGateway, 'function');
  assert.equal(typeof bundle.createBrowserTransport, 'function');
  assert.equal(typeof bundle.isResult, 'function');
  assert.deepEqual([...bundle.LOCAL_KINDS], ['ollama', 'lmstudio']);
  const gateway = bundle.createGateway({ transport: bundle.createBrowserTransport({ fetchImpl: async () => ({}) }) });
  const r = await gateway.invoke({ messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(r.code, 'E_NO_LOCAL_MODEL', 'nothing is listening on the default endpoints in this test');
});

test('model port: the brain port keeps the exact V5 refusal when no hook is installed, and uses it when one is', () => {
  const port = (hook) => {
    const Forge = { brain: { registry: { list: () => [{}] } } };
    const sandbox = {
      Forge,
      ForgeV6Brains: {
        sha256: () => 'hash',
        adaptRegistry: (entries, opts) => ({ ports: [{ entry: {}, port: { id: 'b1', version: '1', checksum: 'c1', invoke: opts.deps.invoke } }], refused: [] }),
      },
      localStorage: storage(false),
      console,
    };
    sandbox.window = sandbox;
    if (hook) Forge.modelInvoke = hook;
    vm.createContext(sandbox);
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'core/forge-brains.js'), 'utf8'), sandbox);
    return Forge.brainsPorts.list()[0];
  };
  assert.throws(() => port(null).invoke({ intent: 'x' }), (err) => err.message === V5_MESSAGE);
  const answered = port((call) => ({ state: 'served', echoed: call.intent })).invoke({ intent: 'hello' });
  assert.equal(answered.state, 'served');
  assert.equal(answered.echoed, 'hello');
});
