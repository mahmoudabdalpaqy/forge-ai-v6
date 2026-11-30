// P0 characterization tests: pin CURRENT behavior of core contracts before any migration.
// These document what the code does today; a failure means behavior CHANGED, not that it is ideal.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

function loadBus() {
  const ctx = { console, setTimeout, clearTimeout };
  ctx.globalThis = ctx;
  vm.runInNewContext(fs.readFileSync('core/forge-bus.js', 'utf8'), ctx);
  return ctx;
}
function loadStorage(busCtx) {
  const store = new Map();
  busCtx.localStorage = {
    getItem: k => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: k => store.delete(k),
    key: i => [...store.keys()][i] ?? null,
    get length() { return store.size; },
  };
  vm.runInNewContext(fs.readFileSync('core/forge-storage.js', 'utf8'), busCtx);
  return busCtx;
}

test('bus: creates Forge namespace with version and contracts', () => {
  const ctx = loadBus();
  assert.ok(ctx.Forge, 'Forge namespace exists');
  assert.equal(typeof ctx.Forge.version, 'string');
  for (const ns of ['errors', 'events', 'modules']) assert.ok(ctx.Forge[ns], `Forge.${ns} exposed`);
});
test('bus: events on/emit/once/off contract', () => {
  const { Forge } = loadBus();
  const seen = [];
  const off = Forge.events.on('t:e', p => seen.push(p));
  Forge.events.emit('t:e', { a: 1 });
  off();
  Forge.events.emit('t:e', { a: 2 });
  assert.deepEqual(seen, [{ a: 1 }]);
  let onceCount = 0;
  Forge.events.once('t:once', () => onceCount++);
  Forge.events.emit('t:once'); Forge.events.emit('t:once');
  assert.equal(onceCount, 1);
});
test('bus: normalizeError wraps plain errors with fallback code and cause', () => {
  const { Forge } = loadBus();
  const err = new Error('boom');
  const fe = Forge.errors.normalizeError(err, 'MY_CODE', { where: 'test' });
  assert.equal(fe.code, 'MY_CODE');
  assert.equal(fe.message, 'boom');
  assert.equal(fe.cause, err);
});
test('bus: normalizeError preserves ForgeError instances unchanged', () => {
  const { Forge } = loadBus();
  const fe1 = new Forge.errors.ForgeError('C1', 'm1');
  assert.equal(Forge.errors.normalizeError(fe1), fe1);
});
test('bus: normalizeError copies status/retryAfter/text dynamically (guarded)', () => {
  const { Forge } = loadBus();
  const fe = Forge.errors.normalizeError({ message: 'http', status: 429, retryAfter: 7, text: 'raw' }, 'NET');
  assert.equal(fe.status, 429);
  assert.equal(fe.retryAfter, 7);
  assert.equal(fe.text, 'raw');
  const fe2 = Forge.errors.normalizeError({ message: 'plain' }, 'NET');
  assert.equal('retryAfter' in fe2, false, 'absent props are not added');
});
test('bus: AbortError maps to code ABORTED', () => {
  const { Forge } = loadBus();
  const e = new Error('x'); e.name = 'AbortError';
  const fe = Forge.errors.normalizeError(e);
  assert.equal(fe.code, 'ABORTED');
});
const J = x => JSON.parse(JSON.stringify(x)); // cross-realm normalize (vm context prototypes)

test('storage: readJson/writeJson round trip and corrupt fallback', () => {
  const ctx = loadStorage(loadBus());
  const S = ctx.Forge.storage;
  S.writeJson('forge.t1', { x: [1, 2] });
  assert.deepEqual(J(S.readJson('forge.t1', null)), { x: [1, 2] });
  ctx.localStorage.setItem('forge.bad', '{not json');
  assert.deepEqual(J(S.readJson('forge.bad', { d: 1 })), { d: 1 }, 'corrupt JSON returns fallback');
});
test('storage: readText/writeText round trip with default', () => {
  const ctx = loadStorage(loadBus());
  const S = ctx.Forge.storage;
  assert.equal(S.readText('forge.missing', 'def'), 'def');
  S.writeText('forge.t2', 'hello');
  assert.equal(S.readText('forge.t2'), 'hello');
});
