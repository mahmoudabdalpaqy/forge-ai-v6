// P4 slice 9: the measurement harness is a STUB. These tests exist to keep it honest: a label on every row, no score,
// and a refusal recorded rather than a fake run.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createForgeRuntime } from '../helpers/fixtures.js';

const seeded = () => {
  const rt = createForgeRuntime();
  const F = rt.ctx.Forge;
  F.brain.reference.registerAll({ skipPersist: true });
  F.brainsPorts.sync();
  return { rt, F };
};

test('P4 slice 9: the harness labels itself and produces no score', () => {
  const { rt, F } = seeded();
  try {
    const out = F.harness.report();
    assert.equal(out.label, 'harness only, quality NOT measured');
    assert.equal(out.qualityMeasured, false);
    assert.equal(out.report.score, null);
    assert.equal(out.report.qualityMeasured, false);
    assert.ok(out.text.startsWith('# Measurement harness (harness only, quality NOT measured)'));
    assert.match(out.text, /No quality score was produced/);
    assert.ok(out.text.trimEnd().endsWith('(harness only, quality NOT measured)'));
    for (const row of out.report.rows) assert.equal(row.label, 'harness only, quality NOT measured');
  } finally { rt.destroy(); }
});

test('P4 slice 9: every registered brain gets a row, and the unwired invoke is recorded as a refusal', () => {
  const { rt, F } = seeded();
  try {
    const ports = F.brainsPorts.list();
    const out = F.harness.measure();
    assert.equal(out.rows.length, ports.length);
    for (const row of out.rows) {
      assert.equal(row.status, 'refused', `${row.task} must record the refusal, not a fake run`);
      assert.match(row.detail, /no model is connected/, 'the refusal says no model is connected, in words a person reads');
    }
  } finally { rt.destroy(); }
});

test('P4 slice 9: with no ports, the harness says there is nothing to measure instead of reporting success', () => {
  const rt = createForgeRuntime();
  try {
    const F = rt.ctx.Forge;
    const out = F.harness.measure();
    assert.equal(out.rows.length, 0);
    assert.match(out.error, /no brain ports/);
    assert.equal(out.qualityMeasured, false);
  } finally { rt.destroy(); }
});

test('P4 slice 9: a task for a role with no port is a no-port row, not a silent skip', () => {
  const { rt, F } = seeded();
  try {
    const out = F.harness.measure({ tasks: [{ id: 't1', role: 'no.such.brain', intent: 'x' }] });
    assert.equal(out.rows.length, 1);
    assert.equal(out.rows[0].status, 'no-port');
    assert.equal(out.rows[0].label, 'harness only, quality NOT measured');
  } finally { rt.destroy(); }
});
