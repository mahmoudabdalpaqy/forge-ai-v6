// P7 slice 10(d) part 1: the page wiring. Flag off changes nothing; flag on routes runs through the guard and gives the panel a
// record to read. No DOM, no strings - the UI half is separate and waits on the language decision.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { installToolRuntime, FLAG } from '../../packages/tool-runtime/page-wiring.js';
import { TOOL_RECORDS } from '../../packages/tool-runtime/records.generated.js';

const ROOT = path.resolve(import.meta.dirname, '../..');

function page(values) {
  const map = { ...values };
  const Forge = { modules: { register() {} }, events: { emit() {} } };
  const ctx = {
    Forge,
    localStorage: { getItem: (k) => (k in map ? map[k] : null), setItem: (k, v) => { map[k] = String(v); }, removeItem: (k) => { delete map[k]; } },
    console, setTimeout, clearTimeout, URL, TextEncoder, AbortController,
    fetch: async () => { throw new Error('the page fetch must never be used by a guarded tool'); },
  };
  ctx.globalThis = ctx; ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'core/forge-tools.js'), 'utf8'), ctx, { filename: 'core/forge-tools.js' });
  for (const f of ['tools/web-tools.js']) vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), ctx, { filename: f });
  return ctx;
}

test('wiring: with the flag off nothing is installed and the registry is exactly what V5 made', () => {
  const ctx = page({});
  const before = Object.keys(ctx.Forge.tools).sort().join(',');
  const result = installToolRuntime({ Forge: ctx.Forge, store: ctx.localStorage, records: TOOL_RECORDS, fetchImpl: async () => ({ ok: true }) });
  assert.equal(result.installed, false);
  assert.equal(result.reason, 'the flag is off');
  assert.equal(ctx.Forge.toolRuntime, undefined, 'no runtime object on the page');
  assert.equal(Object.keys(ctx.Forge.tools).sort().join(','), before, 'the registry is untouched');
});

test('wiring: with the flag on the runtime is installed, and it reads the mode from the same key the model path reads', () => {
  const ctx = page({ [FLAG]: 'on', 'forge.model.mode': 'fallback-online' });
  const api = installToolRuntime({ Forge: ctx.Forge, store: ctx.localStorage, records: TOOL_RECORDS, fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ full_name: 'x/y' }), text: async () => '{}' }) });
  assert.equal(api.installed, true);
  assert.equal(ctx.Forge.toolRuntime, api);
  assert.equal(api.mode, 'fallback-online');
  assert.equal(api.flag, FLAG);
});

test('wiring: in local-only a real tool is refused through the page path, with zero fetches', async () => {
  const calls = [];
  const ctx = page({ [FLAG]: 'on', 'forge.model.mode': 'local-only' });
  const api = installToolRuntime({ Forge: ctx.Forge, store: ctx.localStorage, records: TOOL_RECORDS, fetchImpl: async (u) => { calls.push(String(u)); return { ok: true, status: 200, json: async () => ({}) }; } });
  const r = await api.run('github.repo', { repo: 'x/y' });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'E_TOOL_EGRESS_DENIED');
  assert.equal(calls.length, 0);
  assert.equal(api.attempts().some((a) => a.decision === 'denied' && a.host === 'api.github.com'), true, 'the panel has an attempt trail to read');
});

test('wiring: the panel gets the described subset as a record, not a recomputation', () => {
  const ctx = page({ [FLAG]: 'on', 'forge.model.mode': 'local-only' });
  const api = installToolRuntime({ Forge: ctx.Forge, store: ctx.localStorage, records: TOOL_RECORDS, fetchImpl: async () => ({ ok: true }), now: () => '2026-12-01T00:00:00.000Z' });
  const plan = api.plan({ text: 'read my files', budgetTokens: 3072 });
  assert.equal(api.lastPlan(), plan);
  assert.deepEqual(api.lines(), plan.lines);
  assert.equal(plan.described.length + plan.dropped.length, TOOL_RECORDS.length);
  assert.equal(plan.at, '2026-12-01T00:00:00.000Z');
});

test('wiring: installing twice does not stack a second guard, and uninstall leaves no runtime behind', () => {
  const ctx = page({ [FLAG]: 'on' });
  const first = installToolRuntime({ Forge: ctx.Forge, store: ctx.localStorage, records: TOOL_RECORDS, fetchImpl: async () => ({ ok: true }) });
  const second = installToolRuntime({ Forge: ctx.Forge, store: ctx.localStorage, records: TOOL_RECORDS, fetchImpl: async () => ({ ok: true }) });
  assert.equal(second, first, 'the same object comes back');
  assert.equal(first.uninstall(), true);
  assert.equal(ctx.Forge.toolRuntime, undefined);
});

test('wiring: this file draws nothing - no DOM, no panel, no strings for the user', () => {
  // The UI half waits on the language decision. A DOM call or a rendered sentence here would be UI written before the answer.
  const src = fs.readFileSync(path.join(ROOT, 'packages/tool-runtime/page-wiring.js'), 'utf8');
  for (const api of ['document.', 'querySelector', 'innerHTML', 'textContent', 'createElement', 'addEventListener', 'aria-']) {
    assert.equal(src.includes(api), false, `${api} belongs to the UI half, not here`);
  }
  assert.equal(/export function .*render/i.test(src), false);
});

test('part 2: while installed, the page\'s own Forge.tools.run is the guarded path - a direct call cannot bypass it', async () => {
  const calls = [];
  const ctx = page({ [FLAG]: 'on', 'forge.model.mode': 'local-only' });
  const originalRun = ctx.Forge.tools.run;
  const api = installToolRuntime({ Forge: ctx.Forge, store: ctx.localStorage, records: TOOL_RECORDS, fetchImpl: async (u) => { calls.push(String(u)); return { ok: true, status: 200, json: async () => ({}) }; } });
  assert.notEqual(ctx.Forge.tools.run, originalRun, 'the registry run is rerouted, not merely shadowed');
  const direct = await ctx.Forge.tools.run('github.repo', { repo: 'x/y' });
  assert.equal(direct.ok, false);
  assert.equal(direct.code, 'E_TOOL_EGRESS_DENIED');
  assert.equal(calls.length, 0, 'a direct call reaches no network in local-only');
  assert.equal(api.uninstall(), true);
  assert.equal(ctx.Forge.tools.run, originalRun, 'uninstall puts the original run back');
});

test('part 2: refresh() re-reads the mode, so a change does not need a reinstall', async () => {
  const calls = [];
  const ctx = page({ [FLAG]: 'on', 'forge.model.mode': 'local-only' });
  const api = installToolRuntime({ Forge: ctx.Forge, store: ctx.localStorage, records: TOOL_RECORDS, fetchImpl: async (u) => { calls.push(String(u)); return { ok: true, status: 200, json: async () => ({ full_name: 'x/y' }) }; } });
  assert.equal(api.mode, 'local-only');
  const denied = await ctx.Forge.tools.run('github.repo', { repo: 'x/y' });
  assert.equal(denied.code, 'E_TOOL_EGRESS_DENIED');
  ctx.localStorage.setItem('forge.model.mode', 'fallback-online');
  assert.equal(api.refresh(), 'fallback-online');
  assert.equal(api.mode, 'fallback-online');
  const allowed = await ctx.Forge.tools.run('github.repo', { repo: 'x/y' });
  assert.equal(allowed.ok, true, JSON.stringify(allowed));
  assert.equal(calls.length, 1, 'exactly the one fetch the tool makes');
});
