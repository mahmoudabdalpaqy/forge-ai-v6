// P7 slice 10(d) part 1: the page wiring. Flag off changes nothing; flag on routes runs through the guard and gives the panel a
// record to read. No DOM, no strings - the UI half is separate and waits on the language decision.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createPresetEngine } from '../../packages/approvals/preset.js';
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
  // The flag is on by default now; the off switch still has to mean exactly this, so the test asks for it by name.
  const ctx = page({ [FLAG]: 'off' });
  const before = Object.keys(ctx.Forge.tools).sort().join(',');
  const result = installToolRuntime({ approval: createPresetEngine({ preset: 'full-auto' }), Forge: ctx.Forge, store: ctx.localStorage, records: TOOL_RECORDS, fetchImpl: async () => ({ ok: true }) });
  assert.equal(result.installed, false);
  assert.equal(result.reason, 'the flag is off');
  assert.equal(ctx.Forge.toolRuntime, undefined, 'no runtime object on the page');
  assert.equal(Object.keys(ctx.Forge.tools).sort().join(','), before, 'the registry is untouched');
});

test('wiring: with the flag on the runtime is installed, and it reads the mode from the same key the model path reads', () => {
  const ctx = page({ [FLAG]: 'on', 'forge.model.mode': 'fallback-online' });
  const api = installToolRuntime({ approval: createPresetEngine({ preset: 'full-auto' }), Forge: ctx.Forge, store: ctx.localStorage, records: TOOL_RECORDS, fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ full_name: 'x/y' }), text: async () => '{}' }) });
  assert.equal(api.installed, true);
  assert.equal(ctx.Forge.toolRuntime, api);
  assert.equal(api.mode, 'fallback-online');
  assert.equal(api.flag, FLAG);
});

test('wiring: in local-only a real tool is refused through the page path, with zero fetches', async () => {
  const calls = [];
  const ctx = page({ [FLAG]: 'on', 'forge.model.mode': 'local-only' });
  const api = installToolRuntime({ approval: createPresetEngine({ preset: 'full-auto' }), Forge: ctx.Forge, store: ctx.localStorage, records: TOOL_RECORDS, fetchImpl: async (u) => { calls.push(String(u)); return { ok: true, status: 200, json: async () => ({}) }; } });
  const r = await api.run('github.repo', { repo: 'x/y' });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'E_TOOL_EGRESS_DENIED');
  assert.equal(calls.length, 0);
  assert.equal(api.attempts().some((a) => a.decision === 'denied' && a.host === 'api.github.com'), true, 'the panel has an attempt trail to read');
});

test('wiring: the panel gets the described subset as a record, not a recomputation', () => {
  const ctx = page({ [FLAG]: 'on', 'forge.model.mode': 'local-only' });
  const api = installToolRuntime({ approval: createPresetEngine({ preset: 'full-auto' }), Forge: ctx.Forge, store: ctx.localStorage, records: TOOL_RECORDS, fetchImpl: async () => ({ ok: true }), now: () => '2026-12-01T00:00:00.000Z' });
  const plan = api.plan({ text: 'read my files', budgetTokens: 3072 });
  assert.equal(api.lastPlan(), plan);
  assert.deepEqual(api.lines(), plan.lines);
  assert.equal(plan.described.length + plan.dropped.length, TOOL_RECORDS.length);
  assert.equal(plan.at, '2026-12-01T00:00:00.000Z');
});

test('wiring: installing twice does not stack a second guard, and uninstall leaves no runtime behind', () => {
  const ctx = page({ [FLAG]: 'on' });
  const first = installToolRuntime({ approval: createPresetEngine({ preset: 'full-auto' }), Forge: ctx.Forge, store: ctx.localStorage, records: TOOL_RECORDS, fetchImpl: async () => ({ ok: true }) });
  const second = installToolRuntime({ approval: createPresetEngine({ preset: 'full-auto' }), Forge: ctx.Forge, store: ctx.localStorage, records: TOOL_RECORDS, fetchImpl: async () => ({ ok: true }) });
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
  const api = installToolRuntime({ approval: createPresetEngine({ preset: 'full-auto' }), Forge: ctx.Forge, store: ctx.localStorage, records: TOOL_RECORDS, fetchImpl: async (u) => { calls.push(String(u)); return { ok: true, status: 200, json: async () => ({}) }; } });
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
  const api = installToolRuntime({ approval: createPresetEngine({ preset: 'full-auto' }), Forge: ctx.Forge, store: ctx.localStorage, records: TOOL_RECORDS, fetchImpl: async (u) => { calls.push(String(u)); return { ok: true, status: 200, json: async () => ({ full_name: 'x/y' }) }; } });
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

test('part 2 r1: a tool that calls another tool through the same registry does not deadlock, and the next call still runs', async () => {
  const ctx = page({ [FLAG]: 'on', 'forge.model.mode': 'fallback-online' });
  const seen = [];
  ctx.Forge.tools.register({ id: 'synth.inner', group: 'x', tier: 'browser', risk: 'read', title: 't', desc: 'd', args: {}, keywords: [], run: async () => { seen.push('inner'); return { ok: true, inner: true }; } });
  ctx.Forge.tools.register({ id: 'synth.outer', group: 'x', tier: 'browser', risk: 'read', title: 't', desc: 'd', args: {}, keywords: [], run: async () => { seen.push('outer'); const r = await ctx.Forge.tools.run('synth.inner', {}); return { ok: true, outer: true, inner: r && r.ok }; } });
  const rec = (id) => ({ id, egress: { needs: false, hosts: [] }, risk: 'read', capabilities: [] });
  const api = installToolRuntime({ approval: createPresetEngine({ preset: 'full-auto' }), Forge: ctx.Forge, store: ctx.localStorage, records: [...TOOL_RECORDS, rec('synth.outer'), rec('synth.inner')], fetchImpl: async () => ({ ok: true }) });
  const outer = await api.run('synth.outer', {});
  assert.equal(outer.ok, true, JSON.stringify(outer));
  assert.equal(outer.result.inner, true, 'the nested call went through the guard and settled');
  assert.deepEqual(seen, ['outer', 'inner']);
  const independent = await api.run('synth.inner', {});
  assert.equal(independent.ok, true, 'the chain is free after a reentrant run');
});

test('part 2 r1: a run that never settles becomes E_TOOL_TIMEOUT and holds the guard', async () => {
  const ctx = page({ [FLAG]: 'on', 'forge.model.mode': 'fallback-online' });
  ctx.Forge.tools.register({ id: 'synth.hang', group: 'x', tier: 'browser', risk: 'read', title: 't', desc: 'd', args: {}, keywords: [], run: () => new Promise(() => {}) });
  ctx.Forge.tools.register({ id: 'synth.quick', group: 'x', tier: 'browser', risk: 'read', title: 't', desc: 'd', args: {}, keywords: [], run: async () => ({ ok: true }) });
  const rec = (id) => ({ id, egress: { needs: false, hosts: [] }, risk: 'read', capabilities: [] });
  const api = installToolRuntime({ approval: createPresetEngine({ preset: 'full-auto' }), Forge: ctx.Forge, store: ctx.localStorage, records: [...TOOL_RECORDS, rec('synth.hang'), rec('synth.quick')], fetchImpl: async () => ({ ok: true }), timeoutMs: 40 });
  const hung = await api.run('synth.hang', {});
  assert.equal(hung.ok, false);
  assert.equal(hung.code, 'E_TOOL_TIMEOUT');
  const after = await api.run('synth.quick', {});
  assert.equal(after.ok, false, 'a run that never settles keeps the guard held, rather than letting calls interleave');
  assert.equal(after.code, 'E_TOOL_TIMEOUT');
});

test('part 2 r1: refresh() keeps the attempt trail, so the panel does not lose the history it reads', async () => {
  const ctx = page({ [FLAG]: 'on', 'forge.model.mode': 'local-only' });
  const api = installToolRuntime({ approval: createPresetEngine({ preset: 'full-auto' }), Forge: ctx.Forge, store: ctx.localStorage, records: TOOL_RECORDS, fetchImpl: async () => ({ ok: true }) });
  await api.run('github.repo', { repo: 'x/y' });
  const before = api.attempts().length;
  assert.ok(before > 0);
  ctx.localStorage.setItem('forge.model.mode', 'fallback-online');
  api.refresh();
  assert.equal(api.attempts().length, before, 'the earlier attempts are still there after a refresh');
  assert.equal(api.attempts()[0].decision, 'denied');
});

test('part 2 r1b: after a timeout the guard is held, and it releases only when the abandoned run finally settles', async () => {
  const ctx = page({ [FLAG]: 'on', 'forge.model.mode': 'fallback-online' });
  let release;
  const gate = new Promise((r) => { release = r; });
  ctx.Forge.tools.register({ id: 'synth.slow', group: 'x', tier: 'browser', risk: 'read', title: 't', desc: 'd', args: {}, keywords: [], run: async () => { await gate; return { ok: true, slow: true }; } });
  ctx.Forge.tools.register({ id: 'synth.quick', group: 'x', tier: 'browser', risk: 'read', title: 't', desc: 'd', args: {}, keywords: [], run: async () => { await new Promise((r) => setTimeout(r, 5)); return { ok: true }; } });
  const rec = (id) => ({ id, egress: { needs: false, hosts: [] }, risk: 'read', capabilities: [] });
  const api = installToolRuntime({ approval: createPresetEngine({ preset: 'full-auto' }), Forge: ctx.Forge, store: ctx.localStorage, records: [...TOOL_RECORDS, rec('synth.slow'), rec('synth.quick')], fetchImpl: async () => ({ ok: true }), timeoutMs: 30 });
  const timedOut = await api.run('synth.slow', {});
  assert.equal(timedOut.code, 'E_TOOL_TIMEOUT');
  // The abandoned run still owns the guard: a new top-level call is refused, not run inline alongside it.
  const refused = await api.run('synth.quick', {});
  assert.equal(refused.code, 'E_TOOL_TIMEOUT');
  assert.match(refused.error, /did not settle/);
  release();
  await new Promise((r) => setTimeout(r, 20));
  const after = await api.run('synth.quick', {});
  assert.equal(after.ok, true, 'once the abandoned run settles the guard is free again');
});

test('part 2 r1c: after overlapping calls, the registry fetch is exactly what it was before any run', async () => {
  // The reviewer's ordering case: two calls both start before the first times out, so a per-run "previous" would hand the second
  // run a dead fetch. The baseline restore is what makes the order irrelevant.
  const ctx = page({ [FLAG]: 'on', 'forge.model.mode': 'fallback-online' });
  const original = ctx.Forge.tools.configure({}).fetch;
  let release;
  const gate = new Promise((r) => { release = r; });
  ctx.Forge.tools.register({ id: 'synth.slow', group: 'x', tier: 'browser', risk: 'read', title: 't', desc: 'd', args: {}, keywords: [], run: async () => { await gate; return { ok: true }; } });
  ctx.Forge.tools.register({ id: 'synth.quick', group: 'x', tier: 'browser', risk: 'read', title: 't', desc: 'd', args: {}, keywords: [], run: async () => ({ ok: true }) });
  const rec = (id) => ({ id, egress: { needs: false, hosts: [] }, risk: 'read', capabilities: [] });
  const api = installToolRuntime({ approval: createPresetEngine({ preset: 'full-auto' }), Forge: ctx.Forge, store: ctx.localStorage, records: [...TOOL_RECORDS, rec('synth.slow'), rec('synth.quick')], fetchImpl: async () => ({ ok: true }), timeoutMs: 25 });
  const first = api.run('synth.slow', {});
  const second = api.run('synth.quick', {});
  assert.equal((await first).code, 'E_TOOL_TIMEOUT');
  release();
  await second.catch(() => {});
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(ctx.Forge.tools.configure({}).fetch, original, 'nothing is left installed once everything settles');
});

// The page's runtime is the object the fix loop's applier is built over, and a waiting write asks it for the person's answer.
// The guarded runtime kept that answer from the start; the page-facing object did not expose it, so the applier could never see
// a grant and waited out its whole clock with the card on screen and already answered. Run 47994539356 is that row.
test('wiring: the page-facing runtime reports the answer to a held call, so a waiting caller can learn it', async () => {
  const ctx = page({ [FLAG]: 'on' });
  const api = installToolRuntime({
    approval: createPresetEngine({ preset: 'ask-all' }),
    Forge: ctx.Forge,
    store: ctx.localStorage,
    records: TOOL_RECORDS,
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => '{}' }),
  });
  assert.equal(api.installed, true);
  const held = await api.run('project.write', { path: 'vpn/socks5.py', content: 'x' });
  assert.equal(held.code, 'E_TOOL_PENDING_APPROVAL');
  assert.equal(typeof api.resolution, 'function', 'the page runtime exposes the answer, not only the held list');
  assert.equal(api.resolution(held.pendingId), null, 'nothing is recorded before a person answers');
  await api.resolvePending(held.pendingId, 'grant');
  const after = api.resolution(held.pendingId);
  assert.ok(after, 'the answer is readable through the page runtime');
  assert.equal(after.granted, true, 'a waiting caller can see the grant');
});

// The page and the V5 script list have to agree. brain/factory-scan.js was registered and tested for a day while the page
// never loaded it, and nothing failed: the manifest gate only reads script-files.txt, so a missing <script> tag was invisible.
// This is the other direction - every script the V5 list names must actually be on the page.
test('wiring: every script in scripts/script-files.txt is loaded by index.html', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const tags = new Set([...html.matchAll(/<script src="([^"]+)"/g)].map((m) => m[1]));
  const listed = fs.readFileSync(path.join(ROOT, 'scripts/script-files.txt'), 'utf8').split('\n').map((l) => l.trim()).filter(Boolean);
  assert.ok(listed.length > 40, `the list still holds the V5 scripts (read ${listed.length})`);
  const missing = listed.filter((f) => !tags.has(f));
  assert.deepEqual(missing, [], 'these scripts are in the V5 list but no <script> tag loads them: ' + missing.join(', '));
});
