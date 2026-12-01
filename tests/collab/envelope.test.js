import test from 'node:test';
import assert from 'node:assert/strict';
import { SCHEMA_VERSION, createHandoff, validateEnvelope, scopeWithin } from '../../packages/collab/index.js';

const BRAINS = {
  'core.architect@1.0.0': { checksum: 'aaa', roles: ['architect'], capabilities: ['plan', 'write-plan'] },
  'spec.reviewer@1.2.0': { checksum: 'bbb', roles: ['reviewer'], capabilities: ['review'] },
};
const resolveBrain = (id, version) => BRAINS[`${id}@${version || '1.2.0'}`] || null;
const base = () => ({
  schemaVersion: SCHEMA_VERSION,
  runId: 'run-1',
  taskId: 't1',
  from: { role: 'architect', brainId: 'core.architect', version: '1.0.0', checksum: 'aaa' },
  to: { role: 'reviewer', brainId: 'spec.reviewer', version: '1.2.0' },
  intent: 'review this plan',
  inputs: { refs: ['src/plan.json'], hashes: { 'src/plan.json': 'h1' } },
  constraints: { scopes: ['src/plan.json'], budget: { tokens: 100, refs: 2 } },
  claims: [{ id: 'c1', text: 'the plan is complete' }],
  evidence: [{ kind: 'file', ref: 'src/plan.json' }],
  openQuestions: [],
  requestedAction: 'review',
});
const opts = (over = {}) => ({ resolveBrain, readInputHash: (ref) => (ref === 'src/plan.json' ? 'h1' : null), capabilitiesOf: () => null, ...over });
const codes = (env, o = opts()) => validateEnvelope(env, o).errors.map((e) => e.code);

test('P4 slice 2: a complete envelope validates, and createHandoff fills the schema defaults', () => {
  const env = base();
  assert.deepEqual(validateEnvelope(env, opts()).errors, []);
  const made = createHandoff({ runId: 'r', taskId: 't', from: env.from, to: env.to, intent: 'i', requestedAction: 'review' });
  assert.equal(made.schemaVersion, SCHEMA_VERSION);
  assert.deepEqual([...made.claims], []);
  assert.deepEqual([...made.evidence], []);
  assert.deepEqual(Object.keys(made.inputs.hashes), []);
  assert.equal(Object.isFrozen(made), true);
  // A handoff with no claims and no evidence is still valid: the two are separate and both may be empty.
  assert.deepEqual(validateEnvelope(made, opts()).errors, []);
});

test('P4 slice 2: unknown fields are refused at every level, never ignored', () => {
  const top = { ...base(), extra: 1 };
  assert.deepEqual(codes(top), ['unknown-field']);
  const from = base(); from.from = { ...from.from, nickname: 'x' };
  assert.deepEqual(codes(from), ['unknown-field']);
  const input = base(); input.inputs = { ...input.inputs, bytes: 12 };
  assert.deepEqual(codes(input), ['unknown-field']);
  const claim = base(); claim.claims = [{ id: 'c1', text: 't', proof: 'trust me' }];
  assert.deepEqual(codes(claim), ['unknown-field']);
  const budget = base(); budget.constraints = { ...budget.constraints, budget: { tokens: 1, wallClock: 5 } };
  assert.deepEqual(codes(budget), ['unknown-field']);
});

test('P4 slice 2: schema version and required text fields are enforced', () => {
  const v = { ...base(), schemaVersion: '2' };
  assert.deepEqual(codes(v), ['unsupported-schema-version']);
  const noIntent = base(); delete noIntent.intent;
  assert.deepEqual(codes(noIntent), ['missing-field']);
  const blank = { ...base(), runId: '   ' };
  assert.deepEqual(codes(blank), ['empty-string']);
  const noAction = base(); delete noAction.requestedAction;
  assert.deepEqual(codes(noAction), ['missing-field']);
});

test('P4 slice 2: the sender brain must resolve and its checksum must match the registry', () => {
  const unknown = base(); unknown.from = { ...unknown.from, brainId: 'nobody', checksum: 'x' };
  assert.deepEqual(codes(unknown), ['unknown-brain']);
  const mismatch = base(); mismatch.from = { ...mismatch.from, checksum: 'zzz' };
  assert.deepEqual(codes(mismatch), ['checksum-mismatch']);
  const noChecksum = base(); delete noChecksum.from.checksum;
  assert.deepEqual(codes(noChecksum), ['empty-string']);
});

test('P4 slice 2: the target brain must declare the role it is addressed as', () => {
  const wrongRole = base(); wrongRole.to = { ...wrongRole.to, role: 'architect' };
  assert.deepEqual(codes(wrongRole), ['undeclared-role']);
  const unknown = base(); unknown.to = { role: 'reviewer', brainId: 'nobody' };
  assert.deepEqual(codes(unknown), ['unknown-brain']);
});

test('P4 slice 2: every input ref needs a hash, and a changed input is caught', () => {
  const missing = base(); missing.inputs = { refs: ['src/plan.json', 'src/other.json'], hashes: { 'src/plan.json': 'h1' } };
  assert.deepEqual(codes(missing), ['missing-input-hash']);
  const changed = base(); changed.inputs = { refs: ['src/plan.json'], hashes: { 'src/plan.json': 'stale' } };
  assert.deepEqual(codes(changed), ['input-hash-mismatch']);
  // When the reader cannot hash an input (null), the mismatch is not invented.
  assert.deepEqual(codes(base(), opts({ readInputHash: () => null })), []);
});

test('P4 slice 2: a handoff may not widen scopes or exceed the parent budget', () => {
  const parent = base();
  const child = base();
  child.constraints = { scopes: ['src/deep/file.js'], budget: { tokens: 500, refs: 1 } };
  const found = codes(child, opts({ parent }));
  assert.ok(found.includes('scope-widening'), `expected scope-widening, got ${found.join(',')}`);
  assert.ok(found.includes('budget-exceeded'), `expected budget-exceeded, got ${found.join(',')}`);
  // Inside the parent's dir/** scope and within budget is fine.
  const wideParent = base(); wideParent.constraints = { scopes: ['src/**'], budget: { tokens: 1000 } };
  const inside = base(); inside.constraints = { scopes: ['src/deep/file.js'], budget: { tokens: 10 } };
  assert.deepEqual(validateEnvelope(inside, opts({ parent: wideParent })).errors, []);
});

test('P4 slice 2: evidence must be identifiable, and claims cannot smuggle it', () => {
  const noRef = base(); noRef.evidence = [{ kind: 'file' }];
  assert.deepEqual(codes(noRef), ['evidence-without-ref']);
  const noKind = base(); noKind.evidence = [{ ref: 'src/plan.json' }];
  assert.deepEqual(codes(noKind), ['evidence-without-ref']);
  // A claim with no supporting evidence is legal - that is the point of keeping the two apart.
  const claimOnly = base(); claimOnly.evidence = [];
  assert.deepEqual(validateEnvelope(claimOnly, opts()).errors, []);
});

test('P4 slice 2: the requested action must be a capability the target declares', () => {
  const overreach = { ...base(), requestedAction: 'write-files' };
  assert.deepEqual(codes(overreach), ['action-outside-capabilities']);
  // With no resolved target and no capabilitiesOf, the capability check is not invented (both brains are unknown here,
  // so the only findings are the resolution failures).
  const unresolvable = codes(overreach, opts({ resolveBrain: () => null, capabilitiesOf: () => null }));
  assert.deepEqual(unresolvable, ['unknown-brain', 'unknown-brain']);
  assert.equal(unresolvable.includes('action-outside-capabilities'), false);
});

test('P4 slice 2: scopeWithin is literal-file or dir/** containment, nothing else', () => {
  assert.equal(scopeWithin('src/a.js', 'src/a.js'), true);
  assert.equal(scopeWithin('src/a.js', 'src/b.js'), false);
  assert.equal(scopeWithin('src/**', 'src/a.js'), true);
  assert.equal(scopeWithin('src/**', 'src/deep/a.js'), true);
  assert.equal(scopeWithin('src/**', 'src'), true);
  assert.equal(scopeWithin('src/**', 'lib/a.js'), false);
  assert.equal(scopeWithin('src/**', 'srcX/a.js'), false, 'prefix is a path segment, not a string prefix');
});
