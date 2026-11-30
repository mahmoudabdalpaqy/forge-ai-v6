import test from 'node:test';
import assert from 'node:assert/strict';
import { createForgeRuntime } from '../helpers/fixtures.js';

function makeSampleBrain(overrides = {}) {
  return Object.assign({
    brainId: 'lang.python',
    name: 'python-engineer',
    displayName: 'Python Specialist Brain',
    description: 'Analyzes and designs Python 3.11+ modules.',
    version: '1.0.0',
    brainType: 'language',
    category: 'backend-language',
    supportedLanguages: ['python'],
    frameworks: ['fastapi', 'pytest'],
    domains: ['backend', 'automation'],
    skills: ['type-hints', 'dataclasses'],
    capabilities: ['code.generate', 'code.analyze', 'code.review'],
    modelRequirements: {
      preferLocal: true,
      allowCloud: false,
      minContextTokens: 4096,
      requiredCapabilities: ['chat', 'code'],
      preferredProviders: ['ollama', 'lmstudio'],
      fallbackPolicy: 'local-only',
    },
    toolRequirements: {
      required: ['ast-or-linter'],
      optional: ['ide-workspace'],
    },
    runtimeRequirements: {
      target: 'browser-sandbox',
      isolationLevel: 'soft-sandbox',
      runtimes: ['pyodide'],
    },
    permissionProfile: {
      permissions: ['project.read', 'file.read', 'file.write', 'model.invoke', 'memory.read', 'memory.write'],
      pathScopes: [],
    },
    memoryProfile: {
      enabled: true,
      maxEntriesPerScope: 20,
      maxBytes: 16384,
      allowCrossBrainSharing: false,
    },
    inputSchema: { type: 'object', required: ['prompt'], properties: { prompt: { type: 'string' } } },
    outputSchema: { type: 'object', required: ['code'], properties: { code: { type: 'string' } } },
    taskTypes: ['generate', 'review'],
    lifecycleConfiguration: { maxConcurrentTasks: 2 },
    metadata: { author: 'forge-core' },
  }, overrides);
}

test('Brain Contract Validator accepts valid contracts and strictly rejects invalid, insecure, or misaligned contracts', () => {
  const rt = createForgeRuntime();
  try {
    const valid = makeSampleBrain();
    const res = rt.run(`(() => {
      const v = Forge.brain.contract;
      const okRes = v.validateBrainContract(${JSON.stringify(valid)});

      const badSemver = v.validateBrainContract(${JSON.stringify(makeSampleBrain({ version: 'v1' }))});
      const badPerm = v.validateBrainContract(${JSON.stringify(makeSampleBrain({
        permissionProfile: { permissions: ['root.exec', 'system.admin'] },
      }))});
      const badToolAlign = v.validateBrainContract(${JSON.stringify(makeSampleBrain({
        capabilities: ['code.test'],
        toolRequirements: { required: [] },
      }))});
      const badSchema = v.validateBrainContract(${JSON.stringify(makeSampleBrain({
        inputSchema: { required: 'not-an-array' },
      }))});
      const withFunc = { ...${JSON.stringify(valid)}, maliciousHook: () => 'exec' };
      const funcRes = v.validateBrainContract(withFunc);

      // Prototype pollution via JSON.parse("__proto__")
      const protoPayload = JSON.parse('{"brainId":"bad.proto","__proto__":{"polluted":true}}');
      const protoRes = v.validateBrainContract(protoPayload);

      return {
        okValid: okRes.valid,
        badSemverErrs: badSemver.errors.map(e => e.code),
        badPermErrs: badPerm.errors.map(e => e.code),
        badToolErrs: badToolAlign.errors.map(e => e.code),
        badSchemaErrs: badSchema.errors.map(e => e.code),
        funcErrs: funcRes.errors.map(e => e.code),
        protoErrs: protoRes.errors.map(e => e.code),
      };
    })()`);

    assert.equal(res.okValid, true);
    assert.ok(Array.from(res.badSemverErrs).includes('INVALID_SEMVER'));
    assert.ok(Array.from(res.badPermErrs).includes('UNKNOWN_OR_UNAUTHORIZED_PERMISSION'));
    assert.ok(Array.from(res.badToolErrs).includes('CAPABILITY_TOOL_MISMATCH'));
    assert.ok(Array.from(res.badSchemaErrs).includes('MISSING_SCHEMA_TYPE'));
    assert.ok(Array.from(res.funcErrs).includes('EXECUTABLE_CODE_FORBIDDEN'));
    assert.ok(Array.from(res.protoErrs).includes('UNSAFE_KEY_FORBIDDEN'));
  } finally {
    rt.destroy();
  }
});

test('Brain Registry enforces multi-versioning, duplicate prevention, search queries, soft-disable, and storage persistence/recovery', () => {
  const rt = createForgeRuntime();
  try {
    const v1 = makeSampleBrain({ brainId: 'lang.rust', displayName: 'Rust Brain v1', version: '1.0.0', supportedLanguages: ['rust'], domains: ['systems'], skills: ['ownership'], runtimeRequirements: { target: 'external-runtime', runtimes: ['cargo'] } });
    const v2 = makeSampleBrain({ brainId: 'lang.rust', displayName: 'Rust Brain v2', version: '1.2.0', supportedLanguages: ['rust'], domains: ['systems', 'wasm'], skills: ['ownership', 'tokio'], runtimeRequirements: { target: 'external-runtime', runtimes: ['cargo'] } });

    const out = rt.run(`(() => {
      const reg = Forge.brain.registry;
      const r1 = reg.register(${JSON.stringify(v1)});
      let dupCode = '';
      try {
        reg.register(${JSON.stringify(v1)});
      } catch (e) {
        dupCode = e.code;
      }
      const r2 = reg.register(${JSON.stringify(v2)});
      const versions = reg.getVersions('lang.rust');
      const latest = reg.get('lang.rust');
      const pinnedV1 = reg.get('lang.rust', '1.0.0');

      const byLang = reg.findByLanguage('rust');
      const byDomain = reg.findByDomain('wasm');
      const bySkill = reg.findBySkill('tokio');
      const byRuntime = reg.findByRuntime('cargo');
      const byCap = reg.findByCapability('code.review');

      // Soft disable hides from active search unless includeDisabled: true, without deleting
      reg.disableDefinition('lang.rust', 'maintenance');
      const activeSearch = reg.findByLanguage('rust');
      const allList = reg.list({ includeDisabled: true });
      reg.enableDefinition('lang.rust');

      // Default-deny: registration grants ZERO permissions
      const granted = Forge.brain.permissions.getGrantedPermissions('lang.rust');

      return {
        dupCode,
        versions,
        latestVer: latest.version,
        pinnedVer: pinnedV1.version,
        byLangCount: byLang.length,
        byDomainCount: byDomain.length,
        bySkillCount: bySkill.length,
        byRuntimeCount: byRuntime.length,
        byCapCount: byCap.length,
        activeAfterDisable: activeSearch.length,
        totalWithDisabled: allList.length,
        grantedCount: granted.length,
        persistedRaw: localStorage.getItem('forge.brains.registry'),
      };
    })()`);

    assert.equal(out.dupCode, 'DUPLICATE_BRAIN_VERSION');
    assert.deepEqual(Array.from(out.versions), ['1.0.0', '1.2.0']);
    assert.equal(out.latestVer, '1.2.0');
    assert.equal(out.pinnedVer, '1.0.0');
    assert.equal(out.byLangCount, 1);
    assert.equal(out.byDomainCount, 1);
    assert.equal(out.bySkillCount, 1);
    assert.equal(out.byRuntimeCount, 1);
    assert.equal(out.byCapCount, 1);
    assert.equal(out.activeAfterDisable, 0);
    assert.equal(out.totalWithDisabled, 1);
    assert.equal(out.grantedCount, 0);

    // Reload fresh runtime from persisted localStorage
    const rt2 = createForgeRuntime({
      localStorage: { 'forge.brains.registry': out.persistedRaw },
    });
    try {
      const restored = rt2.run(`(() => {
        const b = Forge.brain.registry.get('lang.rust');
        return { version: b && b.version, langs: b && b.definition.supportedLanguages };
      })()`);
      assert.equal(restored.version, '1.2.0');
      assert.deepEqual(Array.from(restored.langs), ['rust']);
    } finally {
      rt2.destroy();
    }

    // Verify recovery from corrupted storage JSON without crashing
    const rtCorrupt = createForgeRuntime({
      localStorage: { 'forge.brains.registry': '{broken-json!!' },
    });
    try {
      const count = rtCorrupt.run('Forge.brain.registry.list().length');
      assert.equal(count, 0);
    } finally {
      rtCorrupt.destroy();
    }
  } finally {
    rt.destroy();
  }
});

test('Open Architecture: registering an arbitrary new brainType and new programming language (Zig) works cleanly without core code edits', () => {
  const rt = createForgeRuntime();
  try {
    const zigBrain = makeSampleBrain({
      brainId: 'lang.zig',
      name: 'zig-systems-brain',
      displayName: 'Zig Low-Level Specialist',
      description: 'Writes and audits Zig systems modules without C memory pitfalls.',
      version: '0.1.0',
      brainType: 'systems-experimental',
      category: 'native-systems',
      supportedLanguages: ['zig'],
      frameworks: ['std'],
      domains: ['embedded', 'os'],
      skills: ['comptime', 'allocators'],
      capabilities: ['code.generate', 'code.analyze', 'zig.comptime.audit'],
      runtimeRequirements: { target: 'external-runtime', runtimes: ['zig-0.13'] },
    });

    const out = rt.run(`(() => {
      Forge.brain.contract.registerBrainType('systems-experimental', { label: 'Experimental Systems Type' });
      Forge.brain.capabilities.registerCapability({ id: 'zig.comptime.audit', label: 'Zig Comptime Audit', requiredPermissions: ['file.read'] });
      Forge.brain.registry.register(${JSON.stringify(zigBrain)});
      const found = Forge.brain.registry.findByLanguage('zig');
      const caps = Forge.brain.capabilities.discover('zig.comptime.audit');
      return {
        foundId: found[0] && found[0].brainId,
        declaredCustomCap: caps[0] && caps[0].capabilityDeclared,
        verifiedCustomCap: caps[0] && caps[0].capabilityVerified,
      };
    })()`);

    assert.equal(out.foundId, 'lang.zig');
    assert.equal(out.declaredCustomCap, true);
    assert.equal(out.verifiedCustomCap, true);
  } finally {
    rt.destroy();
  }
});
