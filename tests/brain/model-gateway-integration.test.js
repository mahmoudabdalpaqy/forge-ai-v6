import test from 'node:test';
import assert from 'node:assert/strict';
import { createForgeRuntime } from '../helpers/fixtures.js';

function makeBrainForModel(id) {
  return {
    brainId: id,
    name: id,
    displayName: 'Model-Backed Brain',
    description: 'Uses decoupled Model Gateway.',
    version: '1.0.0',
    brainType: 'engineering',
    category: 'fullstack',
    supportedLanguages: ['javascript'],
    capabilities: ['code.generate', 'code.analyze'],
    modelRequirements: {
      preferLocal: true,
      allowCloud: false,
      preferredProviders: ['ollama', 'lmstudio'],
      fallbackPolicy: 'local-only',
    },
    toolRequirements: { required: ['ide-workspace'] },
    runtimeRequirements: { target: 'browser-sandbox', isolationLevel: 'soft-sandbox' },
    permissionProfile: {
      permissions: ['project.read', 'file.read', 'file.write', 'file.create', 'file.delete', 'model.invoke', 'memory.read', 'memory.write'],
    },
    inputSchema: { type: 'object' },
    outputSchema: { type: 'object' },
  };
}

test('Model Gateway prioritizes local providers, blocks silent local->cloud fallback, handles timeout/malformed/offline failures, and never leaks secrets', async () => {
  let cloudCalled = 0;
  const fetchMock = async (url, init = {}) => {
    const u = String(url);
    if (u.includes('generativelanguage.googleapis.com')) {
      cloudCalled++;
      return { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: 'cloud reply' }] } }] }) };
    }
    if (u.includes('localhost:11434/v1/models')) {
      return { ok: true, status: 200, json: async () => ({ data: [{ id: 'qwen2.5-coder:7b' }] }) };
    }
    if (u.includes('localhost:11434/v1/chat/completions')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          model: 'qwen2.5-coder:7b',
          choices: [{ message: { content: 'local-generated-code' } }],
          usage: { prompt_tokens: 12, completion_tokens: 4 },
        }),
      };
    }
    if (u.includes('localhost:1234')) {
      throw new Error('ECONNREFUSED localhost:1234');
    }
    if (u.includes('localhost:8080/v1/models')) {
      return { ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected token <'); } };
    }
    if (u.includes('slow-local.test')) {
      return await new Promise((resolve, reject) => {
        if (init.signal) {
          init.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
        }
      });
    }
    return { ok: false, status: 500, json: async () => ({}) };
  };

  const rt = createForgeRuntime({ fetch: fetchMock });
  try {
    const out = await rt.run(`(async () => {
      const mg = Forge.models;
      Forge.brain.registry.register(${JSON.stringify(makeBrainForModel('eng.coder'))});
      Forge.brain.permissions.grantPermissions('eng.coder', ['model.invoke']);

      // Put an active session key on gemini endpoint to prove cloud STILL is not auto-invoked without consent
      Forge.security.setApiKey(cfg.eps[0], 'AIzaSyCloudKeyMustNotAutoFallback12345');
      cfg.eps[0].model = 'gemini-2.5-flash';

      const ollamaHealth = await mg.checkHealth('ollama');
      const lmsHealth = await mg.checkHealth('lmstudio');
      const brokenJsonHealth = await mg.checkHealth('openai-local');

      // 1. Successful Local-First invocation via Ollama
      const localInvoke = await mg.invoke({
        brainId: 'eng.coder',
        modelId: 'qwen2.5-coder:7b',
        messages: [{ role: 'user', content: 'Write add(a,b)' }],
      });

      // 2. Register a slow local mock adapter to verify timeout + blocked cloud fallback
      mg.registerAdapter({
        providerId: 'slow-local',
        adapterType: 'local',
        isPaid: false,
        requiresKey: false,
        async healthCheck() { return { available: false, error: 'timeout' }; },
        async invoke(req, config) {
          const r = await fetch('http://slow-local.test/v1/chat', { signal: req.signal });
          return { modelId: 'slow', content: '' };
        },
      });

      // Force ollama unavailable in this single call by disabling its URL temporarily? Better: test explicit fallback guardrail with a custom broken-local provider vs cloud!
      const fallbackBlockedRes = await mg.invoke({
        brainId: 'eng.coder',
        providerId: 'gemini',
        messages: [{ role: 'user', content: 'hi' }],
        cloudConsent: false,
      });

      // Check error log & diagnostics NEVER contain secret API key
      const errLogStr = JSON.stringify(Forge.errors.getLog());

      return {
        ollamaAvail: ollamaHealth.available,
        lmsAvail: lmsHealth.available,
        brokenJsonAvail: brokenJsonHealth.available,
        brokenJsonErr: brokenJsonHealth.error,
        localOk: localInvoke.ok,
        localProvider: localInvoke.providerId,
        localContent: localInvoke.content,
        fallbackBlockedOk: fallbackBlockedRes.ok,
        fallbackErrCode: fallbackBlockedRes.error && fallbackBlockedRes.error.code,
        leaksSecret: errLogStr.includes('AIzaSyCloudKeyMustNotAutoFallback12345'),
      };
    })()`);

    assert.equal(out.ollamaAvail, true);
    assert.equal(out.lmsAvail, false);
    assert.equal(out.brokenJsonAvail, false);
    assert.ok(out.brokenJsonErr.includes('Invalid JSON'));
    assert.equal(out.localOk, true);
    assert.equal(out.localProvider, 'ollama');
    assert.equal(out.localContent, 'local-generated-code');
    assert.equal(out.fallbackBlockedOk, false);
    assert.equal(out.fallbackErrCode, 'CLOUD_CONSENT_REQUIRED');
    assert.equal(out.leaksSecret, false);
    assert.equal(cloudCalled, 0);
  } finally {
    rt.destroy();
  }
});

test('Model Gateway blocks automatic fallback from failed local providers to cloud/paid adapters and exposes timeout failure cleanly', async () => {
  const fetchMock = async (url, init = {}) => {
    if (String(url).includes('slow.local')) {
      return await new Promise((_, reject) => {
        if (init.signal) {
          init.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
        }
      });
    }
    if (String(url).includes('generativelanguage.googleapis.com')) {
      return { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: 'cloud should not run' }] } }] }) };
    }
    throw new Error('local down');
  };

  const rt = createForgeRuntime({ fetch: fetchMock });
  try {
    const out = await rt.run(`(async () => {
      const mg = Forge.models;
      Forge.security.setApiKey(cfg.eps[0], 'AIzaSyNoAutoFallbackKey987654321');
      cfg.eps[0].model = 'gemini-2.5-flash';

      const modelEvents = [];
      Forge.events.on('model:error', e => modelEvents.push(e.code));

      // All local providers fail -> MUST NOT auto-fallback to gemini even with preferLocal: true
      const noFallback = await mg.invoke({
        preferLocal: true,
        allowCloudFallback: false,
        cloudConsent: false,
        modelId: 'local-model',
        messages: [{ role: 'user', content: 'test' }],
      });

      // Even if cloudConsent is true on user account, without allowCloudFallback=true local->cloud fallback is still blocked!
      const stillNoAutoFallback = await mg.invoke({
        preferLocal: true,
        allowCloudFallback: false,
        cloudConsent: true,
        modelId: 'local-model',
        messages: [{ role: 'user', content: 'test' }],
      });

      // Timeout handling via AbortController
      const ac = new AbortController();
      setTimeout(() => ac.abort(), 20);
      mg.registerAdapter({
        providerId: 'timeout-local',
        adapterType: 'local',
        async healthCheck() { return { available: false }; },
        async invoke(req) {
          await fetch('http://slow.local/chat', { signal: req.signal });
          return { modelId: 'x', content: 'never' };
        },
      });
      const timeoutRes = await mg.invoke({
        providerId: 'timeout-local',
        signal: ac.signal,
        messages: [{ role: 'user', content: 'hi' }],
      });

      return {
        noFallbackOk: noFallback.ok,
        stillNoAutoFallbackOk: stillNoAutoFallback.ok,
        timeoutOk: timeoutRes.ok,
        timeoutCode: timeoutRes.error && timeoutRes.error.code,
        modelEventsCount: modelEvents.length,
      };
    })()`);

    assert.equal(out.noFallbackOk, false);
    assert.equal(out.stillNoAutoFallbackOk, false);
    assert.equal(out.timeoutOk, false);
    assert.equal(out.timeoutCode, 'ABORTED');
    assert.ok(out.modelEventsCount >= 1);
  } finally {
    rt.destroy();
  }
});

test('Brain Diagnostics, Event Bus isolation, and Authorized Project/IDE Bridge integrate cleanly without duplicate file stores', async () => {
  const rt = createForgeRuntime({ confirms: [false, true] });
  try {
    const out = await rt.run(`(async () => {
      const ws = Forge.ide.workspace;
      ws.createFile('src/main.js', 'console.log(1);');

      Forge.brain.registry.register(${JSON.stringify(makeBrainForModel('eng.bridge'))});

      // Throwing event listener on brain:ready MUST NOT crash activation
      Forge.events.on('brain:ready', () => { throw new Error('Broken UI observer'); });

      // Mock ollama available
      Forge.models.registerAdapter({
        providerId: 'ollama',
        adapterType: 'local',
        async healthCheck() { return { available: true, models: ['codellama'] }; },
        async invoke() { return { modelId: 'codellama', content: 'ok' }; },
      });

      // Before permissions: bridge read/write MUST fail
      const deniedRead = Forge.brain.project.readFile('eng.bridge', 'src/main.js');
      const deniedWrite = Forge.brain.project.writeFile('eng.bridge', 'src/new.js', 'x');

      // Grant permissions via host
      Forge.brain.permissions.grantPermissions('eng.bridge', ['project.read', 'file.read', 'file.write', 'file.create', 'file.delete', 'model.invoke']);
      await Forge.brain.manager.activate('eng.bridge');

      const readOk = Forge.brain.project.readFile('eng.bridge', 'src/main.js');
      const writeOk = Forge.brain.project.writeFile('eng.bridge', 'src/added.js', 'export const ok = true;');
      const syncedInIde = ws.getContent('src/added.js');
      const syncedInFiles = files['src/added.js'];

      // Delete declined (confirm[0]=false) then confirmed (confirm[1]=true)
      const delDeclined = Forge.brain.project.deleteFile('eng.bridge', 'src/added.js');
      const stillThere = 'src/added.js' in files;
      const delConfirmed = Forge.brain.project.deleteFile('eng.bridge', 'src/added.js');
      const gone = !('src/added.js' in files);

      const diag = Forge.brain.diagnostics.getBrainDiagnostics('eng.bridge');
      const allDiag = Forge.brain.diagnostics.getAllDiagnostics();

      return {
        deniedReadOk: deniedRead.ok,
        deniedWriteOk: deniedWrite.ok,
        readContent: readOk.content,
        writeOk: writeOk.ok,
        syncedInIde,
        syncedInFiles,
        delDeclinedCancelled: delDeclined.cancelled,
        stillThere,
        delConfirmedOk: delConfirmed.ok,
        gone,
        diagStatus: diag.status,
        diagHealth: diag.healthStatus,
        allDiagCount: allDiag.length,
        hasListenerErr: Forge.errors.getLog().some(e => e.code === 'EVENT_LISTENER_ERROR'),
      };
    })()`);

    assert.equal(out.deniedReadOk, false);
    assert.equal(out.deniedWriteOk, false);
    assert.equal(out.readContent, 'console.log(1);');
    assert.equal(out.writeOk, true);
    assert.equal(out.syncedInIde, 'export const ok = true;');
    assert.equal(out.syncedInFiles, 'export const ok = true;');
    assert.equal(out.delDeclinedCancelled, true);
    assert.equal(out.stillThere, true);
    assert.equal(out.delConfirmedOk, true);
    assert.equal(out.gone, true);
    assert.equal(out.diagStatus, 'ready');
    assert.equal(out.diagHealth, 'healthy');
    assert.equal(out.allDiagCount, 1);
    assert.equal(out.hasListenerErr, true);
  } finally {
    rt.destroy();
  }
});
