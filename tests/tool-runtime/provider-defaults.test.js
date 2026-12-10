// tests/tool-runtime/provider-defaults.test.js
// The user's decision of 2026-12-10 20:00, pinned as code: the free cloud model is the primary path, a local model is strictly
// optional and off, and nothing the app ships asks anyone to install software on their machine. These tests fail if that order
// or that switch changes, whatever the comments say.
import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultEndpoints, localIsOptional, CLOUD_FIRST, LOCAL_KIND } from '../../packages/tool-runtime/provider-defaults.js';

test('the endpoints a fresh install starts with put every free cloud provider before the local one', () => {
  const eps = defaultEndpoints(8);
  const kinds = eps.map((e) => e.kind);
  assert.deepEqual(kinds, [...CLOUD_FIRST, LOCAL_KIND]);
  assert.equal(eps[eps.length - 1].kind, LOCAL_KIND);
});

test('the local row is off, and no endpoint is on, before the user touches Settings', () => {
  for (const ram of [4, 8, 12, 16, undefined, 'nonsense', null]) {
    const eps = defaultEndpoints(ram);
    const local = eps.find((e) => e.kind === LOCAL_KIND);
    assert.equal(local.on, false, `local is on at ram ${ram}`);
    assert.equal(eps.filter((e) => e.on === true).length, 0, `an endpoint starts on at ram ${ram}`);
  }
});

test('the local row still names a model for the machine, so turning it on is one click and not a guess', () => {
  assert.equal(defaultEndpoints(12).find((e) => e.kind === LOCAL_KIND).model, 'qwen2.5-coder:7b');
  assert.equal(defaultEndpoints(4).find((e) => e.kind === LOCAL_KIND).model, 'qwen2.5-coder:3b');
});

test('localIsOptional accepts the shipped list and rejects every way it could stop being optional', () => {
  assert.equal(localIsOptional(defaultEndpoints(8)), true);
  assert.equal(localIsOptional([{ kind: 'gemini' }]), true, 'a list with no local row at all is still optional');
  // A local row that is on.
  assert.equal(localIsOptional([{ kind: 'gemini' }, { kind: 'ollama', on: true }]), false);
  // A local row placed before a cloud one, even switched off: the cloud provider would no longer be the primary path.
  assert.equal(localIsOptional([{ kind: 'ollama', on: false }, { kind: 'gemini' }]), false);
  assert.equal(localIsOptional([]), false);
  assert.equal(localIsOptional(null), false);
});
