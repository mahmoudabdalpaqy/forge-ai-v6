// P7 slice 6 r1: the plain-words layer, so user-facing copy cannot turn a capability gap or a redirect into
// "the daemon is not running". Each code has one sentence and one category, and the categories that mean "nothing
// answered" (daemon) are disjoint from the ones that mean "this runtime refused" and "the model cannot do it".
import test from 'node:test';
import assert from 'node:assert/strict';
import { ALL_CODES, CODES } from '../../packages/model/contract.js';
import { explainCode, explainAttempt, EXPLANATIONS, COPY_CATEGORIES } from '../../packages/model/explain.js';

const DAEMON_WORDS = /not running|isn't running|no daemon|nothing is listening/i;

test('explain: every code in the contract table has exactly one explanation, and the table has no extras', () => {
  for (const code of ALL_CODES) {
    const e = explainCode(code);
    assert.ok(e, `${code} has no explanation`);
    assert.equal(typeof e.text, 'string');
    assert.ok(e.text.trim().length > 0, `${code} has an empty sentence`);
    assert.ok(COPY_CATEGORIES.includes(e.category), `${code} has an unknown category ${e.category}`);
  }
  assert.deepEqual(Object.keys(EXPLANATIONS).sort(), [...ALL_CODES].sort(), 'no explanation exists for a code the table does not hold');
});

test('explain: a capability gap is a property of the model, never a network failure', () => {
  const e = explainCode('E_CAPABILITY_REQUIRED');
  assert.equal(e.category, 'capability');
  assert.match(e.text, /model/i);
  assert.doesNotMatch(e.text, DAEMON_WORDS, 'a capability gap must not read as a daemon that is not running');
  assert.notEqual(explainCode('E_CAPABILITY_UNVERIFIED').category, 'daemon');
});

test('explain: a redirect is this runtime refusing, not a network failure and not a daemon that is absent', () => {
  const e = explainCode('E_REDIRECT');
  assert.equal(e.category, 'refused');
  assert.match(e.text, /redirect/i);
  assert.match(e.text, /refus/i);
  assert.doesNotMatch(e.text, DAEMON_WORDS);
});

test('explain: only the four local unavailable codes read as the daemon side, and CORS says the daemon may be running', () => {
  const daemon = ALL_CODES.filter((c) => explainCode(c).category === 'daemon');
  const localUnavailable = CODES.unavailable.filter((c) => c !== 'E_ONLINE_UNAVAILABLE');
  assert.deepEqual(daemon.sort(), [...localUnavailable].sort());
  assert.equal(explainCode('E_ONLINE_UNAVAILABLE').category, 'online', 'an online failure is not a local daemon problem');
  assert.match(explainCode('E_CORS').text, /may be running/i, 'CORS is a page-side block, not proof the daemon is down');
  assert.equal(explainCode('E_STREAM_TIMEOUT').category, 'daemon');
});

test('explain: an attempt keeps its code, gains a category, and an unknown code borrows no cause', () => {
  const a = explainAttempt({ kind: 'ollama', step: 'discover', code: 'E_REDIRECT', state: 'refused' });
  assert.equal(a.code, 'E_REDIRECT');
  assert.equal(a.category, 'refused');
  assert.match(a.text, /redirect/i);
  const unknown = explainAttempt({ kind: 'ollama', step: 'chat', code: 'E_NOT_IN_THE_TABLE', state: 'refused' });
  assert.equal(unknown.category, 'unknown');
  assert.doesNotMatch(unknown.text, /daemon|redirect|capabilit/i, 'an unknown code must not be described as any known cause');
  assert.equal(explainCode('E_NOT_IN_THE_TABLE'), null);
  assert.equal(explainCode(''), null);
  assert.equal(explainCode(null), null);
  // A prototype key is not a code: the lookup must not read Object.prototype.
  assert.equal(explainCode('constructor'), null);
});
