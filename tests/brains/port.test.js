import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createBrainPort, PRESERVED_PROPERTIES } from '../../packages/brains/index.js';

const hash = (text) => createHash('sha256').update(String(text)).digest('hex');

const definition = () => ({
  id: 'spec.reviewer',
  version: '1.2.0',
  roles: ['reviewer'],
  capabilities: ['review', 'read-files'],
  brainType: 'specialist',
  toolRequirements: { required: ['read_file'], optional: ['list_files'] },
  runtimeRequirements: { target: 'browser' },
  permissionProfile: { files: 'read', network: 'none' },
  modelBinding: { provider: 'local', endpoint: 'http://127.0.0.1:11434', model: 'llama' },
  memoryIsolation: 'per-brain',
  lifecycleState: 'ready',
});

const deps = (over = {}) => ({ invoke: (call) => ({ ok: true, brain: call.brain, intent: call.envelope.intent }), ...over });

test('P4 slice 1: a port carries every preserved property, is frozen, and pins the definition to a checksum', () => {
  const d = definition();
  const port = createBrainPort({ definition: d, deps: deps(), hash });
  assert.equal(Object.isFrozen(port), true);
  const snap = port.snapshot();
  for (const p of PRESERVED_PROPERTIES) {
    assert.deepEqual(snap[p], d[p], `property preserved: ${p}`);
  }
  // Same bytes -> same checksum, and a change anywhere in the definition changes it.
  const again = createBrainPort({ definition: definition(), deps: deps(), hash });
  assert.equal(again.checksum, port.checksum);
  const changed = definition();
  changed.modelBinding = { ...changed.modelBinding, model: 'other' };
  const moved = createBrainPort({ definition: changed, deps: deps(), hash });
  assert.notEqual(moved.checksum, port.checksum);
  // The snapshot is a copy: mutating it cannot reach back into the port.
  snap.capabilities.push('write-files');
  assert.deepEqual(port.snapshot().capabilities, d.capabilities);
  assert.deepEqual([...port.capabilities], d.capabilities);
});

test('P4 slice 1: a port refuses a definition that is missing a property, has no roles, or is not canonical JSON data', () => {
  for (const p of PRESERVED_PROPERTIES) {
    const d = definition();
    delete d[p];
    assert.throws(() => createBrainPort({ definition: d, deps: deps(), hash }), (err) => err.code === 'E_CONTRACT_INVALID' && new RegExp(p).test(err.message), `missing ${p} refused`);
  }
  const noRoles = definition();
  noRoles.roles = [];
  assert.throws(() => createBrainPort({ definition: noRoles, deps: deps(), hash }), (err) => err.code === 'E_CONTRACT_INVALID');
  // A function (or any non-JSON value) cannot be pinned to a checksum, so it is refused instead of hashed meaninglessly.
  const withFn = definition();
  withFn.permissionProfile = { files: 'read', decide: () => true };
  assert.throws(() => createBrainPort({ definition: withFn, deps: deps(), hash }), (err) => err.code === 'E_CONTRACT_INVALID' && /canonical/.test(err.message));
});

test('P4 slice 1: invoke routes the envelope with the brain identity and checksum, and audits it', () => {
  const seen = [];
  const port = createBrainPort({ definition: definition(), deps: deps({ audit: (r) => seen.push(r) }), hash });
  const result = port.invoke({ schemaVersion: '1', intent: 'review', runId: 'r1', taskId: 't1' });
  assert.equal(result.ok, true);
  assert.deepEqual(result.brain, { id: 'spec.reviewer', version: '1.2.0', checksum: port.checksum });
  assert.equal(result.intent, 'review');
  assert.equal(seen.length, 1);
  assert.equal(seen[0].type, 'brain-invoke');
  assert.equal(seen[0].checksum, port.checksum);
  assert.equal(seen[0].intent, 'review');
});

test('P4 slice 1: invoke refuses an envelope without an intent or schema version, and never calls the brain', () => {
  let calls = 0;
  const port = createBrainPort({ definition: definition(), deps: deps({ invoke: () => { calls += 1; return {}; } }), hash });
  assert.throws(() => port.invoke({ schemaVersion: '1' }), (err) => err.code === 'E_CONTRACT_INVALID');
  assert.throws(() => port.invoke({ intent: 'review' }), (err) => err.code === 'E_CONTRACT_INVALID');
  assert.throws(() => port.invoke(null), (err) => err.code === 'E_CONTRACT_INVALID');
  assert.equal(calls, 0);
});
