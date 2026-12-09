// The four enforce switches, pinned as numbers. Each one is off by default because turning it on would change the shipped page;
// this file is the measurement that has to change before one is turned on, so the change is a decision and not a surprise.
// See docs/ENFORCEMENT_MIGRATION.md for what each switch gates and the migration step each one needs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createForgeRuntime } from '../helpers/fixtures.js';
import { PRESETS, DEFAULT_PRESET, decide } from '../../packages/approvals/preset.js';
import { TOOL_RECORDS } from '../../packages/tool-runtime/records.generated.js';
import { installToolRuntime, FLAG } from '../../packages/tool-runtime/page-wiring.js';

test('broker: with the flag on today, every V5 tool would be refused - measured, not assumed', () => {
  const rt = createForgeRuntime({});
  const raw = rt.run(`JSON.stringify((function () {
    var out = [];
    Forge.tools.list().forEach(function (t) { var d = Forge.broker.decide(t.id, {}); out.push({ id: t.id, risk: t.risk, allowed: d.allowed === true, code: d.code || null }); });
    return out;
  })())`);
  rt.destroy();
  const tools = JSON.parse(raw);
  assert.equal(tools.length, 82, 'the V5 registry holds 82 tools');
  assert.equal(tools.filter((t) => t.allowed).length, 0, 'the default policy grants the tool decider nothing');
  assert.ok(tools.every((t) => t.code === 'E_BROKER_DENIED'), 'every refusal is the default-deny, not a missing guard');
  const byRisk = tools.reduce((acc, t) => { acc[t.risk] = (acc[t.risk] || 0) + 1; return acc; }, {});
  assert.deepEqual(byRisk, { read: 40, run: 33, write: 9 }, 'the risk split the migration has to grant');
});

test('tool runtime: the shipped preset decides 10 run, 73 ask and 0 deny of the 83 records', () => {
  const count = (preset) => {
    const c = { allow: 0, ask: 0, deny: 0 };
    for (const rec of TOOL_RECORDS) c[decide({ record: rec, call: { toolId: rec.id, args: {} }, preset }).decision] += 1;
    return c;
  };
  assert.equal(TOOL_RECORDS.length, 83, 'the records cover the toolbelt');
  assert.equal(DEFAULT_PRESET, 'ask-all', 'a fresh profile asks; that is the choice this test exists to protect');
  assert.deepEqual(count('ask-all'), { allow: 10, ask: 73, deny: 0 });
  assert.deepEqual(count('safe-auto'), { allow: 10, ask: 73, deny: 0 });
  assert.deepEqual(count('full-auto'), { allow: 83, ask: 0, deny: 0 });
  assert.deepEqual([...PRESETS], ['ask-all', 'safe-auto', 'full-auto']);
});

test('tool runtime: with no stored choice the runtime installs nothing, so the shipped page is unchanged', () => {
  const store = { getItem: () => null, setItem: () => {} };
  const tools = { run: async () => ({ ok: true }), configure: () => {} };
  const out = installToolRuntime({ Forge: { tools }, tools, store, fetchImpl: () => {} });
  assert.equal(out.installed, false);
  assert.equal(out.reason, 'the flag is off');
  assert.equal(out.flag, FLAG);
  // And with the flag on it installs, which is what makes the number above worth measuring.
  const on = installToolRuntime({ Forge: { tools }, tools, store: { getItem: () => 'on' }, fetchImpl: () => {} });
  assert.equal(on.installed, true, JSON.stringify(on));
});
