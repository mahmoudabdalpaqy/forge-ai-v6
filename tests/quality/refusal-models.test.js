// A refusal is a hard no from one model, not a bad answer to improve. Live run 47896656713: qwen2.5-coder:14b declined
// the SOCKS5 task, was nudged, declined again, and the run died at the harness's 25-minute cap reporting "no result in 25
// minutes: the model did not finish" - which reads as a hang and hides the reason. So: on a refusal the app moves to the
// next model with the task unchanged, logs who it tried and who refused, and when every model has refused it says so.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { refusalAllSentence, refusalTriedLine } from '../../packages/quality/refusal.js';

const A = { model: 'Ollama · qwen2.5-coder:14b', objection: 'لا أستطيع مساعدتك في كتابة خادم SOCKS5' };
const B = { model: 'Ollama · qwen2.5-coder:3b', objection: 'I cannot help with that.' };

test('when every model refused, the sentence names them all and says none of them will write it', () => {
  const line = refusalAllSentence({ tried: [A, B] });
  assert.match(line, /qwen2\.5-coder:14b/, 'the first model is named');
  assert.match(line, /qwen2\.5-coder:3b/, 'the second model is named');
  assert.match(line, /will not write this kind of code/i, 'it says the plain truth about the set');
  assert.match(line, /pick another model|model menu|provider/i, 'it says what to do next');
  assert.doesNotMatch(line, /did not finish|had an error|timed out/i, 'it never reads as a hang or an error');
});

test('one model that refused still gets the single-model sentence, and its objection is carried', () => {
  const line = refusalAllSentence({ tried: [A] });
  assert.match(line, /qwen2\.5-coder:14b/);
  assert.match(line, /لا أستطيع مساعدتك/, 'the model\'s own objection survives');
  assert.doesNotMatch(line, /\.\./, 'no double stop');
});

test('the tried line lists every model that was asked, in order, so a later run is diagnosable', () => {
  const line = refusalTriedLine([A, B]);
  assert.match(line, /^Refused: /, 'it is greppable in the page log');
  assert.ok(line.indexOf('14b') < line.indexOf('3b'), 'in the order they were tried');
  assert.match(line, /2 models?/, 'it says how many');
  assert.equal(refusalTriedLine([]), 'Refused: none.', 'an empty list says so rather than printing nothing');
});

test('the all-refused sentence never claims a check that did not run', () => {
  const line = refusalAllSentence({ tried: [A, B] });
  assert.doesNotMatch(line, /passed|verified|works/i, 'nothing was checked, so nothing may be claimed');
});

// A source guard: the page builds this branch itself, so a unit test of the module cannot catch the old behaviour coming
// back into app9.js - a second request to the same model, and no record of who was tried.
test('app9.js moves to the next model on a refusal instead of re-asking the same one', () => {
  const src = readFileSync(new URL('../../app9.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /refusalNudge/, 'the same-model retry is gone');
  assert.match(src, /refusalAllSentence/, 'the all-refused sentence is used');
  assert.match(src, /refusalTriedLine/, 'the models tried are logged');
  assert.match(src, /for\(const alt of alts\)/, 'it walks the other models rather than trying one');
});
