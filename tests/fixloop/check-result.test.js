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

test('fixloop: a check that states what a passing program must do carries that statement, and the array form carries none', () => {
  // Runs #24-#26: the model repaired the line the error named and left the program unable to do the job. A check knows what a
  // passing program has to do; if it says so, the proposer can say so. A check that says nothing must not get requirements
  // invented for it.
  const said = checkResultFromV5({ errors: ['ERROR the tunnel closed'], must: ['read the CONNECT request', 'relay both directions'] });
  assert.equal(said.state, 'fail', 'the errors are still judged the same way');
  assert.equal(said.failures.length, 1);
  assert.deepEqual(said.must, ['read the CONNECT request', 'relay both directions'], 'the statement travels with the result');
  assert.equal(checkResultFromV5(['ERROR boom']).must, undefined, 'the plain array form invents nothing');
  assert.equal(checkResultFromV5({ errors: ['ERROR boom'], must: 'relay' }).must, undefined, 'a statement that is not a list is dropped');
  assert.deepEqual(checkResultFromV5({ errors: ['ERROR boom'], must: ['ok', '', 7] }).must, ['ok'], 'only non-empty strings are kept');
  assert.equal(checkResultFromV5({ must: ['x'] }).state, 'inconclusive', 'a statement with no errors list is not a pass');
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
