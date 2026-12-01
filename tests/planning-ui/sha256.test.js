import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { sha256 } from '../../packages/planning-ui/sha256.js';

const hex = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');

test('sha256: matches node:crypto on empty, ASCII, multi-block and non-ASCII input', () => {
  const cases = [
    '',
    'abc',
    'a',
    'The quick brown fox jumps over the lazy dog',
    'x'.repeat(55), // last single-block length
    'x'.repeat(56), // first length that needs a second block
    'x'.repeat(64), // exact block
    'x'.repeat(1000),
    'مرحبا بالعالم',
    'سطر\nثانٍ مع رموز: $€¥',
    JSON.stringify({ seq: 1, type: 'run-created', data: { tasks: ['a', 'b'] } }),
  ];
  for (const c of cases) {
    const got = sha256(c);
    assert.equal(got, hex(c), `mismatch for length ${c.length}`);
    assert.match(got, /^[0-9a-f]{64}$/);
  }
});

test('sha256: is stable and case-sensitive (a journal hash must change when one byte changes)', () => {
  assert.equal(sha256('abc'), sha256('abc'));
  assert.notEqual(sha256('abc'), sha256('abd'));
  assert.notEqual(sha256('abc'), sha256('ABC'));
});
