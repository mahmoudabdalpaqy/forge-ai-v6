// tests/agent/row-models.test.js
// ADR-P7-10 in the benchmark rows: the cloud model is the primary path, and a local model is only what takes over. The rows
// used to start on the local model and die with "fetch failed" on a machine with no daemon, which is the order this pins shut.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { modelOrder, codingRecord } from '../../scripts/agent/row-models.mjs';

test('with the cloud switch on and a key, the cloud model is the primary and the local model is the take-over', () => {
  const order = modelOrder({ cloud: true, hasKey: true });
  assert.equal(order.primary, 'cloud');
  assert.equal(order.escalate, 'local');
  assert.equal(order.warn, null);
});

test('with the switch off the row stays local and nothing takes over - the old order, kept for a machine that has a daemon', () => {
  const order = modelOrder({ cloud: false, hasKey: true });
  assert.equal(order.primary, 'local');
  assert.equal(order.escalate, null);
});

test('the switch on with no key says so in a named warning instead of starting on a model it cannot reach', () => {
  const order = modelOrder({ cloud: true, hasKey: false });
  assert.equal(order.primary, 'local');
  assert.equal(order.escalate, null);
  assert.equal(order.warn, 'cloud-on-without-key');
});

test('every row builds its models from this order, so the three cannot drift apart', () => {
  for (const file of ['file-row.mjs', 'game-row.mjs', 'row.mjs']) {
    const src = fs.readFileSync(new URL('../../scripts/agent/' + file, import.meta.url), 'utf8');
    assert.match(src, /modelOrder\(/, `${file} does not use modelOrder`);
    assert.match(src, /order\.primary === 'cloud'/, `${file} does not start on the cloud model`);
    assert.match(src, /order\.escalate === 'local'/, `${file} does not wire the local take-over`);
  }
});

test('the coding record says whose coding the verdict rests on, in all four cases', () => {
  const cloudFirst = codingRecord({ order: { primary: 'cloud' }, escalated: false, cloudName: 'gemini-3.5-flash', localModel: 'qwen2.5-coder:7b' });
  assert.equal(cloudFirst.cloud_coding, 'gemini-3.5-flash');
  assert.equal(cloudFirst.local_steps, 0);
  assert.match(cloudFirst.note, /no local model ran/);

  const localAfterCloud = codingRecord({ order: { primary: 'cloud' }, escalated: true, cloudName: 'gemini-3.5-flash', localModel: 'qwen2.5-coder:7b', localStopped: 'stall', localSteps: 3 });
  assert.match(localAfterCloud.note, /mixture/);
  assert.equal(localAfterCloud.local_stopped, 'stall');

  const cloudAfterLocal = codingRecord({ order: { primary: 'local' }, escalated: true, cloudName: 'gemini-3.5-flash', localModel: 'qwen2.5-coder:7b', localStopped: 'model error :: fetch failed', localSteps: 0 });
  assert.match(cloudAfterLocal.note, /cloud model's/);
  assert.match(cloudAfterLocal.note, /fetch failed/);

  const localOnly = codingRecord({ order: { primary: 'local' }, escalated: false, localModel: 'qwen2.5-coder:7b' });
  assert.equal(localOnly.cloud_coding, null);
  assert.match(localOnly.note, /local model's/);
});
