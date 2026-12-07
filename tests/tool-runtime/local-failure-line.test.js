// The sentence a user sees when the only model available failed before writing a single token. On 2026-12-07 that sentence
// was "Ollama · qwen2.5-coder:0.5b had an error. It is the only model available, so there is nothing to switch to." - no
// reason, no next step, and the same words whether the model could not load or answered with nothing.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { localFailureLine, localFailureReason, localFailureNext } from '../../packages/tool-runtime/local-failure-line.js';

const ROOT = path.resolve(import.meta.dirname, '../..');
const LABEL = 'Ollama · qwen2.5-coder:0.5b';

test('an HTTP 500 names the load failure and gives a next step', () => {
  const line = localFailureLine(LABEL, { status: 500, message: 'Ollama · qwen2.5-coder:0.5b 500: model requires more system memory' });
  assert.match(line, /qwen2\.5-coder:0\.5b/, 'the model is named');
  assert.match(line, /could not load/i, 'the reason is the load failure, not "had an error"');
  assert.doesNotMatch(line, /had an error/i, 'the catch-all is not used for a 500');
  assert.match(line, /try again/i, 'it says what to do next');
  assert.match(line, /smaller one/i, 'and what to do if it happens twice');
});

test('an empty reply reads differently from a load failure, with its own next step', () => {
  const empty = localFailureLine(LABEL, { code: 'PROVIDER_EMPTY_REPLY', message: 'Ollama · qwen2.5-coder:0.5b: empty reply' });
  const load = localFailureLine(LABEL, { status: 500 });
  assert.notEqual(empty, load, 'two causes, two sentences');
  assert.match(empty, /nothing at all/i, 'the empty reply is described as what it is');
  assert.doesNotMatch(empty, /could not load/i, 'it is not described as a load failure');
  assert.match(empty, /larger model/i, 'the next step fits an empty reply');
});

test('the vocabulary the app already had still holds, and the catch-all admits it does not know', () => {
  assert.equal(localFailureReason({ status: 429 }), 'hit its limit');
  assert.equal(localFailureReason({ status: 0 }), 'cannot be reached');
  assert.equal(localFailureReason({ status: 404 }), 'is not available');
  assert.equal(localFailureReason({ status: 418 }), 'had an error');
  assert.equal(localFailureReason(undefined), 'had an error');
  assert.match(localFailureNext({ status: 418 }), /try again|pick another model/i, 'even an unknown cause gets a next step');
  assert.match(localFailureLine('', { status: 500 }), /The local model/, 'an unnamed model still gets a true sentence');
});

// A source guard: the page builds this line itself, so a unit test of the module alone would not catch the old sentence
// coming back into app3.js.
test('app3.js asks the module for the line instead of writing the old one inline', () => {
  const src = fs.readFileSync(path.join(ROOT, 'app3.js'), 'utf8');
  assert.match(src, /localFailureLine/, 'app3.js calls localFailureLine');
  assert.doesNotMatch(src, /had an error\. It is the only model available/, 'the old catch-all sentence is gone');
  assert.match(src, /details/i, 'the recorded message sits behind a details toggle');
});
