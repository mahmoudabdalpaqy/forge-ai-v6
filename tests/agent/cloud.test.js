// The cloud half: the key travels in a header, never in a URL or a body, and the reply is turned back into text.
import test from 'node:test';
import assert from 'node:assert/strict';
import { toGemini, makeGeminiModel, listCloudModels, orderCloudModels, thinkingFor, GEMINI_URL, CLOUD_MODELS, CLOUD_MODELS_URL } from '../../scripts/agent/cloud.mjs';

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

test('cloud: the finish reason of each answer is counted, and the last one is reported', async () => {
  const fake = async () => ({ ok: true, status: 200, json: async () => ({ candidates: [{ finishReason: 'MALFORMED_FUNCTION_CALL', content: { parts: [{ text: '{"tool":"run_check","args":{}}' }] } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 } }) });
  const model = makeGeminiModel({ apiKey: 'k', models: ['m'], fetchImpl: fake });
  await model([{ role: 'user', content: 'u' }]);
  await model([{ role: 'user', content: 'u' }]);
  assert.equal(model.lastFinish(), 'MALFORMED_FUNCTION_CALL');
  assert.deepEqual(model.usage().finish_reasons, { MALFORMED_FUNCTION_CALL: 2 });
});

test('cloud: an answer with no text is an empty reply that keeps its finish reason, not a row-ending error', async () => {
  const fake = async () => ({ ok: true, status: 200, json: async () => ({ candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [] } }] }) });
  const model = makeGeminiModel({ apiKey: 'k', models: ['m'], fetchImpl: fake });
  assert.equal(await model([{ role: 'user', content: 'u' }]), '', 'the loop can ask again instead of the row dying');
  assert.equal(model.lastFinish(), 'MAX_TOKENS');
  assert.deepEqual(model.usage().finish_reasons, { MAX_TOKENS: 1 });
});

test('cloud: the output cap leaves room for a whole file, because a small cap only buys a truncated answer', async () => {
  let body = null;
  const fake = async (u, init) => { body = JSON.parse(init.body); return { ok: true, status: 200, json: async () => ({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '{}' }] } }] }) }; };
  const model = makeGeminiModel({ apiKey: 'k', models: ['m'], fetchImpl: fake });
  await model([{ role: 'user', content: 'u' }]);
  assert.ok(body.generationConfig.maxOutputTokens >= 8192, 'a file write does not fit in 2048 tokens: measured MAX_TOKENS on 2026-12-12');
});

test('cloud: a connection that dies is reported as a transport failure, not as a refusal', async () => {
  const dropped = async () => { const e = new TypeError('fetch failed'); e.cause = { code: 'UND_ERR_SOCKET' }; throw e; };
  const model = makeGeminiModel({ apiKey: 'k', models: ['gemini-3.5-flash'], fetchImpl: dropped });
  await assert.rejects(() => model([{ role: 'user', content: 'u' }]), (e) => {
    assert.match(e.message, /did not complete/, 'it says the request did not complete');
    assert.match(e.message, /UND_ERR_SOCKET/, 'it keeps the underlying cause');
    assert.match(e.message, /transport failure/, 'it names the class of failure');
    assert.doesNotMatch(e.message, /HTTP 429/, 'it does not invent a status the provider never sent');
    return true;
  });
});

test('cloud: a refused call is an error, and an answer with no candidate is an empty reply that keeps its reason', async () => {
  const bad = makeGeminiModel({ apiKey: 'k', fetchImpl: async () => ({ ok: false, status: 429, json: async () => ({}) }) });
  await assert.rejects(() => bad([{ role: 'user', content: 'u' }]), /HTTP 429/);
  const empty = makeGeminiModel({ apiKey: 'k', models: ['m'], fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ candidates: [] }) }) });
  assert.equal(await empty([{ role: 'user', content: 'u' }]), '', 'the loop asks again rather than the row dying here');
  assert.equal(empty.lastFinish(), 'UNKNOWN', 'a provider that names no reason is recorded as unknown, not as clean');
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
  const model = makeGeminiModel({ apiKey: 'k', fetchImpl: fake, model: 'gemini-3.5-flash' });
  assert.deepEqual(model.usage(), { calls: 0, prompt_tokens: 0, output_tokens: 0, thinking_tokens: 0, total_tokens: 0, finish_reasons: {} });
  await model([{ role: 'user', content: 'u' }]);
  await model([{ role: 'user', content: 'u' }]);
  // A fake that names no finish reason is recorded as UNKNOWN rather than dropped: a missing field is not a clean answer.
  assert.deepEqual(model.usage(), { calls: 2, prompt_tokens: 300, output_tokens: 60, thinking_tokens: 0, total_tokens: 360, finish_reasons: { UNKNOWN: 2 } });
});

// A retired model name is the failure that made this list exist: on 2026-12-10 gemini-2.0-flash answered HTTP 404 "no
// longer available to new users" for a fresh key, and the row died in 180ms with no useful cause. These two tests pin
// the fallback and the message.
test('cloud: a retired model name falls through to the next one that answers', async () => {
  const seen = [];
  const fake = async (url) => {
    seen.push(url);
    if (url.includes('gemini-2.0-flash')) {
      return { ok: false, status: 404, text: async () => JSON.stringify({ error: { message: 'This model models/gemini-2.0-flash is no longer available to new users. Please update your code to use models/gemini-3.5-flash-lite.' } }) };
    }
    return { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] }) };
  };
  const model = makeGeminiModel({ apiKey: 'k', models: ['gemini-2.0-flash', 'gemini-3.5-flash'], fetchImpl: fake });
  assert.equal(await model([{ role: 'user', content: 'u' }]), 'ok');
  assert.equal(model.model(), 'gemini-3.5-flash', 'the run reports the name that answered, not the one it asked for');
  assert.equal(model.dead()[0].name, 'gemini-2.0-flash', 'and records the dead one');
  await model([{ role: 'user', content: 'u' }]);
  assert.equal(seen.filter((u) => u.includes('gemini-2.0-flash')).length, 1, 'the dead name is not tried again on the next call');
});

test('cloud: when every name is dead the error names each one and the live ones', async () => {
  const fake = async () => ({ ok: false, status: 404, text: async () => JSON.stringify({ error: { message: 'This model is no longer available to new users.' } }) });
  const model = makeGeminiModel({ apiKey: 'k', models: ['gemini-2.0-flash', 'gemini-2.5-flash'], fetchImpl: fake });
  await assert.rejects(() => model([{ role: 'user', content: 'u' }]), (e) =>
    /this model name is dead/.test(e.message)
    && /gemini-2\.0-flash/.test(e.message) && /gemini-2\.5-flash/.test(e.message)
    && /gemini-3\.5-flash/.test(e.message), 'the error names the dead names and the ones that answered');
});

// The rows ask the provider what the key can use, the same way the app's Settings picker does, so a rename is a data
// change. The fixed list is only the fallback for a list that cannot be read.
test('cloud: the provider list is filtered to generateContent and ordered preferred-first', async () => {
  const fake = async (url) => {
    assert.ok(url.startsWith(CLOUD_MODELS_URL) && url.includes('pageSize='), 'the documented models endpoint');
    return { ok: true, status: 200, json: async () => ({ models: [
      { name: 'models/gemini-9-flash', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/text-embedding-004', supportedGenerationMethods: ['embedContent'] },
      { name: 'models/gemini-3.5-flash-lite', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemma-4-31b-it', supportedGenerationMethods: ['generateContent'] },
    ] }) };
  };
  const names = await listCloudModels({ apiKey: 'k', fetchImpl: fake });
  assert.deepEqual(names, ['gemini-3.5-flash-lite', 'gemini-9-flash', 'gemma-4-31b-it'],
    'the preferred free name leads, the embedding model is dropped, and an unknown live name is kept');
  assert.deepEqual(orderCloudModels(['b', 'gemini-3.5-flash-lite']), ['gemini-3.5-flash-lite', 'b']);
});

test('cloud: with no model named, the run asks the provider and uses a name the key really has', async () => {
  const seen = [];
  const fake = async (url) => {
    seen.push(url);
    if (url.includes('pageSize=')) {
      return { ok: true, status: 200, json: async () => ({ models: [{ name: 'models/gemini-9-flash', supportedGenerationMethods: ['generateContent'] }] }) };
    }
    return { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: 'live' }] } }] }) };
  };
  const model = makeGeminiModel({ apiKey: 'k', fetchImpl: fake });
  assert.equal(await model([{ role: 'user', content: 'u' }]), 'live');
  assert.equal(model.model(), 'gemini-9-flash', 'the name that answered came from the provider list');
  assert.ok(seen[1].includes('gemini-9-flash'), 'and it is the name the completion was sent to');
  await model([{ role: 'user', content: 'u' }]);
  assert.equal(seen.filter((u) => u.includes('pageSize=')).length, 1, 'the list is fetched once per run, not per call');
});

test('cloud: a list that cannot be read falls back to the ordered candidates', async () => {
  const seen = [];
  const fake = async (url) => {
    seen.push(url);
    if (url.includes('pageSize=')) return { ok: false, status: 500, text: async () => '{}' };
    return { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: 'fell back' }] } }] }) };
  };
  const model = makeGeminiModel({ apiKey: 'k', fetchImpl: fake });
  assert.equal(await model([{ role: 'user', content: 'u' }]), 'fell back');
  assert.equal(model.model(), CLOUD_MODELS[0], 'the first fixed candidate is what answers when the list is unreadable');
  assert.ok(seen[seen.length - 1].includes(CLOUD_MODELS[0]));
});

test('cloud: no thinking level is sent unless a caller asks for one', () => {
  assert.equal(thinkingFor('gemini-3.5-flash'), null, 'LOW was measured on 2026-12-12 and broke the action JSON three times out of three');
  assert.equal(thinkingFor('gemini-3.5-flash', ''), null);
  assert.deepEqual(thinkingFor('gemini-3.5-flash', 'LOW'), { thinkingLevel: 'LOW' });
  assert.deepEqual(thinkingFor('gemini-4-neon', 'HIGH'), { thinkingLevel: 'HIGH' });
  assert.equal(thinkingFor('gemini-2.5-flash', 'LOW'), null, 'the parameter is an error on 2.5 and earlier');
  assert.equal(thinkingFor('', 'LOW'), null);
  assert.deepEqual(thinkingFor('gemini-3.5-flash', 'SILLY'), { thinkingLevel: 'MEDIUM' }, 'an unknown level falls back rather than being sent');
});

test('cloud: a request carries the thinking level only when one was asked for', async () => {
  const bodies = [];
  const fake = async (u, init) => { bodies.push(JSON.parse(init.body)); return { ok: true, status: 200, json: async () => ({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '{}' }] } }] }) }; };
  await makeGeminiModel({ apiKey: 'k', models: ['gemini-3.5-flash'], fetchImpl: fake })([{ role: 'user', content: 'u' }]);
  assert.equal(bodies[0].generationConfig.thinkingConfig, undefined);
  await makeGeminiModel({ apiKey: 'k', models: ['gemini-3.5-flash'], thinkingLevel: 'LOW', fetchImpl: fake })([{ role: 'user', content: 'u' }]);
  assert.deepEqual(bodies[1].generationConfig.thinkingConfig, { thinkingLevel: 'LOW' });
});

test('cloud: thinking tokens are counted next to the answer they paid for', async () => {
  const fake = async () => ({ ok: true, status: 200, json: async () => ({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '{}' }] } }], usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 40, thoughtsTokenCount: 900, totalTokenCount: 1040 } }) });
  const model = makeGeminiModel({ apiKey: 'k', models: ['gemini-3.5-flash'], fetchImpl: fake });
  await model([{ role: 'user', content: 'u' }]);
  assert.deepEqual(model.usage(), { calls: 1, prompt_tokens: 100, output_tokens: 40, thinking_tokens: 900, total_tokens: 1040, finish_reasons: { STOP: 1 } });
});
