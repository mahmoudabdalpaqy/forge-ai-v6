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

test('tool runtime: the shipped preset decides 10 run, 32 ask and 41 deny of the 83 records', () => {
  const count = (preset, dangerousOptOut) => {
    const c = { allow: 0, ask: 0, deny: 0 };
    for (const rec of TOOL_RECORDS) c[decide({ record: rec, call: { toolId: rec.id, args: {} }, preset, dangerousOptOut }).decision] += 1;
    return c;
  };
  assert.equal(TOOL_RECORDS.length, 83, 'the records cover the toolbelt');
  assert.equal(DEFAULT_PRESET, 'ask-all', 'a fresh profile asks before an ordinary call and refuses the tools that act on the machine');
  // The shipped default, three answers: the 10 plain reads run, the 32 ordinary run/write records ask and are held at the panel, and
  // the 41 helper run/write records are refused until the user writes the opt-out. With the opt-out those 41 ask instead, one call
  // at a time, so the release is never a standing permission. deny-dangerous, the looser preset, keeps the counts it was measured
  // with; safe-auto and full-auto are unchanged.
  assert.deepEqual(count('ask-all'), { allow: 10, ask: 32, deny: 41 });
  assert.deepEqual(count('ask-all', true), { allow: 10, ask: 73, deny: 0 });
  assert.deepEqual(count('deny-dangerous'), { allow: 42, ask: 0, deny: 41 });
  assert.deepEqual(count('safe-auto'), { allow: 10, ask: 73, deny: 0 });
  assert.deepEqual(count('full-auto'), { allow: 83, ask: 0, deny: 0 });
  assert.deepEqual([...PRESETS], ['deny-dangerous', 'ask-all', 'safe-auto', 'full-auto']);
});

test('tool runtime: the runtime installs with no stored choice, and only an explicit off keeps it out', () => {
  // The flag flipped with the preset: while the shipped default was ask-all, installing the runtime held 73 of the 83 records with
  // nothing in the page to answer them, so off was the honest state. With deny-dangerous the install changes nothing for the 42
  // records it allows and refuses the 41 that act on the machine, so the default is on and the off switch is still there.
  const tools = { run: async () => ({ ok: true }), configure: () => {} };
  const out = installToolRuntime({ Forge: { tools }, tools, store: { getItem: () => null, setItem: () => {} }, fetchImpl: () => {} });
  assert.equal(out.installed, true, JSON.stringify(out));
  assert.equal(out.flag, FLAG);
  const off = installToolRuntime({ Forge: { tools: { run: async () => ({ ok: true }), configure: () => {} } }, store: { getItem: (k) => (k === FLAG ? 'off' : null) }, fetchImpl: () => {} });
  assert.equal(off.installed, false, 'a person who turned it off is obeyed');
  assert.equal(off.reason, 'the flag is off');
});
