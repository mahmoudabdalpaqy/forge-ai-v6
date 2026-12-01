// P7 slice 1 (ADR-P7-01): the contract's vocabulary is closed and no constructor can escape the table.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  STATES, CODES, ALL_CODES, stateOfCode, served, refused, unavailable, unverified, isResult,
} from '../../packages/model/contract.js';

const byState = { refused, unavailable, unverified };

test('model contract: the table holds 22 unique codes across three states, and every code is reachable through its constructor', () => {
  assert.equal(ALL_CODES.length, 22);
  assert.equal(new Set(ALL_CODES).size, 22, 'no duplicate code');
  for (const state of Object.keys(CODES)) {
    assert.ok(CODES[state].length > 0, `${state} has codes`);
    for (const code of CODES[state]) {
      const r = byState[state](code, `reached ${code}`);
      assert.equal(r.state, state);
      assert.equal(r.code, code);
      assert.equal(stateOfCode(code), state);
      assert.ok(isResult(r), `${code} produces a valid result`);
    }
  }
  assert.equal(STATES.length, 4);
});

test('model contract: a code cannot be used in the wrong state, and an unknown code cannot be constructed at all', () => {
  assert.throws(() => refused('E_CORS', 'wrong state'), /not a refused code/);
  assert.throws(() => unavailable('E_NO_LOCAL_MODEL', 'wrong state'), /not a unavailable code/);
  assert.throws(() => unverified('E_STREAM_TIMEOUT', 'wrong state'), /not a unverified code/);
  for (const make of Object.values(byState)) assert.throws(() => make('E_NOT_IN_THE_TABLE', 'invented'), /not a \w+ code/);
  assert.equal(stateOfCode('E_NOT_IN_THE_TABLE'), null);
});

test('model contract: every non-served result carries exactly one code and a reason', () => {
  for (const state of Object.keys(CODES)) {
    const r = byState[state](CODES[state][0], 'because');
    assert.equal(Object.keys(r).filter((k) => k === 'code').length, 1, 'exactly one code field');
    assert.equal(typeof r.reason, 'string');
    assert.throws(() => byState[state](CODES[state][0], '   '), /reason is required/, 'a blank reason is refused');
  }
});

test('model contract: served requires the endpoint, both model ids and non-empty content', () => {
  const base = { endpoint: 'http://127.0.0.1:11434/v1', requestedModelId: 'llama3', servedModelId: 'llama3', content: 'hi' };
  assert.equal(served(base).state, 'served');
  assert.throws(() => served({ ...base, content: '' }), /E_EMPTY_ANSWER/);
  assert.throws(() => served({ ...base, content: '   ' }), /E_EMPTY_ANSWER/);
  assert.throws(() => served({ ...base, servedModelId: '' }), /served model id is required/);
  assert.throws(() => served({ ...base, requestedModelId: '' }), /requested model id is required/);
  assert.throws(() => served({ ...base, endpoint: '' }), /endpoint is required/);
  assert.throws(() => served({}), /endpoint is required/);
});

test('model contract: isResult accepts only what the contract can produce', () => {
  assert.equal(isResult(served({ endpoint: 'http://127.0.0.1:1/v1', requestedModelId: 'a', servedModelId: 'a', content: 'x' })), true);
  assert.equal(isResult(refused('E_NO_LOCAL_MODEL', 'none')), true);
  assert.equal(isResult('a bare answer'), false);
  assert.equal(isResult(null), false);
  assert.equal(isResult({ state: 'served', code: null, content: 'x' }), false, 'a served result missing its ids is not a result');
  assert.equal(isResult({ state: 'refused', code: 'E_CORS', reason: 'x' }), false, 'a code from another state is not a result');
  assert.equal(isResult({ state: 'ok', code: null }), false, 'an invented state is not a result');
});

test('model contract: the table is pinned state by state (moving a code between states fails here)', () => {
  assert.deepEqual(CODES, {
    refused: ['E_NO_LOCAL_MODEL', 'E_NON_LOOPBACK', 'E_REDIRECT', 'E_PROXY', 'E_BAD_URL', 'E_CLOUD_DISABLED',
      'E_CONTEXT_BUDGET', 'E_MODEL_MISMATCH', 'E_CANCELLED', 'E_EGRESS_DENIED', 'E_CAPABILITY_REQUIRED',
      'E_ONLINE_HOST_REFUSED'],
    unavailable: ['E_DAEMON_UNREACHABLE', 'E_HEALTH_FAILED', 'E_CORS', 'E_STREAM_TIMEOUT', 'E_ONLINE_UNAVAILABLE'],
    unverified: ['E_EMPTY_ANSWER', 'E_TRUNCATED', 'E_NO_MODEL_ID', 'E_NO_USAGE', 'E_CAPABILITY_UNVERIFIED'],
  });
});

test('model contract: reserved fields cannot be overridden through the extra object', () => {
  const cases = [
    { code: 'E_INVENTED' },
    { state: 'served' },
    { reason: '   ' },
    { code: 'E_CORS' },
    { state: 'refused', code: 'E_INVENTED', reason: '' },
  ];
  for (const extra of cases) {
    for (const state of Object.keys(CODES)) {
      const code = CODES[state][0];
      const r = byState[state](code, 'a real reason', extra);
      assert.equal(r.state, state, `state survives ${JSON.stringify(extra)}`);
      assert.equal(r.code, code, `code survives ${JSON.stringify(extra)}`);
      assert.equal(r.reason, 'a real reason', `reason survives ${JSON.stringify(extra)}`);
      assert.ok(isResult(r), 'and the result stays inside the contract');
    }
  }
});

test('model contract: isResult refuses a served result that carries a code, and a blank reason', () => {
  assert.equal(isResult({ state: 'served', code: 'E_EMPTY_ANSWER', reason: null, endpoint: 'http://127.0.0.1:1/v1', requestedModelId: 'a', servedModelId: 'a', content: 'x' }), false, 'served must not carry a code');
  assert.equal(isResult({ state: 'refused', code: 'E_PROXY', reason: '   ' }), false, 'a blank reason is not a result');
});
