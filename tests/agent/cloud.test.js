// The cloud half: the key travels in a header, never in a URL or a body, and the reply is turned back into text.
import test from 'node:test';
import assert from 'node:assert/strict';
import { toGemini, makeGeminiModel, GEMINI_URL } from '../../scripts/agent/cloud.mjs';

test('cloud: the system prompt is systemInstruction and the turns keep their roles', () => {
  const g = toGemini([{ role: 'system', content: 'be terse' }, { role: 'user', content: 'hi' }, { role: 'assistant', content: 'hello' }]);
  assert.equal(g.systemInstruction.parts[0].text, 'be terse');
  assert.deepEqual(g.contents.map((c) => c.role), ['user', 'model']);
  assert.equal(g.contents[0].parts[0].text, 'hi');
});

test('cloud: the key goes in the header, never in the URL or the body', async () => {
  let seen = null;
  const fake = async (url, init) => { seen = { url, init }; return { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: '{"done":true}' }] } }] }) }; };
  const model = makeGeminiModel({ apiKey: 'k-SECRET-123', fetchImpl: fake });
  const out = await model([{ role: 'system', content: 's' }, { role: 'user', content: 'u' }]);
  assert.equal(out, '{"done":true}');
  assert.ok(seen.url.startsWith(GEMINI_URL), 'the documented endpoint');
  assert.ok(!seen.url.includes('k-SECRET-123'), 'the key is not in the URL');
  assert.ok(!String(seen.init.body).includes('k-SECRET-123'), 'the key is not in the body');
  assert.equal(seen.init.headers['x-goog-api-key'], 'k-SECRET-123', 'the key travels in one header');
});

test('cloud: a failed call and an empty answer are errors, not silent passes', async () => {
  const bad = makeGeminiModel({ apiKey: 'k', fetchImpl: async () => ({ ok: false, status: 429, json: async () => ({}) }) });
  await assert.rejects(() => bad([{ role: 'user', content: 'u' }]), /HTTP 429/);
  const empty = makeGeminiModel({ apiKey: 'k', fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ candidates: [] }) }) });
  await assert.rejects(() => empty([{ role: 'user', content: 'u' }]), /no text/);
  assert.throws(() => makeGeminiModel({}), /needs a key/);
});

test('cloud: what the run cost comes from the API usage metadata, not an estimate', async () => {
  let n = 0;
  const fake = async () => {
    n++;
    return { ok: true, status: 200, json: async () => ({
      candidates: [{ content: { parts: [{ text: '{"done":true}' }] } }],
      usageMetadata: { promptTokenCount: 100 * n, candidatesTokenCount: 20 * n, totalTokenCount: 120 * n },
    }) };
  };
  const model = makeGeminiModel({ apiKey: 'k', fetchImpl: fake });
  assert.deepEqual(model.usage(), { calls: 0, prompt_tokens: 0, output_tokens: 0, total_tokens: 0 });
  await model([{ role: 'user', content: 'u' }]);
  await model([{ role: 'user', content: 'u' }]);
  assert.deepEqual(model.usage(), { calls: 2, prompt_tokens: 300, output_tokens: 60, total_tokens: 360 });
});
