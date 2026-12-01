import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as S from '../../packages/planning/spec.js';

const sha = (t) => createHash('sha256').update(t).digest('hex');
const base = () => {
  let s = S.createSpec({ id: 'sp1', title: 'Shop' });
  s = S.addRequirement(s, { id: 'R1', text: 'Users can pay', priority: 'must' });
  s = S.addRequirement(s, { id: 'R2', text: 'Dark mode' });
  return s;
};

test('requirements validate and never mutate the input spec', () => {
  const s0 = S.createSpec({ id: 's', title: 't' });
  const s1 = S.addRequirement(s0, { id: 'R1', text: ' x ', priority: 'could' });
  assert.equal(s0.requirements.length, 0);
  assert.equal(s1.requirements[0].text, 'x');
  assert.throws(() => S.addRequirement(s1, { id: 'R1', text: 'dup' }), (e) => e.code === 'E_CONFLICT');
  assert.throws(() => S.addRequirement(s1, { id: 'R9', text: '  ' }), (e) => e.code === 'E_CONTRACT_INVALID');
  assert.throws(() => S.addRequirement(s1, { id: 'R9', text: 'x', priority: 'urgent' }), (e) => e.code === 'E_CONTRACT_INVALID');
});

test('assumptions register: open -> confirmed/rejected exactly once, with who resolved it', () => {
  let s = S.addAssumption(base(), { id: 'A1', text: 'Stripe is allowed', requirementIds: ['R1'] });
  assert.throws(() => S.addAssumption(s, { id: 'A2', text: 'x', requirementIds: ['NOPE'] }), (e) => e.code === 'E_NOT_FOUND');
  assert.throws(() => S.resolveAssumption(s, 'A1', 'confirmed', {}), (e) => e.code === 'E_CONTRACT_INVALID');
  s = S.resolveAssumption(s, 'A1', 'confirmed', { by: 'user', note: 'yes' });
  assert.equal(s.assumptions[0].status, 'confirmed');
  assert.throws(() => S.resolveAssumption(s, 'A1', 'rejected', { by: 'user' }), (e) => e.code === 'E_CONFLICT');
});

test('clarification workflow blocks readiness until answered', () => {
  let s = S.askClarification(base(), { id: 'C1', question: 'Which currencies?', blocks: ['R1'] });
  assert.deepEqual(S.readiness(s), { ready: false, blockers: ['clarification C1 blocks R1'] });
  s = S.answerClarification(s, 'C1', 'USD and EUR');
  assert.equal(S.readiness(s).ready, true);
  assert.throws(() => S.answerClarification(s, 'C1', 'again'), (e) => e.code === 'E_CONFLICT');
});

test('readiness: unconfirmed assumption under a must requirement blocks; rejected-but-used blocks; empty spec blocks', () => {
  assert.deepEqual(S.readiness(S.createSpec({ id: 's', title: 't' })).blockers, ['no requirements']);
  let s = S.addAssumption(base(), { id: 'A1', text: 'x', requirementIds: ['R1'] });
  assert.match(S.readiness(s).blockers[0], /unconfirmed.*must-requirement R1/);
  s = S.addAssumption(s, { id: 'A2', text: 'minor', requirementIds: ['R2'] });
  assert.equal(S.readiness(s).blockers.length, 1, 'open assumption under a should-requirement does not block');
  s = S.resolveAssumption(s, 'A1', 'rejected', { by: 'user' });
  assert.match(S.readiness(s).blockers[0], /rejected but requirement R1 still depends/);
});

test('ADR workflow: supersede marks the old record superseded', () => {
  let s = S.recordAdr(base(), { id: 'ADR1', title: 'DB', decision: 'SQLite' });
  s = S.recordAdr(s, { id: 'ADR2', title: 'DB again', decision: 'IndexedDB', supersedes: 'ADR1' });
  assert.deepEqual(s.adrs.map((a) => [a.id, a.status]), [['ADR1', 'superseded'], ['ADR2', 'accepted']]);
  assert.throws(() => S.recordAdr(s, { id: 'ADR3', title: 't', decision: 'd', supersedes: 'ADR9' }), (e) => e.code === 'E_NOT_FOUND');
});

test('versions are immutable snapshots chained by supersedes; no-op commit refused; diff works', () => {
  let s = S.commitVersion(base(), { hash: sha, note: 'first' });
  assert.equal(s.versions[0].version, 1); assert.equal(s.versions[0].supersedes, null);
  assert.throws(() => S.commitVersion(s, { hash: sha }), (e) => e.code === 'E_CONFLICT');
  s = S.addRequirement(s, { id: 'R3', text: 'Refunds', priority: 'should' });
  s = { ...s, requirements: s.requirements.map((r) => (r.id === 'R2' ? { ...r, text: 'Dark and light mode' } : r)) };
  s = S.commitVersion(s, { hash: sha, note: 'second' });
  assert.equal(s.versions[1].supersedes, 1);
  assert.equal(s.versions[0].content.requirements.length, 2, 'version 1 is untouched by later edits');
  assert.ok(Object.isFrozen(s.versions[0]));
  assert.deepEqual(S.diffVersions(s, 1, 2), { added: ['R3'], removed: [], changed: ['R2'] });
});

test('plan versions chain against a spec version; identical plan refused', () => {
  let p = S.addPlanVersion([], { planId: 'p1', specVersion: 1 });
  p = S.addPlanVersion(p, { planId: 'p2', specVersion: 2 });
  assert.deepEqual(p.map((x) => [x.version, x.supersedes, x.specVersion]), [[1, null, 1], [2, 1, 2]]);
  assert.throws(() => S.addPlanVersion(p, { planId: 'p2', specVersion: 2 }), (e) => e.code === 'E_CONFLICT');
});
