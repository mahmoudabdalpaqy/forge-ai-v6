// Regression coverage for the lint gate's path handling (reviewer B1):
// arbitrary folder names and Windows-style paths must produce the same keys.
import test from 'node:test';
import assert from 'node:assert/strict';
import { relKey, findingKey } from '../../scripts/lint-lib.mjs';

test('relKey: POSIX absolute path in a forge-ai folder', () => {
  assert.equal(relKey('/home/u/forge-ai/app.js', '/home/u/forge-ai'), 'app.js');
});
test('relKey: arbitrary folder name (NOT forge-ai)', () => {
  assert.equal(relKey('/tmp/forge-ai-test/app.js', '/tmp/forge-ai-test'), 'app.js');
  assert.equal(relKey('/home/u/Downloads/anything/app2.js', '/home/u/Downloads/anything'), 'app2.js');
});
test('relKey: Windows absolute path with backslashes', () => {
  assert.equal(relKey('C:\\Users\\m\\Downloads\\forge-ai\\app.js', 'C:\\Users\\m\\Downloads\\forge-ai'), 'app.js');
});
test('relKey: Windows cwd, forward-slash file path (ESLint mixed output)', () => {
  assert.equal(relKey('C:/Users/m/forge-ai/core/forge-bus.js', 'C:\\Users\\m\\forge-ai'), 'core/forge-bus.js');
});
test('findingKey: stable, forward-slashed, first line only', () => {
  assert.equal(findingKey('app.js', 48, 174, 'no-undef', "'runPy' is not defined.\nextra"), "app.js:48:174: no-undef: 'runPy' is not defined.");
});
