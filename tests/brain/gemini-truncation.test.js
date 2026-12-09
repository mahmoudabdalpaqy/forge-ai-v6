// tests/brain/gemini-truncation.test.js
// The gateway half of two review findings, run rather than read: a Gemini reply that stopped at MAX_TOKENS must fail loudly
// instead of being handed back as a whole answer, and the key must travel in a header rather than in the request URL.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createForgeRuntime } from '../helpers/fixtures.js';

const brain = {
  brainId: 'eng.coder',
  name: 'eng.coder',
  displayName: 'Coder',
  description: 'Gateway probe.',
  version: '1.0.0',
  brainType: 'engineering',
  category: 'fullstack',
  supportedLanguages: ['javascript'],
  capabilities: ['code.generate'],
  modelRequirements: { preferLocal: true, allowCloud: false, preferredProviders: ['ollama'], fallbackPolicy: 'local-only' },
  toolRequirements: { required: [] },
  runtimeRequirements: { target: 'browser-sandbox', isolationLevel: 'soft-sandbox' },
  permissionProfile: { permissions: ['model.invoke'] },
  inputSchema: { type: 'object' },
  outputSchema: { type: 'object' },
};

async function invokeWith(candidate) {
  const seen = [];
  const fetchMock = async (url, init = {}) => {
    const u = String(url);
    seen.push({ url: u, headers: init.headers || {} });
    if (u.includes('generativelanguage.googleapis.com')) {
      return { ok: true, status: 200, json: async () => ({ candidates: [candidate] }) };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
  const rt = createForgeRuntime({ fetch: fetchMock });
  // destroy() clears the timers the runtime installed; without it the test process never exits.
  try {
  const out = await rt.run(`(async () => {
    Forge.brain.registry.register(${JSON.stringify(brain)});
    Forge.brain.permissions.grantPermissions('eng.coder', ['model.invoke']);
    Forge.security.setApiKey(cfg.eps[0], 'AIzaSyTestKeyForTheTruncationProbe123');
    cfg.eps[0].model = 'gemini-2.5-flash';
    const events = [];
    Forge.events.on('model:error', (e) => events.push(String((e && e.code) || '')));
    try {
      const r = await Forge.models.invoke({ brainId: 'eng.coder', providerId: 'gemini', messages: [{ role: 'user', content: 'write the file' }], cloudConsent: true });
      return { ok: Boolean(r && r.ok), content: (r && r.content) || '', code: String((r && r.error && r.error.code) || ''), message: String((r && r.error && r.error.message) || ''), events };
    } catch (e) {
      return { ok: false, content: '', code: String((e && e.code) || ''), message: String((e && e.message) || e), events };
    }
  })()`);
  return { out, seen };
  } finally {
    rt.destroy();
  }
}

test('a Gemini reply stopped at its output limit is refused, not handed back as whole', async () => {
  const { out } = await invokeWith({ content: { parts: [{ text: 'const a = 1;' }] }, finishReason: 'MAX_TOKENS' });
  assert.equal(out.ok, false, 'the call must fail: a cut reply is not an answer');
  assert.match(out.code + ' ' + out.message, /MODEL_REPLY_TRUNCATED|output limit/, 'and it must say why');
  assert.ok(out.events.includes('MODEL_REPLY_TRUNCATED'), 'the failure is announced on the model error channel, not only in the return value');
});

test('a normal Gemini reply still comes back, and the key travels in a header', async () => {
  const { out, seen } = await invokeWith({ content: { parts: [{ text: 'const a = 1;' }] }, finishReason: 'STOP' });
  assert.equal(out.ok, true, 'the ordinary path is untouched');
  assert.equal(out.content, 'const a = 1;');
  const call = seen.find((c) => c.url.includes('generativelanguage.googleapis.com'));
  assert.ok(call, 'the gateway reached Gemini');
  assert.doesNotMatch(call.url, /[?&]key=/, 'the key is not in the URL');
  const h = call.headers || {};
  const sent = typeof h.get === 'function' ? h.get('x-goog-api-key') : (h['x-goog-api-key'] || h['X-Goog-Api-Key']);
  assert.match(String(sent || ''), /AIzaSyTestKeyForTheTruncationProbe123/, 'the key went in the header');
});
