// P4 slice 7: the brains package is wired to the LIVE V5 registry, and each port's checksum is stored so a definition
// change is visible. These tests run the shipped app path (every script index.html loads), not a fixture.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createForgeRuntime } from '../helpers/fixtures.js';

test('P4 slice 7: every brain in the live registry gets a port, with a stored checksum', () => {
  const rt = createForgeRuntime();
  try {
    const F = rt.ctx.Forge;
    // The app ships the reference brains but registers them when the user asks, so the test does the same thing.
    assert.equal(F.brainsPorts.status().status, 'empty', 'an empty registry is reported as empty, not as ok');
    const seeded = F.brain.reference.registerAll({ skipPersist: true });
    assert.ok(seeded.registered.length >= 5, 'the reference brains register');
    const st = F.brainsPorts.sync();
    assert.equal(st.status, 'ok', `brains wiring must be live: ${st.reason}`);
    const registered = F.brain.registry.list();
    assert.ok(registered.length >= 5, 'the reference brains are registered');
    assert.equal(st.ports, registered.length, 'one port per registry entry');
    const checksums = F.brainsPorts.checksums();
    for (const entry of registered) {
      const key = `${entry.brainId}@${entry.version}`;
      const port = F.brainsPorts.get(entry.brainId, entry.version);
      assert.ok(port, `a port exists for ${key}`);
      assert.match(port.checksum, /^[0-9a-f]{64}$/, 'the checksum is a sha256 over the canonical definition');
      assert.equal(checksums[key], port.checksum, `the checksum for ${key} is stored`);
      // The preserved properties survive the trip from the V5 definition into the port.
      const snap = port.snapshot();
      for (const prop of ['brainType', 'capabilities', 'toolRequirements', 'runtimeRequirements', 'permissionProfile', 'modelBinding', 'memoryIsolation', 'lifecycleState']) {
        assert.notEqual(snap[prop], undefined, `${key} kept ${prop}`);
      }
    }
  } finally { rt.destroy(); }
});

test('P4 slice 7: a port refuses to be invoked without an envelope, and invocation is not wired to a model', () => {
  const rt = createForgeRuntime();
  try {
    const F = rt.ctx.Forge;
    F.brain.reference.registerAll({ skipPersist: true });
    F.brainsPorts.sync();
    const port = F.brainsPorts.get('core.architect');
    assert.throws(() => port.invoke({}), (err) => err.code === 'E_CONTRACT_INVALID');
    assert.throws(() => port.invoke({ schemaVersion: '1', intent: 'review' }), /not wired to a model gateway/);
  } finally { rt.destroy(); }
});

test('P4 slice 7: a stored checksum that no longer matches is reported as drift and corrected', () => {
  const rt = createForgeRuntime();
  try {
    const F = rt.ctx.Forge;
    F.brain.reference.registerAll({ skipPersist: true });
    F.brainsPorts.sync();
    const key = 'core.architect@1.0.0';
    const before = F.brainsPorts.checksums();
    assert.ok(before[key], 'a checksum was stored on load');
    before[key] = 'f'.repeat(64);
    rt.ctx.localStorage.setItem(F.brainsPorts.checksumKey, JSON.stringify(before));
    F.brainsPorts.sync();
    const drift = F.brainsPorts.drift();
    assert.equal(drift.length, 1);
    assert.equal(drift[0].key, key);
    assert.equal(drift[0].was, 'f'.repeat(64));
    assert.equal(F.brainsPorts.checksums()[key], F.brainsPorts.get('core.architect').checksum, 'the stored value is corrected');
  } finally { rt.destroy(); }
});

test('P4 slice 7: V5 is untouched - the tool registry, the facade and the guard still load with the wiring present', () => {
  const rt = createForgeRuntime();
  try {
    const F = rt.ctx.Forge;
    // 83 since slice 3 of the fix loop added project.write, the page-local write the loop's patch lands in (tools/web-tools.js).
    assert.equal(F.tools.count(), 83);
    assert.ok(F.v6, 'the V6 facade is still installed');
    assert.equal(F.v6Error, undefined);
    assert.equal(typeof F.brain.permissions.authorize, 'function');
    assert.equal(F.broker.enforcing(), false, 'the broker is still off by default');
  } finally { rt.destroy(); }
});
