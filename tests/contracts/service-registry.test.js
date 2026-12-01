// P1-B: service registry / DI semantics. Failures are contract errors, not
// silent undefined services.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServiceRegistry, SERVICE_STATE } from '../../packages/core/index.js';
import { ERROR_CODES } from '../../packages/contracts/index.js';

const code = (fn) => { try { fn(); return null; } catch (e) { return e.code; } };

test('registry: lazy singleton, resolved once, deps resolved first', () => {
  const r = createServiceRegistry();
  const order = [];
  r.register('a', () => { order.push('a'); return { v: 1 }; }, { deps: ['b'] });
  r.register('b', () => { order.push('b'); return { v: 2 }; });
  assert.deepEqual(order, [], 'nothing is instantiated before resolve');
  const a1 = r.resolve('a');
  const a2 = r.resolve('a');
  assert.equal(a1, a2);
  assert.deepEqual(order, ['b', 'a']);
  assert.equal(r.resolve('b').v, 2);
});

test('registry: singleton:false re-invokes the factory each resolve', () => {
  const r = createServiceRegistry();
  let n = 0;
  r.register('counter', () => ({ n: ++n }), { singleton: false });
  assert.equal(r.resolve('counter').n, 1);
  assert.equal(r.resolve('counter').n, 2);
});

test('registry: unknown token -> E_NOT_FOUND, duplicate -> E_CONFLICT', () => {
  const r = createServiceRegistry({ name: 'test' });
  assert.equal(code(() => r.resolve('nope')), ERROR_CODES.NOT_FOUND);
  r.registerValue('x', 1);
  assert.equal(code(() => r.register('x', () => 2)), ERROR_CODES.CONFLICT);
  assert.equal(code(() => r.register('y', () => 2, { override: true })), ERROR_CODES.NOT_FOUND);
  r.register('x', () => 3, { override: true });
  assert.equal(r.resolve('x'), 3);
});

test('registry: dependency cycle is refused with the cycle path', () => {
  const r = createServiceRegistry();
  r.register('a', () => 1, { deps: ['b'] });
  r.register('b', () => 2, { deps: ['a'] });
  let err;
  try { r.resolve('a'); } catch (e) { err = e; }
  assert.equal(err.code, ERROR_CODES.CONFLICT);
  assert.deepEqual(err.details.cycle, ['a', 'b', 'a']);
});

test('registry: invalid tokens and non-function factories -> E_CONTRACT_INVALID', () => {
  const r = createServiceRegistry();
  assert.equal(code(() => r.register('', () => 1)), ERROR_CODES.CONTRACT_INVALID);
  assert.equal(code(() => r.register('bad token', () => 1)), ERROR_CODES.CONTRACT_INVALID);
  assert.equal(code(() => r.register('ok', 42)), ERROR_CODES.CONTRACT_INVALID);
});

test('registry: seal freezes the service set but not resolution', () => {
  const r = createServiceRegistry();
  r.registerValue('a', { v: 1 });
  r.seal();
  assert.equal(r.isSealed(), true);
  assert.equal(code(() => r.registerValue('b', 2)), ERROR_CODES.CONFLICT);
  assert.equal(r.resolve('a').v, 1);
  assert.equal(r.describe().sealed, true);
});

test('registry: a failing factory marks FAILED and rethrows the original', () => {
  const r = createServiceRegistry();
  r.register('boom', () => { throw new Error('factory boom'); });
  assert.equal(code(() => r.resolve('boom')), undefined, 'plain errors pass through unchanged');
  assert.throws(() => r.resolve('boom'), /factory boom/);
  const entry = r.list().find((e) => e.token === 'boom');
  assert.equal(entry.state, SERVICE_STATE.FAILED);
});

test('registry: reset drops singletons but keeps registrations', () => {
  const r = createServiceRegistry();
  let n = 0;
  r.register('s', () => ({ n: ++n }));
  const first = r.resolve('s');
  r.reset();
  const second = r.resolve('s');
  assert.notEqual(first, second);
  assert.equal(second.n, 2);
  assert.equal(r.size(), 1);
});

test('registry: describe() is a frozen snapshot', () => {
  const r = createServiceRegistry({ name: 'snap' });
  r.registerValue('a', 1);
  const d = r.describe();
  assert.equal(Object.isFrozen(d), true);
  assert.equal(d.name, 'snap');
  assert.equal(d.count, 1);
  assert.equal(Object.isFrozen(d.services), true);
  assert.deepEqual(d.services.map((s) => s.token), ['a']);
});
