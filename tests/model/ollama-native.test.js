// The page asks Ollama for code through the OpenAI-compatible endpoint, which cannot carry a context window and does not
// say whether an answer stopped because the window ran out. These tests pin the native /api/chat request the app will use
// instead: the window it asks for, the output cap, the streaming lines, and the one field that says the answer was cut.
import test from 'node:test';
import assert from 'node:assert/strict';
import { NATIVE_PATH, nativeBaseUrl, nativeChatBody, readNativeLine, wasCutOff } from '../../packages/model/ollama-native.js';

test('the native path is /api/chat', () => {
  assert.equal(NATIVE_PATH, '/api/chat');
});

test('a /v1 OpenAI-style base becomes the native base, and a plain base is left alone', () => {
  assert.equal(nativeBaseUrl('http://localhost:11434/v1'), 'http://localhost:11434');
  assert.equal(nativeBaseUrl('http://localhost:11434/v1/'), 'http://localhost:11434');
  assert.equal(nativeBaseUrl('http://127.0.0.1:11434'), 'http://127.0.0.1:11434');
  assert.equal(nativeBaseUrl('http://127.0.0.1:11434/'), 'http://127.0.0.1:11434');
});

test('the body states the context window and the output cap instead of leaving them to the daemon', () => {
  const body = nativeChatBody({ model: 'qwen2.5-coder:7b', messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(body.model, 'qwen2.5-coder:7b');
  assert.equal(body.stream, true);
  assert.equal(typeof body.options.num_ctx, 'number');
  assert.ok(body.options.num_ctx >= 4096, 'the window asked for is at least the daemon default');
  assert.equal(typeof body.options.num_predict, 'number');
  assert.ok(body.options.num_predict > 0, 'an output cap is always sent, so a cut answer can be recognised');
  assert.equal(body.messages.length, 1);
});

test('the caller can ask for a bigger window and a different temperature', () => {
  const body = nativeChatBody({ model: 'm', messages: [], numCtx: 16384, numPredict: 3000, temperature: 0.2 });
  assert.equal(body.options.num_ctx, 16384);
  assert.equal(body.options.num_predict, 3000);
  assert.equal(body.options.temperature, 0.2);
});

test('a nonsense window or cap falls back to the defaults rather than sending a broken option', () => {
  const body = nativeChatBody({ model: 'm', messages: [], numCtx: 'big', numPredict: -5 });
  assert.ok(Number.isFinite(body.options.num_ctx));
  assert.ok(body.options.num_predict > 0);
});

test('a streaming line yields its text and nothing else when it is not the last one', () => {
  const line = JSON.stringify({ message: { role: 'assistant', content: 'def main():' }, done: false });
  assert.deepEqual(readNativeLine(line), { text: 'def main():', done: false, doneReason: null, promptTokens: null, outputTokens: null });
});

test('the last line reports the reason it stopped and the token counts', () => {
  const line = JSON.stringify({ message: { role: 'assistant', content: '' }, done: true, done_reason: 'stop', prompt_eval_count: 2100, eval_count: 900 });
  const read = readNativeLine(line);
  assert.equal(read.done, true);
  assert.equal(read.doneReason, 'stop');
  assert.equal(read.promptTokens, 2100);
  assert.equal(read.outputTokens, 900);
  assert.equal(wasCutOff(read.doneReason), false);
});

test('done_reason length is the one value that means the answer was cut off', () => {
  assert.equal(wasCutOff('length'), true);
  assert.equal(wasCutOff('stop'), false);
  assert.equal(wasCutOff(''), false);
  assert.equal(wasCutOff(null), false);
  assert.equal(wasCutOff(undefined), false);
});

test('a blank or unparseable line yields nothing and does not throw', () => {
  assert.equal(readNativeLine(''), null);
  assert.equal(readNativeLine('   '), null);
  assert.equal(readNativeLine('not json'), null);
});

// A big model on a big machine must not be asked for the same window as a 3B model. The window and the output cap come
// from what the daemon declares for the model, capped at a size this app can explain and a machine can hold.
test('limitsForModel follows the declared context, and says when it capped it', async () => {
  const { limitsForModel } = await import('../../packages/model/ollama-native.js');
  assert.deepEqual(limitsForModel({}), { numCtx: 8192, numPredict: 4096, capped: false, source: 'default', declared: null });
  const mid = limitsForModel({ declaredContext: 32768 });
  assert.equal(mid.numCtx, 32768);
  assert.equal(mid.numPredict, 8192);
  assert.equal(mid.capped, false);
  const big = limitsForModel({ declaredContext: 131072 });
  assert.equal(big.numCtx, 32768, 'a 128k window is capped, not passed through to the daemon');
  assert.equal(big.capped, true);
  assert.equal(big.declared, 131072);
  const small = limitsForModel({ declaredContext: 4096 });
  assert.equal(small.numCtx, 4096);
  assert.equal(small.numPredict, 1024, 'a small window leaves three quarters for the prompt');
  assert.deepEqual(limitsForModel({ declaredContext: 'big' }), limitsForModel({}));
});

test('the body it builds for a big model carries the big window', async () => {
  const { limitsForModel } = await import('../../packages/model/ollama-native.js');
  const lim = limitsForModel({ declaredContext: 32768 });
  const body = nativeChatBody({ model: 'qwen2.5-coder:32b', messages: [], numCtx: lim.numCtx, numPredict: lim.numPredict });
  assert.equal(body.options.num_ctx, 32768);
  assert.equal(body.options.num_predict, 8192);
});
