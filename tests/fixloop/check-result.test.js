// P7 post-10, idea 2, slice 3: the app's own check becomes a CheckResult, and every shape it can return is judged, not guessed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkResultFromV5, V5_CHECK_ID, V5_CHECK_KIND } from '../../packages/fixloop/check-result.js';

test('fixloop: the app\'s own check becomes a CheckResult, and a null check is never a pass', () => {
  const none = checkResultFromV5(null);
  assert.equal(none.state, 'not-run', 'the app cannot check this project: nothing to measure');
  assert.equal(none.cause, 'no-command-detected');
  assert.equal(none.id, V5_CHECK_ID);
  assert.equal(none.kind, V5_CHECK_KIND);
  // A pass comes from the judge, on one executed unit: the project ran and there were no errors.
  const passed = checkResultFromV5([]);
  assert.equal(passed.state, 'pass');
  assert.equal(passed.counts.total, 1);
  assert.equal(passed.counts.passed, 1);
  const failed = checkResultFromV5(['ERROR boom (line 3)', 'ERROR second']);
  assert.equal(failed.state, 'fail');
  assert.equal(failed.failures.length, 2);
  assert.equal(failed.failures[0].message, 'ERROR boom (line 3)');
  assert.equal(failed.counts.failed, 2);
});

test('fixloop: an all-empty Python output is inconclusive, not a pass and not a failure', () => {
  // The Python path returns the whole output on failure, so a silent failure arrives as [''] - nothing to fix, nothing proven.
  for (const returned of [[''], ['   '], ['', '  ']]) {
    const r = checkResultFromV5(returned);
    assert.equal(r.state, 'inconclusive', JSON.stringify(returned));
    assert.equal(r.failures, undefined);
  }
  // One real line among empty ones is still a failure, and the empty ones are not counted as units.
  const mixed = checkResultFromV5(['', 'Traceback: boom', '']);
  assert.equal(mixed.state, 'fail');
  assert.equal(mixed.failures.length, 1);
});

test('fixloop: a non-string entry is dropped and the rest of the lines are judged', () => {
  // The app builds these lines from console.error and window errors; a number in the list is a producer bug, not a verdict.
  const mixed = checkResultFromV5(['ERROR a', 42]);
  assert.equal(mixed.state, 'fail', 'the real error line is still a failure to fix');
  assert.equal(mixed.failures.length, 1);
  assert.equal(mixed.failures[0].message, 'ERROR a');
  const objects = checkResultFromV5(['ERROR a', { message: 'x' }, null, 'ERROR b']);
  assert.equal(objects.state, 'fail');
  assert.deepEqual(objects.failures.map((f) => f.message), ['ERROR a', 'ERROR b']);
});

test('fixloop: a check that returns something unexpected is inconclusive, not a pass', () => {
  for (const returned of ['ERROR x', 0, {}, [1, 2], [null], [{ message: 'x' }], true]) {
    const r = checkResultFromV5(returned);
    assert.equal(r.state, 'inconclusive', JSON.stringify(returned));
  }
  assert.equal(checkResultFromV5(undefined).state, 'not-run', 'undefined is "it never answered", not a pass');
});
