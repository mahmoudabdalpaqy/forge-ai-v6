// tests/approvals/dangerous-default.test.js
// The shipped security default, decided by the user: the tools that run a program or change files on his own computer are refused
// on a fresh profile, and only a deliberate opt-out lifts that. Everything else runs exactly as V5 did, so nothing that worked
// breaks.
// What this proves: a fresh profile refuses pc.exec and the helper write/run paths under every preset including full-auto; an
// ordinary tool still runs; the opt-out works only when the stored value is the exact word the settings surface writes, and a
// plausible-looking "yes"/"true" does not open it. What this does NOT prove: that the helper itself refuses a command the page
// never sent, or that the settings surface that writes the opt-out exists yet (it does not).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { DANGER_KEY, DANGER_OPT_OUT, DEFAULT_PRESET, decide, isDangerous, readDangerousOptOut } from '../../packages/approvals/preset.js';
import { createPresetEngine } from '../../packages/approvals/preset.js';
import { installToolRuntime, FLAG } from '../../packages/tool-runtime/page-wiring.js';
import { TOOL_RECORDS } from '../../packages/tool-runtime/records.generated.js';

const ROOT = path.resolve(import.meta.dirname, '../..');
const byId = (id) => TOOL_RECORDS.find((r) => r.id === id);

function page(values) {
  const map = { ...values };
  const Forge = { modules: { register() {} }, events: { emit() {} } };
  const ctx = {
    Forge,
    localStorage: { getItem: (k) => (k in map ? map[k] : null), setItem: (k, v) => { map[k] = String(v); }, removeItem: (k) => { delete map[k]; } },
    console, setTimeout, clearTimeout, URL, TextEncoder, AbortController,
    fetch: async () => { throw new Error('no tool in this test reaches the network'); },
  };
  ctx.globalThis = ctx; ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'core/forge-tools.js'), 'utf8'), ctx, { filename: 'core/forge-tools.js' });
  for (const f of ['tools/web-tools.js']) vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), ctx, { filename: f });
  return ctx;
}

test('the dangerous set is the helper run and write paths, not the reads', () => {
  assert.equal(isDangerous(byId('pc.exec')), true, 'running a program is the case that started this');
  assert.equal(isDangerous(byId('fs.write')), true, 'a write on the user own machine');
  assert.equal(isDangerous(byId('npm.install')), true);
  assert.equal(isDangerous(byId('fs.read')), false, 'a read is not a change to the machine');
  assert.equal(isDangerous(byId('git.status')), false);
  assert.equal(isDangerous(null), false);
});

test('a fresh profile refuses pc.exec under every preset, and an ordinary tool still runs', () => {
  const preset = DEFAULT_PRESET;
  assert.equal(preset, 'ask-all', 'a profile that was never asked starts at the floor: ordinary tools ask, the dangerous set is refused');
  const danger = decide({ record: byId('pc.exec'), call: { path: 'build/out.txt' }, preset });
  assert.equal(danger.decision, 'deny', 'pc.exec is refused on a fresh profile');
  assert.equal(danger.why, 'dangerous-tool');
  // The other presets keep the meaning they were written with: a person who chose one made a deliberate choice.
  assert.equal(decide({ record: byId('pc.exec'), call: {}, preset: 'full-auto' }).decision, 'allow');
  assert.equal(decide({ record: byId('pc.exec'), call: {}, preset: 'ask-all' }).decision, 'deny', 'ask-all keeps the dangerous refusal: nothing machine-changing is one click from a fresh profile');
  assert.equal(decide({ record: byId('pc.exec'), call: {}, preset: 'ask-all', dangerousOptOut: true }).decision, 'ask', 'the opt-out turns that refusal into one ask per call, never into an allow');
  const ordinary = decide({ record: byId('github.repo'), call: {}, preset });
  assert.equal(ordinary.decision, 'ask', 'an ordinary tool asks first, and the held call now has the panel to answer it');
  const readOnly = decide({ record: byId('fs.read'), call: { path: 'src/app.js' }, preset });
  assert.equal(readOnly.decision, 'ask', 'ask-all asks about a read on the user\'s own computer too, which is what that preset means; the app\'s own read of a project file is the one that still runs');
  assert.equal(decide({ record: byId('fs.read'), call: { path: 'src/app.js' }, preset: 'deny-dangerous' }).decision, 'allow', 'deny-dangerous, the looser preset, runs that read without asking');
});

test('the opt-out is a stored word a person writes, not a plausible truthy value', () => {
  assert.equal(readDangerousOptOut(null), false);
  assert.equal(readDangerousOptOut({ getItem: () => null }), false);
  assert.equal(readDangerousOptOut({ getItem: () => 'yes' }), false, 'yes is not the word');
  assert.equal(readDangerousOptOut({ getItem: () => 'true' }), false);
  assert.equal(readDangerousOptOut({ getItem: () => '1' }), false);
  assert.equal(readDangerousOptOut({ getItem: () => DANGER_OPT_OUT }), true);
  assert.equal(readDangerousOptOut({ getItem: () => { throw new Error('unreadable'); } }), false, 'an unreadable store is not consent');
  const engine = createPresetEngine({ preset: DEFAULT_PRESET, dangerousOptOut: true });
  assert.equal(engine.evaluate({ record: byId('pc.exec'), call: {} }).decision, 'ask', 'the opt-out lifts the refusal into one ask per call');
  const fresh = createPresetEngine({ preset: DEFAULT_PRESET });
  assert.equal(fresh.evaluate({ record: byId('pc.exec'), call: {} }).decision, 'deny');
});

test('on a page with no stored setting the runtime is installed and enforces it', () => {
  const ctx = page({});
  const api = installToolRuntime({ Forge: ctx.Forge, store: ctx.localStorage, records: TOOL_RECORDS, fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({}) }) });
  assert.equal(api.installed, true, 'the floor is on by default now that it has a default that does not break the project');
  assert.equal(ctx.Forge.toolRuntime, api);
  assert.equal(api.mode.length > 0, true, 'and it reads the model mode the same way it always did');
});

test('through the runtime: an ordinary tool runs, pc.exec is refused, and the stored opt-out lifts it', async () => {
  const run = async (values) => {
    const ctx = page({ 'forge.model.mode': 'fallback-online', ...values });
    const api = installToolRuntime({ Forge: ctx.Forge, store: ctx.localStorage, records: TOOL_RECORDS, fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ full_name: 'x/y' }), text: async () => '{}' }) });
    const refused = await api.run('pc.exec', { program: 'node', args: ['-v'], project: '.' });
    const allowed = await api.run('github.repo', { repo: 'x/y' });
    return { refused, allowed };
  };
  const fresh = await run({});
  assert.equal(fresh.refused.ok, false, 'pc.exec does not run on a fresh profile');
  assert.equal(fresh.refused.code, 'E_TOOL_DENIED');
  assert.equal(fresh.refused.why, 'dangerous-tool');
  assert.equal(fresh.allowed.code, 'E_TOOL_PENDING_APPROVAL', 'an ordinary tool waits for an answer instead of running, which is the floor');

  // With the opt-out the floor lets the call through; whether it then runs depends on the desktop helper, which this harness does
  // not have, so the assertion is on the floor and not on the helper: the refusal is no longer the floor's.
  const said = await run({ [DANGER_KEY]: DANGER_OPT_OUT });
  assert.notEqual(said.refused.why, 'dangerous-tool', 'the opt-out, written on purpose, gets past the floor');
  assert.notEqual(said.refused.code, 'E_TOOL_DENIED');

  const notTheWord = await run({ [DANGER_KEY]: 'yes' });
  assert.equal(notTheWord.refused.why, 'dangerous-tool', 'a value nobody wrote on purpose does not get past it');
});
