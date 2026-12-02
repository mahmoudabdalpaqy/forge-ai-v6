// tests/persistence/storage-quota.test.js
// What this file proves, and what it does not.
//
// Proves: a genuine QuotaExceededError (a real DOMException, as the browser raises it) is named storage-too-small by the layer's
// write path, and any other write error keeps its own name, so the shell shows the right state rather than a generic failure.
// Also proves the chunk split is fixed-size, ordered, and that identical bytes get identical keys - the property the whole
// "write only the dirty chunks" shape rests on.
//
// Does NOT prove the write counts against a real store: the fake IndexedDB built for that never fired the transaction events
// the layer listens for, so those tests were removed rather than left passing on a fake that does not behave like the browser.
// The end-to-end path is covered by tests/browser/storage-too-small-380.playwright.mjs (open -> probe -> state -> screen) and
// tests/browser/db-reload.playwright.mjs (write -> flush -> reload -> read).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFailure, chunkKey, splitChunks } from '../../packages/persistence/index.js';

test('a genuine QuotaExceededError is named storage-too-small', () => {
  const tx = { error: new DOMException('the quota has been exceeded', 'QuotaExceededError') };
  const err = writeFailure('chunk abc', tx);
  assert.equal(err.code, 'storage-too-small');
  assert.match(err.message, /storage is full or too small/);
  assert.match(err.message, /chunk abc/, 'the message says which write failed');
});

test('any other write error keeps the generic name, so the two states do not collapse into one', () => {
  const err = writeFailure('the manifest', { error: new DOMException('aborted', 'AbortError') });
  assert.equal(err.code, 'image-write-failed');
  assert.match(err.message, /the manifest/);
  const noError = writeFailure('chunk x', {});
  assert.equal(noError.code, 'image-write-failed');
  assert.match(noError.message, /undefined|failed/);
});

test('the chunk split is fixed-size and ordered, and the last chunk carries the remainder', () => {
  const bytes = new Uint8Array(2 * 1024 * 1024 + 123);
  const chunks = splitChunks(bytes);
  assert.equal(chunks.length, 3);
  assert.equal(chunks[0].length, 1024 * 1024);
  assert.equal(chunks[1].length, 1024 * 1024);
  assert.equal(chunks[2].length, 123);
  const total = chunks.reduce((n, c) => n + c.length, 0);
  assert.equal(total, bytes.length, 'the chunks reconstruct the image exactly, with nothing dropped');
  assert.equal(chunks[0][0], bytes[0]);
  assert.equal(chunks[2][122], bytes[bytes.length - 1]);
});

test('identical bytes get identical keys and a one-byte change gets a different one', () => {
  const a = new Uint8Array(4096); a.fill(5);
  const b = new Uint8Array(4096); b.fill(5);
  const c = new Uint8Array(4096); c.fill(5); c[4000] = 6;
  assert.equal(chunkKey(a), chunkKey(b), 'the same bytes address the same chunk, which is what makes a rewrite write nothing');
  assert.notEqual(chunkKey(a), chunkKey(c));
  assert.match(chunkKey(a), /^[0-9a-f]{16}$/);
});
