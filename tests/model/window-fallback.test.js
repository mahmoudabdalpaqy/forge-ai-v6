// A 500 from a local model on the first request, when Forge asked for a window bigger than its own default, is retried
// once at the default window before the attempt is declared failed. Reason: on 2026-12-07 a 0.5b model on a 4 GB card
// answered 500 and the user got "had an error" and nothing else; the window is the one thing Forge asks for that a small
// machine may not be able to allocate, and it is the one thing Forge can give back. This is a fallback with a test, not a
// proven fix for that run - whether the 500 was a load failure or an empty reply is not known.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fallbackNumCtx, DEFAULT_NUM_CTX } from '../../packages/model/ollama-native.js';

test('a 500 on the first request, with a window above the default, falls back to the default once', () => {
  assert.equal(fallbackNumCtx({ status: 500, requestedCtx: 32768, alreadyRetried: false }), DEFAULT_NUM_CTX);
  assert.equal(fallbackNumCtx({ status: 500, requestedCtx: 32768, alreadyRetried: true }), null, 'never twice');
});

test('nothing else falls back', () => {
  assert.equal(fallbackNumCtx({ status: 400, requestedCtx: 32768, alreadyRetried: false }), null, 'a rejected request is not a memory problem');
  assert.equal(fallbackNumCtx({ status: 404, requestedCtx: 32768, alreadyRetried: false }), null);
  assert.equal(fallbackNumCtx({ status: 500, requestedCtx: DEFAULT_NUM_CTX, alreadyRetried: false }), null, 'already at the default');
  assert.equal(fallbackNumCtx({ status: 500, requestedCtx: 4096, alreadyRetried: false }), null, 'never raises the window');
  assert.equal(fallbackNumCtx({ status: 0, requestedCtx: 32768, alreadyRetried: false }), null, 'a network error is not a window problem');
});
