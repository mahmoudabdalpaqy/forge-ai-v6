import test from 'node:test';
import assert from 'node:assert/strict';
import { createForgeRuntime } from '../helpers/fixtures.js';

function brain(id, skillsList, langs) {
  return {
    brainId: id, name: id, displayName: id, description: 'test brain ' + id, version: '1.0.0',
    brainType: 'language', category: 'backend-language',
    supportedLanguages: langs, frameworks: [], domains: ['backend'], skills: skillsList,
    capabilities: ['code.analyze'],
    modelRequirements: { preferLocal: true, allowCloud: false, minContextTokens: 4096, requiredCapabilities: ['chat'], preferredProviders: ['ollama'], fallbackPolicy: 'local-only' },
    toolRequirements: { required: [], optional: [] },
    runtimeRequirements: { target: 'browser-sandbox', isolationLevel: 'soft-sandbox', runtimes: [] },
    permissionProfile: { permissions: ['project.read', 'file.read', 'model.invoke', 'memory.read'], pathScopes: [] },
    memoryProfile: { enabled: true, maxEntriesPerScope: 10, maxBytes: 8192, allowCrossBrainSharing: false },
    inputSchema: { type: 'object', required: ['prompt'], properties: { prompt: { type: 'string' } } },
    outputSchema: { type: 'object', required: ['code'], properties: { code: { type: 'string' } } },
    taskTypes: ['review'], lifecycleConfiguration: { maxConcurrentTasks: 1 }, metadata: {},
  };
}

test('Phase 6: a new language and skill can be added at runtime, linked to a brain, evaluated, and used for matching without touching core', async () => {
  const rt = createForgeRuntime();
  try {
    const out = await rt.run(`(async () => {
      const S = Forge.brain.skills;
      S.clearAll();
      const before = Object.keys(Forge.brain).sort().join(',');
      S.registerSkill({ id: 'zig', kind: 'language', label: 'Zig', references: [{ title: 'ziglang', url: 'https://ziglang.org' }, { title: 'evil', url: 'javascript:alert(1)' }] });
      S.registerSkill({ id: 'comptime', kind: 'skill', dependsOn: ['zig'] });
      const reg = Forge.brain.registry.register(${JSON.stringify(brain('lang.zig', ['comptime'], ['zig']))});
      Forge.brain.registry.register(${JSON.stringify(brain('lang.other', ['comptime'], ['rust']))});
      const catalog = Forge.brain.capabilities.listMetadata('languages').map(x => x.id);
      const declaredOnly = S.mapBrain('lang.zig').skills.map(r => ({ id: r.skillId, level: r.proficiency.level, verified: r.verified }));
      S.defineLabTest('comptime', { id: 't1', prompt: 'say comptime', check: o => o.includes('comptime') });
      S.defineLabTest('comptime', { id: 't2', prompt: 'say zig', check: o => o.includes('zig') });
      // fixture evidence is recorded but must not raise proficiency
      const fx = await S.runVerification('lang.zig', 'comptime', { source: 'fixture', invoke: async p => 'comptime zig' });
      const afterFixture = S.computeProficiency('lang.zig', 'comptime');
      const live = await S.runVerification('lang.zig', 'comptime', { source: 'live-model', invoke: async p => 'comptime zig' });
      const bad = await S.runVerification('lang.other', 'comptime', { source: 'live-model', invoke: async p => 'nothing relevant' });
      const afterLive = S.computeProficiency('lang.zig', 'comptime');
      const afterBad = S.computeProficiency('lang.other', 'comptime');
      const match = S.matchBrains({ skills: ['comptime'], requireVerified: true });
      const matchAny = S.matchBrains({ skills: ['comptime'] }).map(m => m.brainId);
      return {
        coreKeysUnchanged: before === Object.keys(Forge.brain).sort().join(',') ,
        regOk: reg.ok !== false,
        catalog, declaredOnly,
        refs: S.getSkill('zig').references.map(r => r.url),
        fixtureCounted: fx.results.map(r => r.counted), afterFixture: afterFixture.level,
        liveCounted: live.results.map(r => r.counted), afterLive: afterLive.level, liveCount: afterLive.evidenceCount,
        afterBad: afterBad.level, badPass: bad.results.map(r => r.passed),
        matchIds: match.map(m => m.brainId), matchAny,
        deps: S.getDependencies('comptime').dependencies,
      };
    })()`);
    assert.equal(out.coreKeysUnchanged, true);
    assert.ok(Array.from(out.catalog).includes('zig'), 'language mirrored into existing metadata catalog');
    assert.deepEqual(Array.from(out.refs), ['https://ziglang.org'], 'javascript: reference dropped');
    assert.equal(out.declaredOnly[0].level, 'unverified', 'declaring a skill gives no proficiency');
    assert.equal(out.declaredOnly[0].verified, false);
    assert.deepEqual(Array.from(out.fixtureCounted), [false, false]);
    assert.equal(out.afterFixture, 'unverified', 'fixture runs never raise proficiency');
    assert.deepEqual(Array.from(out.liveCounted), [true, true]);
    assert.equal(out.liveCount, 2);
    assert.ok(['competent', 'proficient'].includes(out.afterLive), 'two passing live runs: ' + out.afterLive);
    assert.equal(out.afterBad, 'novice' === out.afterBad ? 'novice' : 'unverified');
    assert.deepEqual(Array.from(out.badPass), [false, false]);
    assert.deepEqual(Array.from(out.matchIds), ['lang.zig'], 'only the verified brain matches when verification is required');
    assert.equal(out.matchAny.length, 2);
    assert.deepEqual(Array.from(out.deps), ['zig']);
  } finally {
    rt.destroy();
  }
});

test('Phase 6: circular dependencies, bad ids, bad versions and unsafe packages are rejected', () => {
  const rt = createForgeRuntime();
  try {
    const out = rt.run(`(() => {
      const S = Forge.brain.skills; S.clearAll();
      const errs = [];
      const t = fn => { try { fn(); errs.push('none'); } catch (e) { errs.push(e.code || e.message); } };
      S.registerSkill({ id: 'a' });
      S.registerSkill({ id: 'b', dependsOn: ['a'] });
      t(() => S.registerSkill({ id: 'a', version: '1.1.0', dependsOn: ['b'] }));
      t(() => S.registerSkill({ id: 'c', dependsOn: ['c'] }));
      t(() => S.registerSkill({ id: '__proto__' }));
      t(() => S.registerSkill({ id: 'd', version: 'v1' }));
      t(() => S.registerSkill({ id: 'b', description: 'changed' }));
      t(() => S.recordEvidence('x', 'a', { score: 2, source: 'live-model' }));
      t(() => S.recordEvidence('x', 'a', { score: 1, source: 'trust-me' }));
      const pkg = { schema: 'forge.skillpackage', schemaVersion: 1, skills: [
        { id: 'p1', dependsOn: ['p2'] }, { id: 'p2', dependsOn: ['p1'] }, { id: 'ok1' }, { id: 'a', description: 'conflict' }] };
      const dry = S.importPackage(pkg, { dryRun: true });
      const strict = S.importPackage(pkg);
      const partial = S.importPackage(pkg, { allowPartial: true });
      const notPkg = S.importPackage({ schema: 'x' });
      return { errs, dryAccepted: dry.accepted, dryRejected: dry.rejected.map(r => r.id), conflicts: dry.conflicts, strictAccepted: strict.accepted, partialAccepted: partial.accepted, ids: S.listSkills().map(s => s.id), cycles: S.detectCycles().length, notPkg: !!notPkg.error };
    })()`);
    assert.deepEqual(Array.from(out.errs), ['SKILL_DEPENDENCY_CYCLE', 'SKILL_SELF_DEPENDENCY', 'INVALID_SKILL_ID', 'INVALID_SKILL_VERSION', 'SKILL_VERSION_EXISTS', 'INVALID_EVIDENCE', 'INVALID_EVIDENCE_SOURCE']);
    assert.deepEqual(Array.from(out.dryAccepted), ['ok1@1.0.0']);
    assert.deepEqual(Array.from(out.dryRejected).sort(), ['p1', 'p2']);
    assert.deepEqual(Array.from(out.conflicts), ['a@1.0.0']);
    assert.deepEqual(Array.from(out.strictAccepted), [], 'strict import with problems imports nothing');
    assert.deepEqual(Array.from(out.partialAccepted), ['ok1@1.0.0']);
    assert.ok(Array.from(out.ids).includes('ok1') && !Array.from(out.ids).includes('p1'));
    assert.equal(out.cycles, 0);
    assert.equal(out.notPkg, true);
  } finally {
    rt.destroy();
  }
});

test('Phase 6: skills and evidence persist and restore; export then import round-trips', () => {
  const rt = createForgeRuntime();
  try {
    const out = rt.run(`(() => {
      const S = Forge.brain.skills; S.clearAll();
      S.registerSkill({ id: 'js', kind: 'language' });
      S.registerSkill({ id: 'closures', dependsOn: ['js'], version: '1.2.0' });
      S.recordEvidence('b1', 'closures', { score: 0.95, source: 'live-model', testId: 'x' });
      const stored = JSON.parse(Forge.storage.readJson ? JSON.stringify(Forge.storage.readJson('forge.skills.registry', null)) : 'null');
      const pkg = S.exportPackage(['closures', 'js']);
      S.clearAll();
      const imported = S.importPackage(pkg);
      return { storedSkills: stored.skills.length, storedEvidence: stored.evidence.length, pkgSkills: pkg.skills.length, imported: imported.accepted.sort(), hasFn: JSON.stringify(pkg).includes('function'), evidenceAfterClear: S.getEvidence('b1', 'closures').length };
    })()`);
    assert.equal(out.storedSkills, 2);
    assert.equal(out.storedEvidence, 1);
    assert.equal(out.pkgSkills, 2);
    assert.deepEqual(Array.from(out.imported), ['closures@1.2.0', 'js@1.0.0']);
    assert.equal(out.hasFn, false);
    assert.equal(out.evidenceAfterClear, 0, 'packages carry definitions, never evidence');
  } finally {
    rt.destroy();
  }
});
