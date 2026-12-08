// The window this app asks a local model for has to fit the machine it is asked on.
//
// Before this, the window came from the model's declared context alone, capped at MAX_NUM_CTX 32768. On a 16 GB runner that
// asks qwen2.5-coder:14b for 8.99 GB of weights plus 6.44 GB of KV cache, which is 15.4 GB before the OS: the daemon cannot
// allocate it and the app has no way to say so. On the 8 GB laptop this app is built for, the same rule asks a 7B model for a
// window whose cache the machine cannot hold either. The app's own comment claims it "will not silently ask a machine for more
// than it can hold"; these tests are that claim, made arithmetic.
//
// The numbers are the model's own: KV bytes per token from the metadata the daemon reports, weights from the manifest size.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  limitsForModel, kvBytesPerToken, MAX_NUM_CTX, MIN_NUM_CTX,
  MEMORY_USABLE_FRACTION, WEIGHT_OVERHEAD_BYTES_FACTOR, NUM_CTX_STEP,
} from '../../packages/model/ollama-native.js';

const GB = 1024 ** 3;
const SEVEN_B_BYTES = 4683087074;    // qwen2.5-coder:7b, sum of its registry manifest layers
const FOURTEEN_B_BYTES = 8988123810; // qwen2.5-coder:14b
const KV_7B = 57344;                 // 28 blocks * 4 KV heads * 128 head_dim * 2 (K,V) * 2 bytes
const KV_14B = 196608;               // 48 blocks * 8 KV heads * 128 head_dim * 2 * 2
const INFO_7B = {
  'general.architecture': 'qwen2',
  'qwen2.block_count': 28,
  'qwen2.attention.head_count': 28,
  'qwen2.attention.head_count_kv': 4,
  'qwen2.embedding_length': 3584,
  'qwen2.context_length': 32768,
};
const INFO_14B = {
  'general.architecture': 'qwen2',
  'qwen2.block_count': 48,
  'qwen2.attention.head_count': 40,
  'qwen2.attention.head_count_kv': 8,
  'qwen2.embedding_length': 5120,
  'qwen2.context_length': 32768,
};

test('one token of KV cache, from the metadata the daemon reports', () => {
  assert.equal(kvBytesPerToken(INFO_7B), KV_7B);
  assert.equal(kvBytesPerToken(INFO_14B), KV_14B);
  assert.equal(kvBytesPerToken({ 'qwen2.block_count': 28 }), null, 'half the shape is no number, never a guess');
  assert.equal(kvBytesPerToken({}), null);
  assert.equal(kvBytesPerToken(null), null);
  assert.equal(kvBytesPerToken(undefined), null);
});

test('the rule without machine numbers is exactly the rule that shipped', () => {
  // The existing behaviour must not move for any caller that does not know the machine: app.js passes these numbers only when
  // the page can read them, and the 7B row on the runner depends on this staying 32768.
  assert.deepEqual(limitsForModel({}), { numCtx: 8192, numPredict: 4096, capped: false, source: 'default', declared: null });
  assert.deepEqual(limitsForModel({ declaredContext: 32768 }),
    { numCtx: 32768, numPredict: 8192, capped: false, source: 'declared', declared: 32768 });
  assert.equal(limitsForModel({ declaredContext: 131072 }).numCtx, MAX_NUM_CTX);
  // A missing number is the same as no machine knowledge: model size without KV cost, or without the machine, cannot decide.
  assert.equal(limitsForModel({ declaredContext: 32768, modelBytes: SEVEN_B_BYTES }).numCtx, 32768);
  assert.equal(limitsForModel({ declaredContext: 32768, kvPerTokenBytes: KV_7B }).numCtx, 32768);
  assert.equal(limitsForModel({ declaredContext: 32768, modelBytes: SEVEN_B_BYTES, kvPerTokenBytes: KV_7B }).numCtx, 32768);
});

test('a small box is not asked for a window it cannot hold', () => {
  // An 8 GB machine - the laptop this app is for - with the 7B model.
  const blind = limitsForModel({ declaredContext: 32768 });
  const needAtBlind = Math.ceil(SEVEN_B_BYTES * WEIGHT_OVERHEAD_BYTES_FACTOR) + blind.numCtx * KV_7B;
  const budget = Math.floor(8 * GB * MEMORY_USABLE_FRACTION);
  assert.ok(needAtBlind > budget, `the old rule asks for ${needAtBlind} bytes of an 8 GB box's ${budget}`);

  const capped = limitsForModel({ declaredContext: 32768, modelBytes: SEVEN_B_BYTES, kvPerTokenBytes: KV_7B, totalBytes: 8 * GB });
  assert.equal(capped.memoryCapped, true);
  assert.ok(capped.numCtx < 32768, 'the window comes down on the machine that cannot hold it');
  assert.ok(capped.numCtx >= MIN_NUM_CTX);
  assert.equal(capped.numCtx % NUM_CTX_STEP, 0, 'the number asked for is one a person can compare');
  assert.ok(capped.requiredBytes <= capped.usableBytes, 'what it asks for fits what the machine can give');
  assert.ok(capped.numPredict <= Math.floor(capped.numCtx / 4), 'the output cap still leaves the prompt three quarters');
});

test('the 14B that could not be tried at all gets a window it fits', () => {
  const capped = limitsForModel({ declaredContext: 32768, modelBytes: FOURTEEN_B_BYTES, kvPerTokenBytes: KV_14B, totalBytes: 16 * GB });
  assert.equal(capped.memoryCapped, true);
  assert.ok(capped.numCtx >= 8192, `a 14B on a 16 GB box still gets a real window, got ${capped.numCtx}`);
  assert.ok(capped.requiredBytes <= capped.usableBytes);
  assert.ok(capped.requiredBytes <= 16 * GB, 'and it is inside the machine, not just inside the fraction');
});

test('a machine with room to spare is asked for exactly what it was asked for before', () => {
  const roomy = limitsForModel({ declaredContext: 32768, modelBytes: SEVEN_B_BYTES, kvPerTokenBytes: KV_7B, totalBytes: 16 * GB });
  assert.equal(roomy.numCtx, 32768, 'this is the runner the 7B row ran on: the row must not change');
  assert.equal(roomy.numPredict, 8192);
  assert.equal(roomy.memoryCapped, false);
  assert.ok(roomy.requiredBytes <= roomy.usableBytes);
});

test('it degrades instead of refusing: a window is always a number the daemon can be asked for', () => {
  const tiny = limitsForModel({ declaredContext: 32768, modelBytes: FOURTEEN_B_BYTES, kvPerTokenBytes: KV_14B, totalBytes: 2 * GB });
  assert.equal(tiny.numCtx, MIN_NUM_CTX, 'a machine that cannot hold the model still gets the smallest honest window');
  assert.ok(tiny.numPredict >= 256);
  assert.equal(tiny.memoryCapped, true);
  // Nothing here throws or returns a refusal: a smaller window is a working app, a failed allocation is not.
  for (const totalBytes of [0, -1, 'big', null, undefined, NaN]) {
    const lim = limitsForModel({ declaredContext: 32768, modelBytes: FOURTEEN_B_BYTES, kvPerTokenBytes: KV_14B, totalBytes });
    assert.equal(lim.numCtx, 32768, 'a machine number that is not a number leaves the old rule alone');
  }
});

test('the window never goes up, only down', () => {
  // A declared 4096 window on a huge machine stays 4096: memory is a ceiling, never a target.
  const small = limitsForModel({ declaredContext: 4096, modelBytes: SEVEN_B_BYTES, kvPerTokenBytes: KV_7B, totalBytes: 64 * GB });
  assert.equal(small.numCtx, 4096);
  assert.equal(small.memoryCapped, false);
});
