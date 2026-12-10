// P1: typed state ownership - one owner per key, foreign writes fail closed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createOwnershipRegistry, createOwnedState, STATE_KEYS } from '../../packages/core/index.js';
import { ERROR_CODES } from '../../packages/contracts/index.js';

const code = (fn) => { try { fn(); return null; } catch (e) { return e.code; } };

test('ownership: declares one owner per key and refuses double declaration', () => {
  const o = createOwnershipRegistry({ owners: { editor: ['files'], chat: ['hist', 'mem'] } });
  assert.equal(o.ownerOf('files'), 'editor');
  assert.equal(o.ownerOf('busy'), null);
  assert.deepEqual(o.keysOf('chat'), ['hist', 'mem']);
  const unowned = o.unowned(STATE_KEYS);
  assert.equal(unowned.includes('files'), false);
  assert.equal(unowned.includes('cfg'), true, 'keys nobody declared are reported as unowned');
  assert.equal(unowned.length, STATE_KEYS.length - 3);
  assert.equal(code(() => createOwnershipRegistry({ owners: { a: ['files'], b: ['files'] } })), ERROR_CODES.CONFLICT);
});

test('ownership: a foreign write is E_POLICY_DENIED with the real owner', () => {
  const o = createOwnershipRegistry({ owners: { editor: ['files'] } });
  let err;
  try { o.assertWrite('chat', 'files'); } catch (e) { err = e; }
  assert.equal(err.code, ERROR_CODES.POLICY_DENIED);
  assert.equal(err.details.actualOwner, 'editor');
  assert.equal(o.assertWrite('editor', 'files'), true);
});

test('ownership: an unowned key is denied, not silently accepted', () => {
  const o = createOwnershipRegistry({ owners: {} });
  let err;
  try { o.assertWrite('anyone', 'files'); } catch (e) { err = e; }
  assert.equal(err.code, ERROR_CODES.POLICY_DENIED);
  assert.equal(err.details.actualOwner, null);
});

test('owned state: reads pass through, writes are gated on the V5 namespace', () => {
  const calls = [];
  const state = {
    getFiles: () => [{ path: 'a.js' }],
    getSummary: () => ({ files: 1 }),
    replaceFiles: (f) => calls.push(['replaceFiles', f]),
    setFiles: (f) => calls.push(['setFiles', f]),
    setHist: (h) => calls.push(['setHist', h]),
    setMem: (m) => calls.push(['setMem', m]),
    setBusy: (b) => calls.push(['setBusy', b]),
    setQueue: () => ({ steps: [] }),
    setCheckpoints: () => [],
    setActiveFile: () => null,
    setIde: () => null,
    setDiagnostics: () => null,
  };
  const ownership = createOwnershipRegistry({ owners: { editor: ['files'] } });
  const scoped = createOwnedState({ state, ownership, owner: 'editor' });
  assert.deepEqual(scoped.getFiles(), [{ path: 'a.js' }]);
  scoped.setFiles([{ path: 'b.js' }]);
  assert.deepEqual(calls, [['setFiles', [{ path: 'b.js' }]]]);
  assert.equal(code(() => scoped.setHist([])), ERROR_CODES.POLICY_DENIED);
  assert.equal(calls.length, 1, 'the denied write never reached V5 state');
});

test('owned state: missing V5 methods fail closed at construction', () => {
  const ownership = createOwnershipRegistry({ owners: { editor: ['files'] } });
  assert.equal(code(() => createOwnedState({ state: {}, ownership, owner: 'editor' })), ERROR_CODES.CONTRACT_INVALID);
  assert.equal(code(() => createOwnedState({ state: null, ownership, owner: 'editor' })), ERROR_CODES.CONTRACT_INVALID);
  assert.equal(code(() => createOwnedState({ state: { getFiles: () => [] }, ownership: null, owner: 'editor' })), ERROR_CODES.CONTRACT_INVALID);
});

test('ownership: an explicit writer allowlist admits a declared module and refuses others', () => {
  const o = createOwnershipRegistry({ owners: { editor: ['files'] }, writers: { files: ['patches', 'brain'] } });
  assert.deepEqual(o.writersOf('files'), ['brain', 'editor', 'patches']);
  assert.deepEqual(o.canWrite('brain'), ['files']);
  assert.equal(o.assertWrite('brain', 'files'), true);
  assert.equal(o.assertWrite('patches', 'files'), true);
  let err;
  try { o.assertWrite('history', 'files'); } catch (e) { err = e; }
  assert.equal(err.code, ERROR_CODES.POLICY_DENIED);
  assert.equal(err.details.actualOwner, 'editor');
  assert.deepEqual(err.details.writers, ['brain', 'editor', 'patches']);
});

test('ownership: a writer allowlist for an unknown key is a contract error', () => {
  assert.equal(code(() => createOwnershipRegistry({ owners: { editor: ['files'] }, writers: { nope: ['x'] } })), ERROR_CODES.CONTRACT_INVALID);
});

test('owned state: setBusy is gated on the ui key it actually writes', () => {
  const calls = [];
  const state = {
    getFiles: () => ({}),
    getSummary: () => ({}),
    replaceFiles: () => ({}),
    setFiles: () => ({}),
    setHist: () => [],
    setMem: () => '',
    setBusy: (b) => { calls.push(b); return Boolean(b); },
    setQueue: () => ({ steps: [] }),
    setCheckpoints: () => [],
    setActiveFile: () => null,
    setIde: () => null,
    setDiagnostics: () => null,
  };
  const ownership = createOwnershipRegistry({ owners: { ui: ['ui'] }, writers: { ui: ['runtime'] } });
  const runtime = createOwnedState({ state, ownership, owner: 'runtime' });
  assert.equal(runtime.setBusy(true), true, 'the runtime writer can set busy');
  assert.deepEqual(calls, [true]);
  const editor = createOwnedState({ state, ownership, owner: 'editor' });
  assert.equal(code(() => editor.setBusy(false)), ERROR_CODES.POLICY_DENIED);
});
