// A row that starts on one provider and finishes on another is not the same result as a row that stayed on one, so the
// chain has to record the switch, keep using the new provider, and still report one honest total.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeCloudChain } from '../../scripts/agent/cloud-chain.mjs';

const provider = (name, answer, usage = {}) => {
  const fn = async () => {
    if (answer instanceof Error) throw answer;
    return answer;
  };
  fn.provider = () => name;
  fn.model = () => name + '-model';
  fn.lastFinish = () => 'stop';
  fn.usage = () => ({ calls: 1, prompt_tokens: 10, output_tokens: 5, thinking_tokens: 0, total_tokens: 15, finish_reasons: { stop: 1 }, ...usage });
  return { name, fn };
};

test('chain: the primary answers, nothing changes, and the total is the primary\'s', async () => {
  const chain = makeCloudChain([provider('groq', 'a'), provider('gemini', 'b')]);
  assert.equal(await chain([{ role: 'user', content: 'go' }]), 'a');
  assert.equal(chain.provider(), 'groq');
  assert.equal(chain.changed(), false);
  assert.deepEqual(chain.switches(), []);
  assert.equal(chain.usage().calls, 2, 'both providers\' own counters are merged, and each one counted its single call');
});

test('chain: a failing primary hands the same call to the fallback, and the switch is recorded with its reason', async () => {
  const chain = makeCloudChain([provider('groq', new Error('the Groq model answered HTTP 429 4 time(s) and the retries are spent')), provider('gemini', 'b')]);
  assert.equal(await chain([{ role: 'user', content: 'go' }]), 'b', 'the call still gets an answer');
  assert.equal(chain.provider(), 'gemini');
  assert.equal(chain.changed(), true);
  const s = chain.switches()[0];
  assert.equal(s.from, 'groq');
  assert.equal(s.to, 'gemini');
  assert.equal(s.at_call, 1);
  assert.match(s.reason, /429/);
});

test('chain: once it has switched, later calls go straight to the new provider', async () => {
  let groqCalls = 0;
  const groq = provider('groq', new Error('down'));
  const counting = { name: 'groq', fn: async () => { groqCalls++; throw new Error('down'); } };
  counting.fn.provider = groq.fn.provider;
  const chain = makeCloudChain([counting, provider('gemini', 'b')]);
  await chain([{ role: 'user', content: '1' }]);
  await chain([{ role: 'user', content: '2' }]);
  await chain([{ role: 'user', content: '3' }]);
  assert.equal(groqCalls, 1, 'the dead provider is not retried on every later call');
  assert.equal(chain.switches().length, 1, 'and the switch is recorded once');
});

test('chain: when every provider fails, the caller sees the last error rather than a quiet empty answer', async () => {
  const chain = makeCloudChain([provider('groq', new Error('groq down')), provider('gemini', new Error('gemini down'))]);
  await assert.rejects(() => chain([{ role: 'user', content: 'go' }]), /gemini down/);
  assert.equal(chain.switches().length, 1, 'the attempt to switch is still on the record');
});
