// tests/tool-runtime/reply-cut.test.js
// The rule that decides a streamed reply was stopped by the output limit, for each provider spelling, and the sentence the page
// says about it. The hazard: the local path read its done reason and the cloud stream did not, so a truncated cloud reply was
// saved as if it were whole.
import test from 'node:test';
import assert from 'node:assert/strict';
import { CUT_REASONS, cutLine, finishReasonOf, isCut, isCutFinishReason } from '../../packages/tool-runtime/reply-cut.js';

test('a finish reason that means the output limit is read as a cut, in either spelling', () => {
  assert.equal(isCutFinishReason('length'), true, 'OpenAI-shaped providers say length');
  assert.equal(isCutFinishReason('max_tokens'), true);
  assert.equal(isCutFinishReason('MAX_TOKENS'), true, 'Gemini says MAX_TOKENS, in caps');
  assert.equal(isCutFinishReason(' Length '), true, 'padding and case do not change the answer');
  assert.ok(CUT_REASONS.includes('length'));
});

test('an ordinary stop, a filter stop and a missing reason are not a cut', () => {
  assert.equal(isCutFinishReason('stop'), false);
  assert.equal(isCutFinishReason('content_filter'), false, 'a filtered reply is a different failure, not a short one');
  assert.equal(isCutFinishReason(''), false);
  assert.equal(isCutFinishReason(null), false);
  assert.equal(isCutFinishReason(undefined), false);
});

test('the reason is read from the field the provider actually uses', () => {
  assert.equal(finishReasonOf('gemini', { candidates: [{ finishReason: 'MAX_TOKENS' }] }), 'MAX_TOKENS');
  assert.equal(finishReasonOf('groq', { choices: [{ finish_reason: 'length' }] }), 'length');
  assert.equal(finishReasonOf('openrouter', { choices: [{ delta: { content: 'x' } }] }), '', 'a content chunk carries no reason');
  assert.equal(finishReasonOf('groq', null), '');
  assert.equal(finishReasonOf('gemini', {}), '');
  // The whole point: one call site, whichever provider streamed the chunk.
  assert.equal(isCut('gemini', { candidates: [{ finishReason: 'MAX_TOKENS' }] }), true);
  assert.equal(isCut('groq', { choices: [{ finish_reason: 'length' }] }), true);
  assert.equal(isCut('openrouter', { choices: [{ finish_reason: 'stop' }] }), false);
});

test('the sentence names the provider, and names a window only when there is one', () => {
  const withWindow = cutLine('Ollama · qwen2.5-coder:7b', 8192);
  assert.match(withWindow, /qwen2\.5-coder:7b/);
  assert.match(withWindow, /8192-token window/);
  assert.match(withWindow, /incomplete/);
  const cloud = cutLine('Groq · llama-3.3-70b', null);
  assert.match(cloud, /Groq/);
  assert.doesNotMatch(cloud, /token window/, 'a cloud reply has no window size to name, so it is not claimed');
  assert.match(cloud, /output limit/);
  assert.match(cutLine('', 0), /the provider/);
});
