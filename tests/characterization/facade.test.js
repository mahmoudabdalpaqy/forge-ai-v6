// P1-C: compatibility facade against the REAL V5 runtime.
// The fixture loads all 48 V5 classic scripts in a VM context; these tests
// install the facade on that live namespace and check that it delegates without
// changing V5 behavior, and that its added guarantees (error shape, correlation,
// cancellation, redefinition audit) actually hold.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createForgeRuntime } from '../helpers/fixtures.js';
import { installCompatibilityFacade, createCompatibilityFacade, FACADE_CONTRACT } from '../../packages/core/index.js';
import { ERROR_CODES, ForgeError } from '../../packages/contracts/index.js';

const json = (v) => JSON.parse(JSON.stringify(v));

function fakeForge() {
  const forge = {};
  for (const [ns, methods] of Object.entries(FACADE_CONTRACT)) {
    forge[ns] = {};
    for (const m of methods) forge[ns][m] = () => undefined;
  }
  return forge;
}

test('facade installs on the live V5 namespace and satisfies the whole contract', () => {
  const rt = createForgeRuntime();
  try {
    const forge = rt.ctx.Forge;
    const before = Object.keys(forge).sort();
    const facade = installCompatibilityFacade(forge);
    const after = Object.keys(forge).sort();
    assert.deepEqual(after.filter((k) => k !== 'v6'), before, 'V5 namespaces are untouched; only v6 is added');
    assert.equal(forge.v6, facade);
    assert.equal(Object.isFrozen(facade), true);
    assert.equal(facade.audit().ok, true);
    assert.equal(facade.audit().checked, Object.values(FACADE_CONTRACT).reduce((n, m) => n + m.length, 0));
  } finally { rt.destroy(); }
});

test('facade delegates: events, modules, state and security match V5 directly', () => {
  const rt = createForgeRuntime();
  try {
    const forge = rt.ctx.Forge;
    const facade = installCompatibilityFacade(forge);
    const seen = [];
    const off = facade.events.on('facade:test', (p) => seen.push(p));
    facade.events.emit('facade:test', { a: 1 });
    off();
    facade.events.emit('facade:test', { a: 2 });
    assert.deepEqual(json(seen), [{ a: 1 }]);
    assert.equal(facade.events.listenerCount('facade:test'), forge.events.listenerCount('facade:test'));
    assert.equal(json(facade.modules.list()).length, json(forge.modules.list()).length);
    assert.equal(facade.modules.get('core/forge-bus').name, forge.modules.get('core/forge-bus').name);
    assert.deepEqual(json(facade.state.getSummary()), json(forge.state.getSummary()));
    const sample = 'key sk-abcdef1234567890 and token ghp_abcdefghijklmnopqrst';
    assert.equal(facade.security.redactSecrets(sample), forge.security.redactSecrets(sample));
    assert.equal(facade.tools.count(), forge.tools.count());
  } finally { rt.destroy(); }
});

test('facade normalizes a real V5 sync failure into ForgeError, message and cause kept', () => {
  const rt = createForgeRuntime();
  try {
    const facade = installCompatibilityFacade(rt.ctx.Forge, { correlationId: 'corr-sync-1' });
    let err;
    try { facade.tools.describe('not-a-tool-list'); } catch (e) { err = e; }
    assert.ok(err instanceof ForgeError);
    assert.equal(err.code, ERROR_CODES.TOOL_FAILED);
    assert.match(err.message, /ts\.map/);
    assert.equal(err.correlationId, 'corr-sync-1');
    assert.ok(err.cause, 'original error preserved as cause');
  } finally { rt.destroy(); }
});

test('facade normalizes a real V5 async rejection into ForgeError', async () => {
  const rt = createForgeRuntime();
  try {
    const facade = installCompatibilityFacade(rt.ctx.Forge, { correlationId: 'corr-async-1' });
    await assert.rejects(() => facade.helper.call('noop', {}), (e) => {
      assert.ok(e instanceof ForgeError);
      assert.equal(e.code, ERROR_CODES.TOOL_FAILED);
      assert.equal(e.correlationId, 'corr-async-1');
      assert.match(e.message, /helper error 500/);
      return true;
    });
  } finally { rt.destroy(); }
});

test('facade namespace fallback codes: ai -> MODEL_FAILED, storage -> STORAGE_FAILED', () => {
  const forge = fakeForge();
  forge.ai.ask = () => { throw new Error('model exploded'); };
  forge.storage.writeJson = () => { throw new Error('disk on fire'); };
  const facade = createCompatibilityFacade(forge);
  assert.throws(() => facade.ai.ask('x'), (e) => e.code === ERROR_CODES.MODEL_FAILED);
  assert.throws(() => facade.storage.writeJson('k', {}), (e) => e.code === ERROR_CODES.STORAGE_FAILED);
});

test('facade keeps a V6 code thrown by V5 code instead of the namespace fallback', () => {
  const forge = fakeForge();
  forge.tools.run = () => { throw new ForgeError(ERROR_CODES.POLICY_DENIED, 'blocked by policy'); };
  const facade = createCompatibilityFacade(forge);
  assert.throws(() => facade.tools.run('x'), (e) => e.code === ERROR_CODES.POLICY_DENIED && e.message === 'blocked by policy');
});

test('facade preserves `this` binding of the V5 namespace object', () => {
  const forge = fakeForge();
  forge.events._n = 7;
  forge.events.listenerCount = function () { return this._n; };
  const facade = createCompatibilityFacade(forge);
  assert.equal(facade.events.listenerCount('x'), 7);
});

test('facade cancellation is boundary-only: an aborted scope never calls V5', () => {
  const forge = fakeForge();
  let calls = 0;
  forge.tools.run = () => { calls += 1; return 'ran'; };
  const facade = createCompatibilityFacade(forge);
  const scope = facade.createCancellationScope();
  assert.equal(facade.withSignal(scope.signal, () => facade.tools.run('x')), 'ran');
  scope.cancel('user stopped');
  let err;
  try { facade.withSignal(scope.signal, () => facade.tools.run('x')); } catch (e) { err = e; }
  assert.equal(err.code, ERROR_CODES.CANCELLED);
  assert.match(err.message, /user stopped/);
  assert.equal(calls, 1, 'the cancelled call never reached V5');
});

test('facade correlation scope applies to nested calls and pops afterwards', () => {
  const forge = fakeForge();
  forge.tools.run = () => 'ok';
  const facade = createCompatibilityFacade(forge, { correlationId: 'outer' });
  facade.withCorrelation('inner', () => { facade.tools.run('x'); });
  facade.tools.run('x');
  const log = facade.getCallLog();
  assert.equal(log[0].correlationId, 'inner');
  assert.equal(log[1].correlationId, 'outer');
  assert.equal(facade.currentCorrelationId(), 'outer');
});

test('facade redefinition guard: a replaced V5 function is reported and blocks assertIntact', () => {
  const rt = createForgeRuntime();
  try {
    const forge = rt.ctx.Forge;
    const facade = installCompatibilityFacade(forge);
    const original = forge.tools.list;
    forge.tools.list = () => [];
    const audit = facade.audit();
    assert.equal(audit.ok, false);
    assert.deepEqual(json(audit.changed), ['tools.list']);
    assert.throws(() => facade.assertIntact(), (e) => e.code === ERROR_CODES.CONFLICT);
    forge.tools.list = original;
    assert.equal(facade.audit().ok, true);
  } finally { rt.destroy(); }
});

test('facade install fails closed on a missing V5 method and on double install', () => {
  const forge = fakeForge();
  delete forge.state.getFiles;
  let err;
  try { createCompatibilityFacade(forge); } catch (e) { err = e; }
  assert.equal(err.code, ERROR_CODES.CONTRACT_INVALID);
  assert.deepEqual(json(err.details.missing), ['state.getFiles']);

  const ok = fakeForge();
  installCompatibilityFacade(ok);
  assert.throws(() => installCompatibilityFacade(ok), (e) => e.code === ERROR_CODES.CONFLICT);
  assert.throws(() => { ok.v6 = null; }, TypeError, 'forge.v6 is not writable');
});

test('facade.call dispatches contract paths only', () => {
  const rt = createForgeRuntime();
  try {
    const facade = installCompatibilityFacade(rt.ctx.Forge);
    assert.equal(facade.call('tools.count'), rt.ctx.Forge.tools.count());
    assert.throws(() => facade.call('tools.nope'), (e) => e.code === ERROR_CODES.NOT_FOUND);
    assert.throws(() => facade.call('nothing'), (e) => e.code === ERROR_CODES.NOT_FOUND);
  } finally { rt.destroy(); }
});

test('facade registry: services resolve to the facade groups and can be sealed', () => {
  const rt = createForgeRuntime();
  try {
    const facade = installCompatibilityFacade(rt.ctx.Forge);
    assert.equal(facade.services.resolve('ai'), facade.ai);
    assert.equal(facade.services.resolve('facade'), facade);
    assert.equal(facade.services.resolve('forge'), rt.ctx.Forge);
    assert.throws(() => facade.services.resolve('missing'), (e) => e.code === ERROR_CODES.NOT_FOUND);
    facade.services.seal();
    assert.throws(() => facade.services.registerValue('late', 1), (e) => e.code === ERROR_CODES.CONFLICT);
    assert.equal(facade.describe().audit.ok, true);
    assert.equal(typeof facade.describe().registry.count, 'number');
  } finally { rt.destroy(); }
});

test('facade logs every call with outcome and duration', () => {
  const records = [];
  const forge = fakeForge();
  forge.tools.run = () => 'ok';
  const facade = createCompatibilityFacade(forge, { logger: (r) => records.push(r) });
  facade.tools.run('x');
  assert.equal(records.length, 1);
  assert.equal(records[0].service, 'tools');
  assert.equal(records[0].method, 'run');
  assert.equal(records[0].outcome, 'ok');
  assert.equal(typeof records[0].durationMs, 'number');
  assert.equal(facade.callCount(), 1);
});
