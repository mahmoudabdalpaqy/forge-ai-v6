import test from 'node:test';
import assert from 'node:assert/strict';
import { createForgeRuntime } from '../helpers/fixtures.js';

const clone = v => JSON.parse(JSON.stringify(v));

test('Phase 5 Versioning & Rollback: creates SemVer versions, compares diffs, detects sensitive changes, locks busy tasks, and rolls back cleanly', async () => {
  const rt = createForgeRuntime();
  try {
    // Register initial brain v1.0.0
    const prev1 = clone(await rt.run(`Forge.brain.factory.prepareBrainRegistration({
      brainId: 'custom.python-api',
      name: 'python-api-brain',
      displayName: 'Python API Brain',
      description: 'Designs FastAPI services.',
      version: '1.0.0',
      brainType: 'language',
      category: 'backend',
      supportedLanguages: ['python'],
      domains: ['backend'],
      capabilities: ['code.review', 'code.analyze']
    }, { skipModelProbe: true })`));
    await rt.run(`Forge.brain.factory.registerGeneratedBrain(${JSON.stringify(prev1.previewId)}, { confirmFn: () => true, skipModelProbe: true })`);

    // Grant read permission initially so we can verify permission revocation when permissionProfile changes in v1.1.0
    rt.run(`Forge.brain.permissions.grantPermission('custom.python-api', 'file.read', { actor: 'user' })`);
    assert.equal(clone(rt.run('Forge.brain.permissions.getGrantedPermissions("custom.python-api")')).length, 1);

    // Create v1.1.0 changing description AND expanding permissionProfile (adds file.write)
    const v11 = clone(await rt.run(`Forge.brain.factory.createBrainVersion('custom.python-api', {
      version: '1.1.0',
      description: 'Designs and refactors FastAPI services.',
      permissionProfile: {
        permissions: ['project.read', 'file.read', 'file.write', 'model.invoke', 'memory.read', 'memory.write'],
        pathScopes: ['src/**']
      }
    }, { confirmFn: () => true, skipModelProbe: true })`));

    assert.equal(v11.ok, true);
    assert.equal(v11.newVersion, '1.1.0');
    assert.ok(v11.diff.sensitiveChanges.includes('permissionProfile'));
    assert.equal(v11.diff.requiresSecurityReview, true);

    // Permission profile changed -> previously granted permissions MUST be revoked for fresh user review
    assert.equal(clone(rt.run('Forge.brain.permissions.getGrantedPermissions("custom.python-api")')).length, 0);

    // Both versions preserved in Registry
    assert.deepEqual(clone(rt.run('Forge.brain.registry.getVersions("custom.python-api")')), ['1.0.0', '1.1.0']);

    // Compare versions explicitly
    const cmp = clone(rt.run('Forge.brain.factory.compareBrainVersions("custom.python-api", "1.0.0", "1.1.0")'));
    assert.equal(cmp.ok, true);
    assert.ok(cmp.changes.some(c => c.field === 'description'));
    assert.ok(cmp.sensitiveChanges.includes('permissionProfile'));

    // Rollback to v1.0.0 preserves BOTH v1.0.0 and v1.1.0 and sets active to v1.0.0
    const rbDeclined = clone(await rt.run('Forge.brain.factory.rollbackBrainVersion("custom.python-api", "1.0.0", { confirmFn: () => false })'));
    assert.equal(rbDeclined.ok, false);
    assert.equal(rt.run('Forge.brain.registry.get("custom.python-api").version'), '1.1.0');

    const rbOk = clone(await rt.run('Forge.brain.factory.rollbackBrainVersion("custom.python-api", "1.0.0", { confirmFn: () => true, skipModelProbe: true })'));
    assert.equal(rbOk.ok, true);
    assert.equal(rbOk.activeVersion, '1.0.0');
    assert.deepEqual(Array.from(rbOk.preservedVersions), ['1.0.0', '1.1.0']);
    assert.equal(rt.run('Forge.brain.registry.get("custom.python-api").version'), '1.0.0');

    const hist = clone(rt.run('Forge.brain.factory.getVersionHistory("custom.python-api")'));
    assert.ok(hist.some(h => h.action === 'register' && h.version === '1.0.0'));
    assert.ok(hist.some(h => h.action === 'create-version' && h.version === '1.1.0'));
    assert.ok(hist.some(h => h.action === 'rollback' && h.version === '1.0.0'));

    // Busy-task lock: while a task is actively running on a brain, live version update & rollback MUST be blocked
    const busyPrev = clone(await rt.run(`Forge.brain.factory.prepareBrainRegistration({
      brainId: 'custom.busy-lock',
      name: 'busy-lock',
      displayName: 'Busy Lock Brain',
      description: 'Tests active task lock during versioning.',
      version: '1.0.0',
      brainType: 'custom',
      category: 'test',
      capabilities: ['code.review'],
      modelRequirements: { required: false, preferLocal: true }
    }, { skipModelProbe: true })`));
    await rt.run(`Forge.brain.factory.registerGeneratedBrain(${JSON.stringify(busyPrev.previewId)}, { confirmFn: () => true, skipModelProbe: true })`);
    await rt.run(`Forge.brain.factory.createBrainVersion('custom.busy-lock', { version: '1.0.1', description: 'Second version' }, { confirmFn: () => true, skipModelProbe: true })`);
    const inFlight = rt.run(`
      (async () => {
        await Forge.brain.manager.activate('custom.busy-lock', { skipModelProbe: true });
        return Forge.brain.manager.runWithContext('custom.busy-lock', { taskType: 'review' }, async () => {
          await new Promise(r => setTimeout(r, 90));
          return 'ok';
        });
      })()
    `);
    await new Promise(r => setTimeout(r, 20));
    const blockedUpdate = clone(await rt.run(`Forge.brain.factory.createBrainVersion('custom.busy-lock', { description: 'During busy task' }, { confirmFn: () => true, skipModelProbe: true })`));
    const blockedRb = clone(await rt.run(`Forge.brain.factory.rollbackBrainVersion('custom.busy-lock', '1.0.0', { confirmFn: () => true, skipModelProbe: true })`));
    assert.equal(blockedUpdate.ok, false);
    assert.match(blockedUpdate.error, /currently running/i);
    assert.equal(blockedRb.ok, false);
    assert.match(blockedRb.error, /running/i);
    await inFlight;
  } finally {
    rt.destroy();
  }
});

test('Phase 5 Import/Export & Conflicts: safely exports/imports JSON without auto-registering, blocks prototype pollution & oversized payloads', async () => {
  const rt = createForgeRuntime();
  try {
    rt.run('Forge.brain.reference.registerAll()');

    // 1. Export existing brain cleanly
    const exp = clone(rt.run('Forge.brain.factory.exportBrainDefinition("spec.security")'));
    assert.equal(exp.ok, true);
    assert.equal(exp.payload.schema, 'forge.brain.definition/v1');

    // 2. Import valid exported JSON with new brainId -> staged ONLY, NOT auto-registered!
    const importedObj = JSON.parse(exp.json);
    importedObj.definition.brainId = 'custom.imported-sec';
    importedObj.definition.permissionProfile.granted = ['terminal.execute']; // sneaky attempt must be stripped
    const imp = clone(await rt.run(`Forge.brain.factory.importBrainDefinition(${JSON.stringify(JSON.stringify(importedObj))})`));
    assert.equal(imp.ok, true);
    assert.equal(imp.imported, false);
    assert.equal(imp.stagedForApproval, true);
    assert.equal(rt.run('Forge.brain.registry.get("custom.imported-sec")'), null);

    // Conflict detection detects high similarity with spec.security as advisory (not blocking!)
    assert.ok(imp.preview.conflicts.advisories.some(a => a.type === 'SIMILAR_EXISTING_BRAIN' && a.otherBrainId === 'spec.security'));

    // 3. Reject raw JSON prototype pollution
    const protoPayload = '{"definition":{"brainId":"x","__proto__":{"polluted":true}}}';
    const protoRes = clone(await rt.run(`Forge.brain.factory.importBrainDefinition(${JSON.stringify(protoPayload)})`));
    assert.equal(protoRes.ok, false);
    assert.match(protoRes.error, /prototype pollution/i);

    // 4. Reject corrupt JSON, oversized JSON (>128KB), and embedded secrets/apiKey
    const badJson = clone(await rt.run('Forge.brain.factory.importBrainDefinition("{bad")'));
    assert.equal(badJson.ok, false);

    const huge = JSON.stringify({ definition: { brainId: 'big', description: 'A'.repeat(140000) } });
    const hugeRes = clone(await rt.run(`Forge.brain.factory.importBrainDefinition(${JSON.stringify(huge)})`));
    assert.equal(hugeRes.ok, false);
    assert.match(hugeRes.error, /too large/i);

    const secretImp = clone(await rt.run(`Forge.brain.factory.importBrainDefinition(${JSON.stringify(JSON.stringify({ apiKey: 'AIzaTest123456', brainId: 'sec' }))})`));
    assert.equal(secretImp.ok, false);
    assert.match(secretImp.error, /apiKey|secret|token/i);

    // 5. Duplicate brainId + exact version conflict check
    const dup = clone(rt.run('Forge.brain.factory.detectConflicts(Forge.brain.registry.get("spec.security").definition)'));
    assert.equal(dup.hasBlockingConflicts, true);
    assert.equal(dup.conflicts[0].type, 'DUPLICATE_BRAIN_VERSION');
  } finally {
    rt.destroy();
  }
});
