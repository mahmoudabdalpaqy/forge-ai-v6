// tests/persistence/retention.test.js
// P8 retention, the rule itself: the line is a size, the way-back copy is never removed, an unreadable copy may go. The plan is a
// pure answer (which copies would go, how much that frees); the deleting and the recording happen in the store layer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planRetention, BACKUP_LIMIT_BYTES } from '../../packages/persistence/retention.js';

const MB = 1024 * 1024;
const b = (id, at, bytes, unreadable) => ({ id, at, bytes, unreadable: !!unreadable });

test('under the line nothing is removed, however many copies there are', () => {
  // 40 copies of 100 KB is 4 MB: a count rule that keeps four would delete 36 of them and free space nobody needed.
  const many = Array.from({ length: 40 }, (_, i) => b('copy-' + i, 1000 + i, 100 * 1024));
  const plan = planRetention(many, { limitBytes: 48 * MB });
  assert.deepEqual(plan.remove, []);
  assert.equal(plan.freed, 0);
  assert.equal(plan.kept.length, 40, 'a small project keeps more copies than a count rule would allow');
});

test('a project over the line loses its oldest copies until it is under, and the way back is kept', () => {
  const list = [b('oldest', 10, 20 * MB), b('way-back', 20, 20 * MB), b('middle', 30, 20 * MB), b('newest', 40, 20 * MB)];
  const plan = planRetention(list, { limitBytes: 48 * MB, protectedIds: ['way-back'] });
  // 80 MB against a 48 MB line: the oldest goes, the way back is skipped, the middle goes, and 40 MB is left.
  assert.deepEqual(plan.remove.map((r) => r.id), ['oldest', 'middle'], 'the oldest copies go first, the way back is skipped');
  assert.equal(plan.freed, 40 * MB);
  assert.ok(plan.kept.includes('way-back'), 'the way-back copy survives the line');
  assert.equal(plan.over, 0, 'the plan brings the store under the line');
});

test('the way back is kept even when keeping it leaves the store over the line', () => {
  // The way back alone is bigger than the line, so even after everything else goes the store is over it. That is the answer the
  // rule gives: keep the way back and say so, rather than delete the one copy that matters to satisfy a number.
  const list = [b('way-back', 10, 50 * MB), b('other', 20, 10 * MB)];
  const plan = planRetention(list, { limitBytes: 40 * MB, protectedIds: ['way-back'] });
  assert.deepEqual(plan.remove.map((r) => r.id), ['other']);
  assert.equal(plan.over, 10 * MB, 'the caller has to be able to say the store is still over the line');
});

test('an unreadable copy may go, and goes before a healthy copy of the same age', () => {
  const list = [b('damaged', 10, 30 * MB, true), b('healthy', 10, 30 * MB), b('newest', 20, 5 * MB)];
  const plan = planRetention(list, { limitBytes: 40 * MB });
  assert.equal(plan.remove[0].id, 'damaged', 'the damaged copy is the first to go');
  assert.equal(plan.remove.length, 1);
});

test('a copy with no readable time is treated as the oldest', () => {
  const list = [b('no-time', undefined, 30 * MB), b('timed', 10, 30 * MB)];
  const plan = planRetention(list, { limitBytes: 40 * MB });
  assert.equal(plan.remove[0].id, 'no-time');
});

test('an empty or malformed list is answered, not thrown at', () => {
  assert.deepEqual(planRetention(null).remove, []);
  assert.deepEqual(planRetention([null, {}, { id: '' }]).remove, []);
  assert.equal(planRetention([]).total, 0);
});

test('the default line is the constant the store uses', () => {
  const plan = planRetention([b('a', 1, BACKUP_LIMIT_BYTES), b('b', 2, 1)]);
  assert.deepEqual(plan.remove.map((r) => r.id), ['a'], 'the default limit is BACKUP_LIMIT_BYTES');
});
