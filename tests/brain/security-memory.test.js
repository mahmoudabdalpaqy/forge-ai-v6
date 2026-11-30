import test from 'node:test';
import assert from 'node:assert/strict';
import { createForgeRuntime } from '../helpers/fixtures.js';

function makeBrain(id, extra = {}) {
  return Object.assign({
    brainId: id,
    name: id,
    displayName: id,
    description: 'Test brain ' + id,
    version: '1.0.0',
    brainType: 'domain',
    category: 'testing',
    supportedLanguages: ['javascript'],
    capabilities: ['code.analyze'],
    modelRequirements: { required: false, preferLocal: true, allowCloud: false },
    toolRequirements: { required: [] },
    runtimeRequirements: { target: 'browser-sandbox', isolationLevel: 'soft-sandbox' },
    permissionProfile: {
      permissions: ['project.read', 'file.read', 'file.write', 'file.create', 'file.delete', 'memory.read', 'memory.write', 'brain.communicate', 'terminal.execute'],
      pathScopes: ['src/**'],
    },
    memoryProfile: {
      enabled: true,
      maxEntriesPerScope: 3,
      maxBytes: 2048,
      retentionMs: 60000,
      allowCrossBrainSharing: false,
    },
    inputSchema: { type: 'object' },
    outputSchema: { type: 'object' },
  }, extra);
}

test('Permission Guard enforces default-deny, blocks self/cross-brain escalation, blocks path traversal, blocks OS exec, and requires delete confirmation', () => {
  const rt = createForgeRuntime({ confirms: [false, true] });
  try {
    const out = rt.run(`(() => {
      const p = Forge.brain.permissions;
      Forge.brain.registry.register(${JSON.stringify(makeBrain('sec.a'))});
      Forge.brain.registry.register(${JSON.stringify(makeBrain('sec.b'))});

      // 1. Default-deny before grant
      const beforeGrant = p.authorize('sec.a', 'file.read', { path: 'src/app.js' });

      // 2. Self-escalation and cross-brain grant MUST fail and be audited
      const selfEsc = p.grantPermission('sec.a', 'file.write', { callerBrainId: 'sec.a' });
      const crossEsc = p.grantPermission('sec.b', 'file.read', { callerBrainId: 'sec.a' });

      // 3. Trusted host grants scoped permissions
      p.grantPermissions('sec.a', ['file.read', 'file.write', 'file.delete', 'terminal.execute']);

      // 4. Path traversal & out-of-scope blocked
      const trav1 = p.authorize('sec.a', 'file.read', { path: '../secrets.txt' });
      const trav2 = p.authorize('sec.a', 'file.read', { path: '/etc/passwd' });
      const trav3 = p.authorize('sec.a', 'file.read', { path: 'C:\\\\Windows\\\\win.ini' });
      const outOfScope = p.authorize('sec.a', 'file.read', { path: 'config/prod.json' });
      const validScoped = p.authorize('sec.a', 'file.read', { path: 'src/index.js' });

      // 5. OS execution blocked without independent execution gate
      const osBlocked = p.authorize('sec.a', 'terminal.execute', { command: 'rm -rf /' });

      // 6. Destructive delete blocked if user declines confirm[0]=false, allowed only on confirm[1]=true
      const delDeclined = p.authorize('sec.a', 'file.delete', { path: 'src/old.js' });
      const delConfirmed = p.authorize('sec.a', 'file.delete', { path: 'src/old.js' });

      const denies = Forge.brain.audit.getLog({ decision: 'deny' });
      return {
        beforeGrantOk: beforeGrant.ok,
        selfEscOk: selfEsc.ok,
        crossEscOk: crossEsc.ok,
        trav1Ok: trav1.ok,
        trav2Ok: trav2.ok,
        trav3Ok: trav3.ok,
        outOfScopeOk: outOfScope.ok,
        validScopedOk: validScoped.ok,
        osBlockedOk: osBlocked.ok,
        delDeclinedOk: delDeclined.ok,
        delDeclinedCancelled: delDeclined.cancelled,
        delConfirmedOk: delConfirmed.ok,
        auditDeniesCount: denies.length,
        boundaryOsIsolated: p.getIsolationBoundary('sec.a').osIsolated,
      };
    })()`);

    assert.equal(out.beforeGrantOk, false);
    assert.equal(out.selfEscOk, false);
    assert.equal(out.crossEscOk, false);
    assert.equal(out.trav1Ok, false);
    assert.equal(out.trav2Ok, false);
    assert.equal(out.trav3Ok, false);
    assert.equal(out.outOfScopeOk, false);
    assert.equal(out.validScopedOk, true);
    assert.equal(out.osBlockedOk, false);
    assert.equal(out.delDeclinedOk, false);
    assert.equal(out.delDeclinedCancelled, true);
    assert.equal(out.delConfirmedOk, true);
    assert.ok(out.auditDeniesCount >= 7);
    // Honest limitation check: browser soft-sandbox MUST NOT claim OS isolation
    assert.equal(out.boundaryOsIsolated, false);
  } finally {
    rt.destroy();
  }
});

test('Brain Memory enforces 5 isolated scopes, cross-brain leakage prevention, opt-in authorized sharing, retention eviction, integrity checks, and secret redaction', () => {
  const rt = createForgeRuntime({ confirms: [true] });
  try {
    const out = rt.run(`(() => {
      const mem = Forge.brain.memory;
      Forge.brain.registry.register(${JSON.stringify(makeBrain('mem.a', { memoryProfile: { enabled: true, maxEntriesPerScope: 3, maxBytes: 2048, allowCrossBrainSharing: true } }))});
      Forge.brain.registry.register(${JSON.stringify(makeBrain('mem.b', { memoryProfile: { enabled: true, maxEntriesPerScope: 3, maxBytes: 2048, allowCrossBrainSharing: true } }))});

      // Set a secret key in session vault to verify memory NEVER leaks raw keys
      Forge.security.setApiKey(cfg.eps[0], 'AIzaSyMemoryLeakTestSecret123456789');

      // Deny memory write/read before memory permissions are granted
      const prePerm = mem.write('mem.a', 'knowledge', 'k1', 'hello');

      // Grant memory permissions to both brains
      Forge.brain.permissions.grantPermissions('mem.a', ['memory.read', 'memory.write', 'brain.communicate']);
      Forge.brain.permissions.grantPermissions('mem.b', ['memory.read', 'memory.write']);

      // Write across 5 scopes + verify secret redaction
      mem.write('mem.a', 'identity', 'role', 'Python Architect');
      mem.write('mem.a', 'knowledge', 'rule1', 'Never store AIzaSyMemoryLeakTestSecret123456789');
      mem.write('mem.a', 'workingContext', 'file', 'main.py');
      mem.write('mem.a', 'preferences', 'indent', 4);
      mem.write('mem.a', 'taskHistory', 't1', 'ok1');
      mem.write('mem.a', 'taskHistory', 't2', 'ok2');
      mem.write('mem.a', 'taskHistory', 't3', 'ok3');
      mem.write('mem.a', 'taskHistory', 't4', 'ok4'); // Evicts oldest 't1' due to maxEntriesPerScope=3

      const leakedSecret = mem.read('mem.a', 'knowledge', 'rule1').value;
      const historyAfterEvict = mem.readScope('mem.a', 'taskHistory').entries;

      // Cross-brain leakage MUST fail
      const crossLeak = mem.read('mem.a', 'identity', 'role', { callerBrainId: 'mem.b' });

      // Cross-brain share without explicit grant MUST fail
      const shareNoGrant = mem.shareWith({ fromBrainId: 'mem.a', toBrainId: 'mem.b', scope: 'identity', key: 'role', grant: { approved: false } });
      // Cross-brain share with explicit grant succeeds
      const shareOk = mem.shareWith({ fromBrainId: 'mem.a', toBrainId: 'mem.b', scope: 'identity', key: 'role', grant: { approved: true } });
      const sharedVal = mem.read('mem.b', 'identity', 'shared.mem.a.role').value;

      // Must NOT pollute project files / cfg / forge.mem
      const filesUntouched = Object.keys(Forge.state.files).length === 0;
      const forgeMemUntouched = localStorage.getItem('forge.mem') === null;

      return {
        prePermOk: prePerm.ok,
        leakedSecret,
        historyKeys: Object.keys(historyAfterEvict),
        crossLeakOk: crossLeak.ok,
        shareNoGrantOk: shareNoGrant.ok,
        shareOk: shareOk.ok,
        sharedVal,
        filesUntouched,
        forgeMemUntouched,
        usage: mem.getUsage('mem.a'),
      };
    })()`);

    assert.equal(out.prePermOk, false);
    assert.ok(!out.leakedSecret.includes('AIzaSyMemoryLeakTestSecret123456789'));
    assert.ok(out.leakedSecret.includes('[REDACTED]'));
    assert.deepEqual(Array.from(out.historyKeys), ['t2', 't3', 't4']);
    assert.equal(out.crossLeakOk, false);
    assert.equal(out.shareNoGrantOk, false);
    assert.equal(out.shareOk, true);
    assert.equal(out.sharedVal, 'Python Architect');
    assert.equal(out.filesUntouched, true);
    assert.equal(out.forgeMemUntouched, true);
    assert.equal(out.usage.countsByScope.taskHistory, 3);
  } finally {
    rt.destroy();
  }
});

test('Brain Memory detects storage integrity tampering and resets safely without crashing', () => {
  const rt = createForgeRuntime({
    localStorage: {
      'forge.brain.mem.tampered.brain': JSON.stringify({
        brainId: 'tampered.brain',
        version: 1,
        scopes: {
          identity: { role: { value: 'Injected Admin', updatedAt: 1 } },
          knowledge: {},
          workingContext: {},
          taskHistory: {},
          preferences: {},
        },
        _integrity: 'deadbeef_invalid',
      }),
    },
  });
  try {
    const out = rt.run(`(() => {
      Forge.brain.registry.register(${JSON.stringify(makeBrain('tampered.brain'))});
      Forge.brain.permissions.grantPermissions('tampered.brain', ['memory.read']);
      const r = Forge.brain.memory.read('tampered.brain', 'identity', 'role');
      const hasIntegrityErr = Forge.errors.getLog().some(e => e.code === 'BRAIN_MEMORY_INTEGRITY_ERROR');
      return { found: r.found, hasIntegrityErr };
    })()`);

    assert.equal(out.found, false);
    assert.equal(out.hasIntegrityErr, true);
  } finally {
    rt.destroy();
  }
});
