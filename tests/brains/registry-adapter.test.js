import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { adaptRegistryEntry, PRESERVED_PROPERTIES, PROPERTY_SOURCE } from '../../packages/brains/index.js';

const hash = (t) => createHash('sha256').update(String(t)).digest('hex');
const deps = () => ({ invoke: (call) => ({ ok: true, brain: call.brain }) });

// A registry entry shaped exactly like Forge.brain.registry.get() returns one: { brainId, version, definition, disabled }.
const entry = () => ({
  brainId: 'spec.reviewer',
  version: '1.2.0',
  disabled: false,
  definition: {
    brainType: 'specialist',
    capabilities: ['review', 'read-files'],
    toolRequirements: { required: ['read_file'], optional: [] },
    runtimeRequirements: { target: 'browser' },
    modelRequirements: { requiredCapabilities: ['chat'], fallbackPolicy: 'none' },
    permissionProfile: { files: 'read', network: 'none' },
  },
});
const opts = (over = {}) => ({ hash, deps: deps(), roles: ['reviewer'], memoryIsolation: 'per-brain', lifecycleState: 'ready', ...over });

test('P4 adapter: a live registry entry maps onto a port with every preserved property, modelRequirements becoming modelBinding', () => {
  const e = entry();
  const port = adaptRegistryEntry(e, opts());
  const snap = port.snapshot();
  assert.equal(port.id, 'spec.reviewer');
  assert.equal(port.version, '1.2.0');
  assert.equal(snap.brainType, e.definition.brainType);
  assert.deepEqual(snap.capabilities, e.definition.capabilities);
  assert.deepEqual(snap.toolRequirements, e.definition.toolRequirements);
  assert.deepEqual(snap.runtimeRequirements, e.definition.runtimeRequirements);
  assert.deepEqual(snap.permissionProfile, e.definition.permissionProfile);
  assert.deepEqual(snap.modelBinding, e.definition.modelRequirements);
  // roles live on the port itself (they are how a handoff addresses it), not in the preserved-property snapshot.
  assert.deepEqual([...port.roles], ['reviewer']);
  assert.equal(snap.memoryIsolation, 'per-brain');
  assert.equal(snap.lifecycleState, 'ready');
  for (const p of PRESERVED_PROPERTIES) assert.notEqual(snap[p], undefined, `preserved: ${p}`);
  assert.ok(port.checksum.length >= 32);
});

test('P4 adapter: the checksum follows the mapped definition, so a changed V5 contract changes the port', () => {
  const a = adaptRegistryEntry(entry(), opts());
  const b = adaptRegistryEntry(entry(), opts());
  assert.equal(a.checksum, b.checksum, 'same entry -> same checksum');
  const changed = entry();
  changed.definition.permissionProfile = { files: 'read-write', network: 'none' };
  assert.notEqual(adaptRegistryEntry(changed, opts()).checksum, a.checksum, 'a permission change changes the checksum');
  const otherLifecycle = adaptRegistryEntry(entry(), opts({ lifecycleState: 'paused' }));
  assert.notEqual(otherLifecycle.checksum, a.checksum, 'lifecycle state is part of what is pinned');
});

test('P4 adapter: properties V5 keeps outside the definition are refused rather than guessed', () => {
  for (const key of ['roles', 'memoryIsolation', 'lifecycleState']) {
    const o = opts();
    delete o[key];
    assert.throws(() => adaptRegistryEntry(entry(), o), (err) => err.code === 'E_CONTRACT_INVALID' && new RegExp(key).test(err.message) && /source:/.test(err.message), `${key} must be supplied`);
  }
  assert.throws(() => adaptRegistryEntry(entry(), opts({ roles: [] })), (err) => err.code === 'E_CONTRACT_INVALID');
  assert.throws(() => adaptRegistryEntry(entry(), opts({ lifecycleState: '  ' })), (err) => err.code === 'E_CONTRACT_INVALID');
});

test('P4 adapter: a disabled brain, a missing definition, or a definition missing a V5 field is refused with the property named', () => {
  const disabled = entry();
  disabled.disabled = true;
  assert.throws(() => adaptRegistryEntry(disabled, opts()), (err) => err.code === 'E_CONFLICT' && /disabled/.test(err.message));
  const noDef = entry();
  delete noDef.definition;
  assert.throws(() => adaptRegistryEntry(noDef, opts()), (err) => err.code === 'E_CONTRACT_INVALID' && /no contract definition/.test(err.message));
  for (const field of ['brainType', 'capabilities', 'toolRequirements', 'runtimeRequirements', 'modelRequirements', 'permissionProfile']) {
    const e = entry();
    delete e.definition[field];
    assert.throws(() => adaptRegistryEntry(e, opts()), (err) => err.code === 'E_CONTRACT_INVALID' && new RegExp(field).test(err.message), `missing ${field} refused`);
  }
  assert.equal(PROPERTY_SOURCE.modelBinding, 'definition.modelRequirements');
});

test('P4 adapter: the port produced from a live entry still routes an invocation with its identity and checksum', () => {
  const port = adaptRegistryEntry(entry(), opts());
  const out = port.invoke({ schemaVersion: '1', intent: 'review', runId: 'r1', taskId: 't1' });
  assert.equal(out.ok, true);
  assert.deepEqual(out.brain, { id: 'spec.reviewer', version: '1.2.0', checksum: port.checksum });
});
