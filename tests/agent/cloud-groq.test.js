// The Groq half: the key stays in one header, a 429 is a window that is waited out a bounded number of times, and the
// accounting matches what the provider says it billed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeGroqModel, retryAfterMs, GROQ_URL } from '../../scripts/agent/cloud-groq.mjs';

const ok = (content, extra = {}) => ({
  ok: true, status: 200,
  json: async () => ({ choices: [{ message: { content }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30, ...extra } }),
});
const rateLimited = (message, headers = {}) => ({ ok: false, status: 429, headers: { get: (k) => headers[k.toLowerCase()] ?? null }, text: async () => JSON.stringify({ error: { message } }) });

test('groq: the key travels in one header, never in the URL or the body', async () => {
  let seen = null;
  const fake = async (url, init) => { seen = { url, init }; return ok('{"done":true}'); };
  const model = makeGroqModel({ apiKey: 'k-SECRET-123', fetchImpl: fake });
  const out = await model([{ role: 'system', content: 's' }, { role: 'user', content: 'u' }]);
  assert.equal(out, '{"done":true}');
  assert.equal(seen.url, GROQ_URL);
  assert.ok(!seen.url.includes('k-SECRET-123'), 'the key is not in the URL');
  assert.ok(!String(seen.init.body).includes('k-SECRET-123'), 'the key is not in the body');
  assert.equal(seen.init.headers.authorization, 'Bearer k-SECRET-123');
  assert.equal(JSON.parse(seen.init.body).messages[0].role, 'system', 'the system prompt stays a turn, as this endpoint takes it');
});

test('groq: a 429 is waited out for as long as the provider asks and the call then succeeds', async () => {
  const waits = [];
  let n = 0;
  const fake = async () => (++n === 1 ? rateLimited('Rate limit reached on tokens per minute. Please try again in 2.5s.') : ok('{"tool":"write_file"}'));
  const model = makeGroqModel({ apiKey: 'k', fetchImpl: fake, sleep: async (ms) => { waits.push(ms); } });
  const out = await model([{ role: 'user', content: 'go' }]);
  assert.equal(out, '{"tool":"write_file"}');
  assert.deepEqual(waits, [2500], 'the wait comes from the provider sentence');
  assert.equal(model.usage().retries, 1);
  assert.equal(model.usage().waited_ms, 2500);
  assert.equal(model.usage().calls, 1, 'only the successful call is counted as a call');
});

test('groq: the retry-after header wins over the sentence when both are there', () => {
  assert.equal(retryAfterMs({ get: () => '7' }, 'Please try again in 2s.'), 7000);
  assert.equal(retryAfterMs({ get: () => null }, 'Please try again in 1500ms.'), 1500);
  assert.equal(retryAfterMs({ get: () => null }, 'nothing useful'), 20000, 'a fallback when the provider names no time');
  assert.equal(retryAfterMs({ get: () => '0' }, ''), 1000, 'never a pointless retry');
  assert.equal(retryAfterMs({ get: () => '600' }, ''), 60000, 'never parked longer than a minute');
});

test('groq: the retries are bounded, and the refusal that ends them says so', async () => {
  let calls = 0;
  const fake = async () => { calls++; return rateLimited('Rate limit reached. Please try again in 1s.'); };
  const model = makeGroqModel({ apiKey: 'k', fetchImpl: fake, maxRetries: 3, sleep: async () => {} });
  await assert.rejects(() => model([{ role: 'user', content: 'go' }]), /HTTP 429 4 time\(s\) and the retries are spent/);
  assert.equal(calls, 4, 'the first call plus three retries, and then it stops');
});

test('groq: a reasoning model\'s thinking tokens are counted, and the finish reason is kept', async () => {
  const fake = async () => ok('{"done":true}', { completion_tokens_details: { reasoning_tokens: 89 } });
  const model = makeGroqModel({ apiKey: 'k', fetchImpl: fake });
  await model([{ role: 'user', content: 'go' }]);
  assert.equal(model.usage().thinking_tokens, 89);
  assert.equal(model.lastFinish(), 'stop');
  assert.equal(model.model(), 'openai/gpt-oss-120b');
  assert.equal(model.provider(), 'groq');
});

test('groq: a connection that dies is a transport failure, not a quota refusal', async () => {
  const fake = async () => { const e = new Error('fetch failed'); e.cause = { code: 'ECONNRESET' }; throw e; };
  const model = makeGroqModel({ apiKey: 'k', fetchImpl: fake });
  await assert.rejects(() => model([{ role: 'user', content: 'go' }]), /ECONNRESET[\s\S]*transport failure/);
});
