// The benchmark used to wait for the app's model select to hold MORE THAN ONE option before it went on. On a runner that
// pulls one model per job, the app correctly lists the one model it has, so the select holds exactly one option, the wait
// never satisfied, and every row failed "the app lists the local models" after three minutes. That is the check being wrong
// about what "the app listed its models" means, not the app failing to list them.
//
// The rule: the list is ready when it is not empty and, when a model is named, that model is in it. Two models is not a
// requirement; one model that is the right one is the normal case on a machine that pulled one model.
import test from 'node:test';
import assert from 'node:assert/strict';
import { modelListReady } from '../../scripts/bench-model-list.mjs';

const OLD_RULE = (values) => Array.isArray(values) && values.length > 1;

test('one model, and it is the model under test, is ready', () => {
  const listed = ['qwen2.5-coder:7b'];
  assert.equal(modelListReady(listed, 'qwen2.5-coder:7b'), true);
  // This is what the benchmark used to require, and why every row timed out: a machine with one model can never satisfy it.
  assert.equal(OLD_RULE(listed), false, 'the old length > 1 rule rejects a one-model machine');
});

test('a list that does not contain the model under test is not ready', () => {
  assert.equal(modelListReady(['qwen2.5-coder:3b'], 'qwen2.5-coder:7b'), false);
  assert.equal(modelListReady(['a', 'b'], 'c'), false);
});

test('an empty or unusable list is never ready', () => {
  assert.equal(modelListReady([], 'qwen2.5-coder:7b'), false);
  assert.equal(modelListReady(null, 'x'), false);
  assert.equal(modelListReady(undefined, 'x'), false);
  assert.equal(modelListReady(['', '   '], 'x'), false);
  assert.equal(modelListReady(['x'], ''), false, 'no model named means no claim that it is listed');
});

test('a named model among several is ready, which is the case the old rule also accepted', () => {
  assert.equal(modelListReady(['a', 'qwen2.5-coder:7b'], 'qwen2.5-coder:7b'), true);
  assert.equal(OLD_RULE(['a', 'qwen2.5-coder:7b']), true);
});
