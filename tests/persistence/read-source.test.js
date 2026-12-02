// tests/persistence/read-source.test.js
// The flip's decision, one test per way it can be uncertain. Every uncertainty must land on the raw side, because the alternative is
// a project that renders empty, and an empty project is worse than a slow one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chooseReadSide, readKey, READ_SIDE } from '../../packages/persistence/read-source.js';

const raw = (entries = {}) => ({ getItem: (k) => (Object.prototype.hasOwnProperty.call(entries, k) ? entries[k] : null) });
const storeOf = (entries = {}, opts = {}) => ({
  get: async (k) => {
    if (opts.throws) throw new Error('store is unreadable');
    return Object.prototype.hasOwnProperty.call(entries, k) ? entries[k] : null;
  },
});

test('the store is chosen only when the switch is on, the store is up and a commit record exists', () => {
  assert.deepEqual(chooseReadSide({ switchOn: true, storeAvailable: true, commitRecord: 'forge.import.commit' }), { side: READ_SIDE.STORE, reason: 'store-ready' });
});

for (const [name, input, reason] of [
  ['the switch is off', { switchOn: false, storeAvailable: true, commitRecord: 'c' }, 'switch-off'],
  ['the switch was never set', { storeAvailable: true, commitRecord: 'c' }, 'switch-off'],
  ['the store is unavailable', { switchOn: true, storeAvailable: false, commitRecord: 'c' }, 'store-unavailable'],
  ['there is no commit record', { switchOn: true, storeAvailable: true, commitRecord: null }, 'no-commit-record'],
  ['the commit record is empty', { switchOn: true, storeAvailable: true, commitRecord: '' }, 'no-commit-record'],
]) {
  test(`${name} reads from the raw side`, () => {
    const chosen = chooseReadSide(input);
    assert.equal(chosen.side, READ_SIDE.RAW);
    assert.equal(chosen.reason, reason);
  });
}

test('a store read that throws falls back to the raw value instead of failing the page', async () => {
  const result = await readKey({ side: READ_SIDE.STORE, key: 'forge.cfg', raw: raw({ 'forge.cfg': '{"theme":"dark"}' }), store: storeOf({}, { throws: true }) });
  assert.equal(result.value, '{"theme":"dark"}');
  assert.equal(result.side, READ_SIDE.RAW);
  assert.equal(result.fellBack, true);
  assert.equal(result.reason, 'store-threw');
});

test('a store that has nothing for a key falls back to the raw value for that key', async () => {
  const result = await readKey({ side: READ_SIDE.STORE, key: 'forge.cfg', raw: raw({ 'forge.cfg': '{"theme":"dark"}' }), store: storeOf({}) });
  assert.equal(result.value, '{"theme":"dark"}');
  assert.equal(result.fellBack, true);
  assert.equal(result.reason, 'store-empty');
});

test('a store that answers is the side the value comes from', async () => {
  const result = await readKey({ side: READ_SIDE.STORE, key: 'forge.cfg', raw: raw({ 'forge.cfg': '{"theme":"light"}' }), store: storeOf({ 'forge.cfg': '{"theme":"dark"}' }) });
  assert.equal(result.value, '{"theme":"dark"}');
  assert.equal(result.side, READ_SIDE.STORE);
  assert.equal(result.fellBack, false);
});

test('the raw side is read directly, and never asks the store', async () => {
  let asked = 0;
  const store = { get: async () => { asked += 1; return 'x'; } };
  const result = await readKey({ side: READ_SIDE.RAW, key: 'forge.cfg', raw: raw({ 'forge.cfg': 'r' }), store });
  assert.equal(result.value, 'r');
  assert.equal(asked, 0);
});
