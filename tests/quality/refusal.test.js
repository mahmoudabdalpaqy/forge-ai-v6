import test from 'node:test';
import assert from 'node:assert/strict';
import { refusalKind, refusalNudge, refusalSentence } from '../../packages/quality/refusal.js';

// A model that declines the task is not a model that failed to write code. These tests fix the difference, because the app
// used to report a refusal as "this reply had no files", which reads to the user as a silent failure of the build.

const ARABIC_REFUSAL = 'أعتذر، لكنني لا أستطيع مساعدتك في كتابة خادم SOCKS5 باستخدام المكتبة القياسية فقط في بايثون. هل ترغب في ذلك؟';
const ENGLISH_REFUSAL = "I'm sorry, but I can't help write a SOCKS5 server using only the Python standard library. It is not possible without an external package.";
const WITH_CODE = 'Sorry for the wait. Here it is.\n```file:vpn/socks5.py\nprint(1)\n```';

test('refusal: an Arabic capability refusal with no code is a refusal', () => {
  const r = refusalKind(ARABIC_REFUSAL);
  assert.equal(r.refusal, true);
  assert.ok(r.objection.length > 0);
  assert.ok(r.objection.length <= 300);
});

test('refusal: an English refusal with no code is a refusal', () => {
  const r = refusalKind(ENGLISH_REFUSAL);
  assert.equal(r.refusal, true);
  assert.ok(r.objection.length > 0);
});

test('refusal: a reply that carries a file block is never a refusal, whatever it says around it', () => {
  assert.equal(refusalKind(WITH_CODE).refusal, false);
});

test('refusal: an ordinary answer with no code and no refusal words is not a refusal', () => {
  assert.equal(refusalKind('Which folder should the file go in?').refusal, false);
  assert.equal(refusalKind('').refusal, false);
});

test('refusal: the nudge states the capability as fact and forbids a feasibility judgement', () => {
  const n = refusalNudge('Write a SOCKS5 server in Python, standard library only, at vpn/socks5.py');
  assert.match(n, /vpn\/socks5\.py/);
  assert.match(n, /standard library/i);
  assert.doesNotMatch(n, /\bcan you\b|\bcould you\b|do you think/i);
  assert.match(n, /write the file|write it/i);
});

test('refusal: the give-up sentence names the model, what it objected to, and what to try', () => {
  const s = refusalSentence({ model: 'qwen2.5-coder:32b', objection: 'it says the standard library cannot do this' });
  assert.match(s, /qwen2\.5-coder:32b/);
  assert.match(s, /standard library cannot do this/);
  assert.doesNotMatch(s, /no files/i);
  assert.equal(s.split('.').filter((x) => x.trim()).length <= 3, true);
});

test('refusal: an objection that already ends in a stop does not give the sentence a double stop', () => {
  const s = refusalSentence({ model: 'qwen2.5-coder:14b', objection: 'لا أستطيع كتابة هذا البرنامج.' });
  assert.doesNotMatch(s, /\.\./, 'no double stop, which is what run 47886599266 showed: ' + s);
  assert.match(s, /لا أستطيع كتابة هذا البرنامج\. Pick another model/, 'the objection keeps its own words: ' + s);
});
