// What the page says about the local model: which one runs and how big it is, or plainly that it is missing until downloaded.
// Every sentence must be true in every state that produces it: "down" never claims a model is present, "none" never names one.
import test from 'node:test';
import assert from 'node:assert/strict';
import { describeLocalModel, localModelSentence } from '../../packages/tool-runtime/local-model-status.js';

const GB = 1e9;

test('daemon not reachable: state down, no model named', () => {
  const s = describeLocalModel({ reachable: false, models: [] }, '');
  assert.equal(s.state, 'down');
  assert.equal(s.name, '');
});

test('daemon up with no model downloaded: state none, says the model is missing until downloaded', () => {
  const s = describeLocalModel({ reachable: true, models: [] }, '');
  assert.equal(s.state, 'none');
  const ar = localModelSentence('ar', s);
  assert.match(ar, /لا يوجد نموذج محلي/);
  assert.match(ar, /حتى يتم تنزيله/);
  assert.doesNotMatch(ar, /qwen/);
});

test('chosen model present: name and decimal GB size', () => {
  const s = describeLocalModel({ reachable: true, models: [{ name: 'qwen2.5-coder:3b', size: 1.93 * GB }, { name: 'qwen2.5-coder:7b', size: 4.68 * GB }] }, 'qwen2.5-coder:7b');
  assert.equal(s.state, 'ready');
  assert.equal(s.name, 'qwen2.5-coder:7b');
  assert.equal(s.sizeGB, '4.7');
  const ar = localModelSentence('ar', s);
  assert.match(ar, /qwen2\.5-coder:7b/);
  assert.match(ar, /4\.7/);
  assert.match(ar, /جيجا/);
});

test('no model chosen yet: the first downloaded one is shown, never a model that is not on disk', () => {
  const s = describeLocalModel({ reachable: true, models: [{ name: 'qwen2.5-coder:3b', size: 1.93 * GB }] }, '');
  assert.equal(s.state, 'ready');
  assert.equal(s.name, 'qwen2.5-coder:3b');
});

test('chosen model not on disk: state missing names the chosen one and does not claim it runs', () => {
  const s = describeLocalModel({ reachable: true, models: [{ name: 'qwen2.5-coder:3b', size: 1.93 * GB }] }, 'qwen2.5-coder:7b');
  assert.equal(s.state, 'missing');
  assert.equal(s.name, 'qwen2.5-coder:7b');
  const ar = localModelSentence('ar', s);
  assert.match(ar, /غير موجود/);
});

test('garbage input does not throw and never claims a model', () => {
  for (const bad of [null, undefined, {}, { reachable: true }, { reachable: true, models: 'x' }, { reachable: true, models: [null, {}, { name: 5 }] }]) {
    const s = describeLocalModel(/** @type {any} */ (bad), '');
    assert.notEqual(s.state, 'ready');
  }
});

test('english sentences exist for every state', () => {
  for (const st of ['down', 'none', 'ready', 'missing']) {
    const en = localModelSentence('en', { state: st, name: 'm:1b', sizeGB: '1.0' });
    assert.ok(en.length > 10);
  }
});
