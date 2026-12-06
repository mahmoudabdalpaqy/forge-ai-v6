// What the app may say after the second-opinion reviewer read the files and asked for no changes.
//
// Run 47648982162 is the reason: the reviewer model answered "NO ISSUES FOUND" for a program that never implemented the task
// (an echo server, no SOCKS5 handshake at all) and that crashed on its first connection because `threading` was never
// imported. The app told the user "✓ Specialist review (Ollama · qwen2.5-coder:7b) found no issues." A sentence like that
// reads as a verdict the system verified. Nothing had: the reviewer is a language model reading text, and no check ran the
// program against what was asked. So the line may say what happened, and must not say what did not.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { reviewNoChangeLine } from '../../packages/tool-runtime/review-line.js';

const ROOT = path.resolve(import.meta.dirname, '../..');

test('the review line names the reviewer and says only that it asked for no changes', () => {
  const line = reviewNoChangeLine('Ollama · qwen2.5-coder:7b');
  assert.match(line, /Ollama · qwen2\.5-coder:7b/, 'the reviewer is named');
  assert.match(line, /asked for no changes/i, 'it says what the reviewer did');
  assert.match(line, /not a test|opinion/i, 'and says this is not a check that the program works');
});

test('the review line never reads as a verdict the system did not reach', () => {
  for (const who of ['Ollama · qwen2.5-coder:7b', '', null, undefined, '  ']) {
    const line = reviewNoChangeLine(who);
    assert.doesNotMatch(line, /found no issues/i, `no "found no issues" verdict: ${line}`);
    assert.doesNotMatch(line, /no issues/i, `no "no issues" claim: ${line}`);
    assert.doesNotMatch(line, /verified|all good|everything works/i, `no verification claim: ${line}`);
    assert.doesNotMatch(line, /^\u2713|\u2714/, 'no tick that reads as a passed check');
  }
  assert.match(reviewNoChangeLine(''), /the reviewer model/, 'an unnamed reviewer still gets a true sentence');
});

// The two app files that show this line. A source guard, because the line is written into the page's DOM rather than
// rendered by the module, so a unit test of the module alone would not catch the old copy coming back.
// app2.js and app3.js are classic scripts in the SAME global scope, so a `const` declared in both is a SyntaxError that
// kills the second file outright. The security suite loads them together and caught exactly that on the first attempt at
// this change ("Identifier 'reviewNoChangeLine' has already been declared"); this guard makes the reason explicit.
test('neither app file declares a new global for this line', () => {
  for (const file of ['app2.js', 'app3.js']) {
    const src = fs.readFileSync(path.join(ROOT, file), 'utf8');
    assert.doesNotMatch(src, /(?:^|[\s;])const\s+reviewNoChangeLine\s*=/, `${file} declares no duplicate global`);
    assert.doesNotMatch(src, /(?:^|[\s;])let\s+reviewNoChangeLine\s*=/, `${file} declares no duplicate global`);
  }
});

test('both app files show the shared line, and neither keeps the old verdict', () => {
  for (const file of ['app2.js', 'app3.js']) {
    const src = fs.readFileSync(path.join(ROOT, file), 'utf8');
    assert.doesNotMatch(src, /found no issues/i, `${file} no longer claims a verdict nobody reached`);
    assert.match(src, /reviewNoChangeLine/, `${file} asks the shared helper for the line`);
  }
});
