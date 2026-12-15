// The capacity probe has to tell three things apart: a provider that answers every call, one that answers a few and then
// throttles, and one that never answers at all. A probe that averaged those together would call a dying provider fine.
import test from 'node:test';
import assert from 'node:assert/strict';
import { runProbe, makeTurn } from '../../scripts/agent/capacity-probe.mjs';

const answer = (content) => ({ status: 200, text: async () => JSON.stringify({ choices: [{ message: { content } }] }) });
const body = (opts) => JSON.parse(opts.body);

test('capacity: ten sequential calls in one conversation all come back, and the conversation grows each turn', async () => {
  const seen = [];
  const fetchImpl = async (_url, opts) => { seen.push(body(opts)); return answer('{"tool":"append_file","args":{"path":"vpn/socks5.py","content":"# part"}}'); };
  const r = await runProbe({ baseUrl: 'https://example.test/v1/chat/completions', model: 'm', key: 'k', calls: 10, fetchImpl });
  assert.equal(r.passed, true);
  assert.equal(r.ok, 10);
  assert.equal(r.stoppedAt, null);
  assert.deepEqual(r.errors, []);
  assert.equal(seen.length, 10, 'one request per turn');
  assert.equal(seen[0].messages.length, 2, 'system and the task');
  assert.equal(seen[9].messages.length, 20, 'nine answers and nine results sit in front of the last turn');
  assert.equal(seen[0].messages[1].content, makeTurn(0));
  assert.equal(seen[1].messages[2].role, 'assistant', 'the previous answer is carried forward');
});

test('capacity: a provider that answers three and then throttles is reported where it died, not averaged', async () => {
  let n = 0;
  const fetchImpl = async () => {
    n++;
    if (n <= 3) return answer('{"tool":"append_file","args":{"path":"vpn/socks5.py","content":"# part"}}');
    return { status: 503, text: async () => JSON.stringify({ error: { message: 'This model is currently experiencing high demand.' } }) };
  };
  const r = await runProbe({ baseUrl: 'https://example.test/v1/chat/completions', model: 'm', key: 'k', calls: 10, fetchImpl });
  assert.equal(r.passed, false);
  assert.equal(r.ok, 3);
  assert.equal(r.stoppedAt, 4, 'the probe stops at the first failed call instead of hammering on');
  assert.match(r.errors[0], /HTTP 503/);
  assert.match(r.errors[0], /high demand/);
});

test('capacity: a transport failure is reported as a transport failure, with the underlying cause', async () => {
  const fetchImpl = async () => { const e = new Error('The operation was aborted due to timeout'); e.cause = { code: 'UND_ERR_CONNECT_TIMEOUT' }; throw e; };
  const r = await runProbe({ baseUrl: 'https://example.test/v1/chat/completions', model: 'm', key: 'k', calls: 10, fetchImpl });
  assert.equal(r.passed, false);
  assert.equal(r.stoppedAt, 1);
  assert.match(r.errors[0], /^transport:/);
  assert.match(r.errors[0], /UND_ERR_CONNECT_TIMEOUT/);
});

test('capacity: an empty answer is a failure, not a success with zero characters', async () => {
  const fetchImpl = async () => answer('');
  const r = await runProbe({ baseUrl: 'https://example.test/v1/chat/completions', model: 'm', key: 'k', calls: 3, fetchImpl });
  assert.equal(r.passed, false);
  assert.equal(r.ok, 0);
  assert.equal(r.stoppedAt, 1);
});
