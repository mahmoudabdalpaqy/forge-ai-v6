import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as S from '../../packages/planning/spec.js';
import { canonical } from '../../packages/planning/journal.js';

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
  const sp = { versions: [{ version: 1 }, { version: 2 }] };
  let p = S.addPlanVersion([], { planId: 'p1', specVersion: 1 }, sp);
  p = S.addPlanVersion(p, { planId: 'p2', specVersion: 2 }, sp);
  assert.deepEqual(p.map((x) => [x.version, x.supersedes, x.specVersion]), [[1, null, 1], [2, 1, 2]]);
  assert.throws(() => S.addPlanVersion(p, { planId: 'p2', specVersion: 2 }, sp), (e) => e.code === 'E_CONFLICT');
  // review: a plan version must reference a spec version that exists
  assert.throws(() => S.addPlanVersion([], { planId: 'p9', specVersion: 99 }, sp), (e) => e.code === 'E_NOT_FOUND');
  assert.throws(() => S.addPlanVersion([], { planId: 'p9', specVersion: 1 }), (e) => e.code === 'E_CONTRACT_INVALID');
  // review: same plan, NEW spec version is a new plan version (linkage kept), not a refusal
  const p3 = S.addPlanVersion(p, { planId: 'p2', specVersion: 1 }, sp);
  assert.equal(p3.length, 3);
  assert.equal(p3[2].specVersion, 1);
  assert.ok(Object.isFrozen(p3) && Object.isFrozen(p3[2]));
});

test('review: immutability is copy semantics - mutating one spec (or a nested requirement) never changes another', () => {
  let a = S.createSpec({ id: 's', title: 't' });
  a = S.addRequirement(a, { id: 'R1', text: 'first', priority: 'must' });
  const older = a;
  const newer = S.addRequirement(a, { id: 'R2', text: 'second' });
  older.requirements[0].text = 'MUTATED';
  assert.equal(newer.requirements[0].text, 'first', 'the newer spec does not share the older nested object');
  newer.requirements[1].text = 'ALSO MUTATED';
  assert.equal(a.requirements.length, 1, 'the older spec did not gain the newer requirement');
  const assumptions = S.addAssumption(newer, { id: 'A1', text: 'assume', requirementIds: ['R1'] });
  assumptions.assumptions[0].text = 'CHANGED';
  assert.equal(newer.assumptions.length, 0);
});

test('review: committed versions are deep-frozen and their content hash still describes them', () => {
  let s = S.createSpec({ id: 's', title: 't' });
  s = S.addRequirement(s, { id: 'R1', text: 'first', priority: 'must' });
  s = S.commitVersion(s, { hash: sha });
  assert.ok(Object.isFrozen(s.versions), 'versions array frozen');
  assert.ok(Object.isFrozen(s.versions[0].content.requirements[0]), 'committed requirement frozen');
  assert.throws(() => { s.versions[0].content.requirements[0].text = 'TAMPERED'; }, TypeError);
  assert.throws(() => { s.versions.push({ fake: true }); }, TypeError);
  assert.equal(s.versions[0].contentHash, sha(canonical((({ versions, ...rest }) => rest)(s))));
  assert.throws(() => S.commitVersion(s, { hash: sha }), (e) => e.code === 'E_CONFLICT', 'no-op commit refused');
});

test('review: a blank "by" is refused and an already superseded ADR cannot be superseded twice', () => {
  let s = S.createSpec({ id: 's', title: 't' });
  s = S.addRequirement(s, { id: 'R1', text: 'x', priority: 'must' });
  s = S.addAssumption(s, { id: 'A1', text: 'a' });
  assert.throws(() => S.resolveAssumption(s, 'A1', 'confirmed', { by: '   ' }), (e) => e.code === 'E_CONTRACT_INVALID');
  s = S.recordAdr(s, { id: 'D1', title: 'T', decision: 'D' });
  s = S.recordAdr(s, { id: 'D2', title: 'T2', decision: 'D2', supersedes: 'D1' });
  assert.throws(() => S.recordAdr(s, { id: 'D3', title: 'T3', decision: 'D3', supersedes: 'D1' }), (e) => e.code === 'E_CONFLICT');
  assert.equal(s.adrs.filter((d) => d.status === 'accepted').length, 1, 'exactly one accepted ADR per chain');
});

test('review: requirements can be updated and removed, so diffVersions "changed" is reachable', () => {
  let s = S.createSpec({ id: 's', title: 't' });
  s = S.addRequirement(s, { id: 'R1', text: 'first', priority: 'must' });
  s = S.commitVersion(s, { hash: sha });
  s = S.updateRequirement(s, 'R1', { text: 'first, revised' });
  s = S.commitVersion(s, { hash: sha });
  assert.deepEqual(S.diffVersions(s, 1, 2), { added: [], removed: [], changed: ['R1'] });
  assert.throws(() => S.updateRequirement(s, 'R1', { priority: 'urgent' }), (e) => e.code === 'E_CONTRACT_INVALID');
  s = S.addAssumption(s, { id: 'A1', text: 'a', requirementIds: ['R1'] });
  assert.throws(() => S.removeRequirement(s, 'R1'), (e) => e.code === 'E_CONFLICT', 'a referenced requirement cannot be removed');
  s = S.addRequirement(s, { id: 'R2', text: 'second' });
  s = S.removeRequirement(s, 'R2');
  assert.equal(s.requirements.length, 1);
});
