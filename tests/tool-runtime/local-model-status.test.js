// What the page says about the local model: which one runs and how big it is, or plainly that it is missing until downloaded.
// Every sentence must be true in every state that produces it: "down" never claims a model is present, "none" never names one.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describeLocalModel, localModelSentence, isLightModel, pickDefaultModel, defaultModelNote, BYTES_PER_GB } from '../../packages/tool-runtime/local-model-status.js';

const GB = 1e9;

test('the size is decimal gigabytes, the unit Ollama itself shows, not binary', () => {
  assert.equal(BYTES_PER_GB, 1e9);
  const one = describeLocalModel({ reachable: true, models: [{ name: 'a', size: 1e9 }] }, 'a');
  assert.equal(one.sizeGB, '1.0', '1 GB is 10^9 bytes');
  const binary = describeLocalModel({ reachable: true, models: [{ name: 'b', size: 1024 ** 3 }] }, 'b');
  assert.equal(binary.sizeGB, '1.1', '2^30 bytes is 1.1 decimal GB; a binary calculation would print 1.0');
  const sentence = localModelSentence('ar', one);
  assert.match(sentence, /جيجابايت/);
  assert.doesNotMatch(sentence, /GB/);
});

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

test('the light model is named as light, and its sentence carries the Arabic warning', () => {
  assert.equal(isLightModel('qwen2.5-coder:3b'), true);
  assert.equal(isLightModel('qwen2.5:3b'), true);
  assert.equal(isLightModel('qwen2.5-coder:7b'), false);
  assert.equal(isLightModel(''), false);
  const light = describeLocalModel({ reachable: true, models: [{ name: 'qwen2.5-coder:3b', size: 1929912139 }] }, 'qwen2.5-coder:3b');
  assert.equal(light.light, true);
  const ar = localModelSentence('ar', light);
  assert.match(ar, /جيجابايت/);
  assert.match(ar, /عربيته أضعف/);
  const big = describeLocalModel({ reachable: true, models: [{ name: 'qwen2.5-coder:7b', size: 4683087074 }] }, 'qwen2.5-coder:7b');
  assert.equal(big.light, false);
  assert.doesNotMatch(localModelSentence('ar', big), /أضعف/);
});

test('the default local model follows the RAM the machine reports, and an unknown number means the light one', () => {
  assert.equal(pickDefaultModel(8), 'qwen2.5-coder:3b');
  assert.equal(pickDefaultModel(4), 'qwen2.5-coder:3b');
  assert.equal(pickDefaultModel(12), 'qwen2.5-coder:3b');
  assert.equal(pickDefaultModel(16), 'qwen2.5-coder:7b');
  assert.equal(pickDefaultModel(undefined), 'qwen2.5-coder:3b');
  assert.equal(pickDefaultModel('nonsense'), 'qwen2.5-coder:3b');
  const note = defaultModelNote('ar', 8);
  assert.match(note, /8 جيجابايت/);
  assert.match(note, /النموذج الخفيف/);
  assert.match(note, /دقيقة ونصف/);
  assert.equal(defaultModelNote('ar', 16), '');
});

test('the app starts a small machine on the light model, and says so on the line', () => {
  const src = fs.readFileSync(new URL('../../app.js', import.meta.url), 'utf8');
  assert.match(src, /_ramGB>12\?'qwen2\.5-coder:7b':'qwen2\.5-coder:3b'/);
  assert.match(src, /noteFn\(lang,_ramGB\)/);
  assert.match(src, /typeof T\.pickDefaultModel==='function'/);
});
