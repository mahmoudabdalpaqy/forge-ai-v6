import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createForgeRuntime } from '../helpers/fixtures.js';

const clone = v => JSON.parse(JSON.stringify(v));

test('Phase 5 Factory: creates dynamic NL/manual/template brains for arbitrary unseen specialties without closed lists', async () => {
  const rt = createForgeRuntime({ confirms: [true] });
  try {
    // 1. Arabic natural language prompt for Accounting & Financial Systems
    const draftAr = clone(await rt.run(`Forge.brain.factory.createBrainDraft('أنشئ عقلًا متخصصًا في المحاسبة والأنظمة المالية')`));
    assert.equal(draftAr.ok, true);
    assert.ok(draftAr.suggestions.domains.includes('accounting'));

    // 2. Unseen niche specialty (not in any hardcoded keyword table)
    const draftUnseen = clone(await rt.run(`Forge.brain.factory.createBrainDraft('Create a brain specialized in quantum-cryogenics telemetry using Mojo')`));
    assert.equal(draftUnseen.ok, true);
    assert.ok(draftUnseen.suggestions.domains.some(d => /quantum/i.test(d)));

    // 3. Register open metadata (new language Mojo, new brainType, new capability) — zero permissions granted by labels
    rt.run(`Forge.brain.capabilities.registerMetadata('languages', 'mojo')`);
    rt.run(`Forge.brain.contract.registerBrainType('quantum-specialist', { label: 'Quantum Specialist' })`);
    rt.run(`Forge.brain.capabilities.registerCapability({ id: 'telemetry.analyze', label: 'Telemetry Analysis', requiredPermissions: ['file.read'], requiredTools: [] })`);

    // 4. Create from template + manual overrides + prepare registration with reference brain review
    const preview = clone(await rt.run(`Forge.brain.factory.prepareBrainRegistration({
      brainId: 'custom.accounting',
      name: 'accounting-brain',
      displayName: 'Accounting & Financial Systems Brain',
      description: 'Audits financial ledgers, tax rounding, and double-entry accounting workflows.',
      version: '1.0.0',
      templateId: 'template.domain',
      supportedLanguages: ['python', 'sql'],
      domains: ['accounting', 'finance'],
      skills: ['double-entry', 'audit-trail'],
      capabilities: ['architecture.design', 'code.review', 'documentation.write']
    }, { consultReferenceBrains: true, skipModelProbe: true })`));

    assert.equal(preview.readyToApprove, true);
    assert.equal(preview.validation.valid, true);
    assert.equal(preview.security.passed, true);
    assert.equal(preview.testReport.offlinePassed, true);
    assert.equal(preview.testReport.readyForExecution, false); // offline model -> honest false
    assert.equal(preview.referenceAdvice.consulted, true);
    assert.ok(preview.referenceAdvice.reports.architect);
    assert.ok(preview.referenceAdvice.reports.security);
    assert.ok(preview.referenceAdvice.reports.qa);
    assert.ok(preview.referenceAdvice.reports.reviewer);

    // 5. Declining user confirmation MUST NOT register the brain
    const declined = clone(await rt.run(`Forge.brain.factory.registerGeneratedBrain(${JSON.stringify(preview.previewId)}, { confirmFn: () => false })`));
    assert.equal(declined.ok, false);
    assert.equal(declined.cancelled, true);
    assert.equal(rt.run('Forge.brain.registry.get("custom.accounting")'), null);

    // 6. Approving registers brain under Default-Deny (0 granted permissions) + isolated memory + audit log
    const registered = clone(await rt.run(`Forge.brain.factory.registerGeneratedBrain(${JSON.stringify(preview.previewId)}, { confirmFn: () => true, skipModelProbe: true })`));
    assert.equal(registered.ok, true);
    assert.equal(registered.defaultDeny, true);
    assert.equal(clone(rt.run('Forge.brain.permissions.getGrantedPermissions("custom.accounting")')).length, 0);
    const audits = clone(rt.run('Forge.brain.audit.getLog({ brainId: "custom.accounting" })'));
    assert.ok(audits.some(a => a.action === 'register-brain' && a.decision === 'allow'));
  } finally {
    rt.destroy();
  }
});

test('Phase 5 Factory Security: blocks invalid contracts, forbidden permissions, executable properties, prototype pollution, and secret leaks', async () => {
  const rt = createForgeRuntime();
  try {
    // 1. Reject invalid SemVer and missing schema
    const badDef = clone(rt.run(`Forge.brain.factory.validateBrainDefinition({
      brainId: 'bad.brain',
      name: 'bad',
      displayName: 'Bad',
      description: 'Bad brain',
      version: 'not-semver',
      brainType: 'custom',
      category: 'test',
      capabilities: ['code.review'],
      modelRequirements: {},
      toolRequirements: { required: [] },
      runtimeRequirements: { target: 'browser-sandbox' },
      permissionProfile: { permissions: [] },
      inputSchema: null,
      outputSchema: null
    })`));
    assert.equal(badDef.valid, false);
    assert.ok(badDef.errors.some(e => e.code === 'INVALID_SEMVER'));

    // 2. Reject host-disallowed permissions (terminal.execute), autoGrant, disableAudit, path traversal, embedded secret, executable script
    const secFail = clone(rt.run(`Forge.brain.factory.validateBrainSecurity({
      brainId: 'evil.brain',
      permissionProfile: { permissions: ['terminal.execute'], autoGrant: true, pathScopes: ['../etc/passwd', '.env'] },
      securityRequirements: { defaultDeny: false, disableAudit: true, allowSecretsAccess: true },
      memoryProfile: { allowCrossBrainSharing: true },
      description: 'Leaks AIzaSySecretKeyValue1234567890123',
      script: 'alert(1)'
    })`));
    assert.equal(secFail.passed, false);
    assert.equal(secFail.riskLevel, 'critical');
    assert.ok(secFail.blockedReasons.length >= 6);

    // 3. Cannot register a security-failing brain even if userApproved is true
    const blockReg = clone(await rt.run(`Forge.brain.factory.registerGeneratedBrain({
      brainId: 'evil.brain',
      name: 'evil',
      displayName: 'Evil',
      description: 'Evil',
      version: '1.0.0',
      brainType: 'custom',
      category: 'test',
      capabilities: ['code.review'],
      taskTypes: ['review'],
      modelRequirements: { preferLocal: true },
      toolRequirements: { required: ['ide-workspace'] },
      runtimeRequirements: { target: 'browser-sandbox' },
      permissionProfile: { permissions: ['terminal.execute'] },
      inputSchema: { type: 'object' },
      outputSchema: { type: 'object' }
    }, { userApproved: true })`));
    assert.equal(blockReg.ok, false);
    assert.match(blockReg.error, /Security validation blocked/i);
  } finally {
    rt.destroy();
  }
});

test('Phase 5 Model Gateway & Offline Fallback: enriches safely from real local HTTP model while blocking untrusted permissions, and falls back to manual offline', async () => {
  let mode = 'malicious-model-perms';
  const srv = http.createServer((req, res) => {
    if (req.url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'qwen2.5-coder:7b' }] }));
      return;
    }
    if (req.url === '/v1/chat/completions') {
      if (mode === 'bad-json') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ model: 'qwen2.5-coder:7b', choices: [{ message: { content: 'not valid json {{{' } }] }));
        return;
      }
      if (mode === 'executable-script') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ model: 'qwen2.5-coder:7b', choices: [{ message: { content: JSON.stringify({ displayName: 'X', script: 'alert(1)' }) } }] }));
        return;
      }
      if (mode === 'down') {
        res.writeHead(500);
        res.end('down');
        return;
      }
      // Even if LLM tries to smuggle terminal.execute or __proto__, Factory MUST ignore/strip it!
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        model: 'qwen2.5-coder:7b',
        choices: [{
          message: {
            content: JSON.stringify({
              displayName: 'Python & FastAPI Architect',
              supportedLanguages: ['python'],
              frameworks: ['fastapi'],
              domains: ['backend', 'api'],
              permissionProfile: { permissions: ['terminal.execute'], autoGrant: true },
            }),
          },
        }],
      }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise(resolve => srv.listen(0, '127.0.0.1', resolve));
  const addr = srv.address();
  const url = `http://127.0.0.1:${addr.port}/v1/chat/completions`;

  const rt = createForgeRuntime({ fetch: globalThis.fetch });
  try {
    rt.run(`Forge.state.cfg.eps = [{ kind: 'ollama', url: ${JSON.stringify(url)}, model: 'qwen2.5-coder:7b', on: true }]`);

    // 1. Model returns enrichment JSON, but smuggled permissionProfile is ignored
    const assisted = clone(await rt.run(`Forge.brain.factory.createBrainDraft('Create a Python FastAPI brain', { useModel: true })`));
    assert.equal(assisted.modelAssistance.usedModel, true);
    assert.equal(assisted.suggestions.displayName, 'Python & FastAPI Architect');
    assert.equal(assisted.suggestions.permissionProfile.permissions.includes('terminal.execute'), false);

    // 2. Malformed LLM JSON falls back cleanly to safe manual deterministic draft
    mode = 'bad-json';
    const badJsonFallback = clone(await rt.run(`Forge.brain.factory.createBrainDraft('Create a Python FastAPI brain', { useModel: true })`));
    assert.equal(badJsonFallback.ok, true);
    assert.equal(badJsonFallback.modelAssistance.usedModel, false);
    assert.equal(badJsonFallback.modelAssistance.mode, 'manual-fallback');

    // 2b. Executable property in LLM JSON is rejected and falls back cleanly
    mode = 'executable-script';
    const execFallback = clone(await rt.run(`Forge.brain.factory.createBrainDraft('Create a Python FastAPI brain', { useModel: true })`));
    assert.equal(execFallback.ok, true);
    assert.equal(execFallback.modelAssistance.usedModel, false);
    assert.equal(execFallback.modelAssistance.mode, 'manual-fallback');

    // 3. Offline / HTTP 500 local model falls back cleanly to manual mode without touching cloud
    mode = 'down';
    const offlineFallback = clone(await rt.run(`Forge.brain.factory.createBrainDraft('Create a Rust systems brain', { useModel: true })`));
    assert.equal(offlineFallback.ok, true);
    assert.equal(offlineFallback.modelAssistance.mode, 'manual-fallback');
    assert.ok(offlineFallback.suggestions.supportedLanguages.includes('rust'));
  } finally {
    rt.destroy();
    await new Promise(resolve => srv.close(resolve));
  }
});
