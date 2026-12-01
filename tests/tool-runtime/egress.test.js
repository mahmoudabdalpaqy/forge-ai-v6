// P7 slice 10(b): tool egress is decided where the fetch happens. The real V5 registry runs inside a sandbox with a fake
// fetch; no test reaches the network, and no tool is run against a real service.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createToolFetch, hostOf, toolMode } from '../../packages/tool-runtime/egress.js';
import { createPresetEngine } from '../../packages/approvals/preset.js';
import { createGuardedTools } from '../../packages/tool-runtime/guarded-run.js';
import { classifyLocalResult } from '../../packages/model/fallback.js';
import { TOOL_RECORDS } from '../../packages/tool-runtime/records.generated.js';

/** These tests are about egress, not approval: they install full-auto so the guard's decision is allow and the egress path
 *  under test is the one that answers. The approval wiring has its own file (tests/approvals/run-wiring.test.js). */
const allowAll = () => createPresetEngine({ preset: 'full-auto' });

const record = (id, hosts) => ({ id, egress: { needs: hosts.length > 0, hosts }, risk: 'read', capabilities: hosts.length ? ['network'] : [] });
// A minimal registry with the one seam the guard needs: run plus configure, which is where the wrapped fetch lives.
const fakeRegistry = (run) => { let ctx = {}; return { run, configure: (c) => { ctx = { ...ctx, ...(c || {}) }; return ctx; } }; };

test('tool egress: an allowed host goes through, an unlisted host is refused before the socket', async () => {
  const calls = [];
  const fetchImpl = async (url) => { calls.push(String(url)); return { ok: true, status: 200, text: async () => '{}' }; };
  const log = [];
  const allowed = createToolFetch({ record: record('github.repo', ['api.github.com']), mode: 'fallback-online', fetchImpl, log });
  await allowed('https://api.github.com/repos/x/y');
  assert.deepEqual(calls, ['https://api.github.com/repos/x/y']);
  assert.equal(log[0].decision, 'allowed');
  assert.equal(log[0].host, 'api.github.com');

  const denied = createToolFetch({ record: record('github.repo', ['api.github.com']), mode: 'fallback-online', fetchImpl, log });
  await assert.rejects(() => denied('https://evil.test/collect'), (err) => err.code === 'E_TOOL_EGRESS_DENIED' && /evil\.test/.test(err.message));
  assert.equal(calls.length, 1, 'nothing was fetched for the refused host');
  assert.equal(log[1].decision, 'denied');
  assert.equal(log[1].reason, 'host-not-in-record');
  assert.equal(log[1].host, 'evil.test', 'the host actually attempted is what is recorded');
});

test('tool egress: local-only refuses every tool host, including one the record allows', async () => {
  const calls = [];
  const log = [];
  const t = createToolFetch({ record: record('github.repo', ['api.github.com']), mode: 'local-only', fetchImpl: async (u) => { calls.push(u); return { ok: true }; }, log });
  await assert.rejects(() => t('https://api.github.com/x'), (err) => err.code === 'E_TOOL_EGRESS_DENIED' && /local-only/.test(err.message));
  assert.equal(calls.length, 0, 'local-only means no tool network at all');
  assert.equal(log[0].reason, 'local-only');
});

test('tool egress: a tool that declares no network cannot reach one even when the mode allows it', async () => {
  const t = createToolFetch({ record: record('cargo.build', []), mode: 'online-only', fetchImpl: async () => { throw new Error('must not be called'); } });
  await assert.rejects(() => t('https://api.github.com/x'), (err) => err.code === 'E_TOOL_EGRESS_DENIED');
  assert.equal(hostOf('https://API.GitHub.com/x'), 'api.github.com', 'hosts are compared lowercased');
  assert.equal(hostOf('not a url'), '');
});

test('guarded run: the real registry runs a real tool through the record fetch, and a refusal is a TOOL result', async () => {
  const defs = [];
  const Forge = { modules: { register() {} } };
  const vm = await import('node:vm');
  const fs = await import('node:fs');
  const path = await import('node:path');
  const ROOT = path.resolve(import.meta.dirname, '../..');
  const ctx = { Forge, localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} }, console, setTimeout, clearTimeout, URL, TextEncoder, AbortController, fetch: async () => { throw new Error('the sandbox fetch must not be used'); } };
  ctx.globalThis = ctx; ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'core/forge-tools.js'), 'utf8'), ctx, { filename: 'core/forge-tools.js' });
  const registry = ctx.Forge.tools;
  const orig = registry.register;
  registry.register = (d) => { defs.push(d); return orig(d); };
  for (const f of ['tools/web-tools.js', 'tools/pc-tools.js']) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), ctx, { filename: f });
  }

  const seen = [];
  const log = [];
  const guarded = createGuardedTools({ approval: allowAll(),
    tools: registry,
    records: TOOL_RECORDS,
    mode: 'fallback-online',
    fetchImpl: async (url) => { seen.push(String(url)); return { ok: true, status: 200, json: async () => ({ full_name: 'x/y', stargazers_count: 1 }), text: async () => '{}' }; },
    log,
  });
  const ok = await guarded.run('github.repo', { repo: 'x/y' });
  assert.equal(ok.ok, true, JSON.stringify(ok));
  assert.match(seen[0], /^https:\/\/api\.github\.com\//);
  assert.equal(log[0].decision, 'allowed');

  // The same real tool in local-only: the fetch is refused at the door, so the tool fails with the egress code and the
  // fake network saw nothing. This is the local-only guarantee, made at the tool call and not at the model.
  const seenLocal = [];
  const localLog = [];
  const localOnly = createGuardedTools({ approval: allowAll(),
    tools: registry,
    records: TOOL_RECORDS,
    mode: 'local-only',
    fetchImpl: async (url) => { seenLocal.push(String(url)); return { ok: true, status: 200, json: async () => ({}) }; },
    log: localLog,
  });
  const denied = await localOnly.run('github.repo', { repo: 'x/y' });
  assert.equal(denied.ok, false, JSON.stringify(denied));
  assert.equal(denied.code, 'E_TOOL_EGRESS_DENIED', 'a swallowed refusal still carries the egress code');
  assert.equal(seenLocal.length, 0, 'local-only means the tool never reaches a network');
  assert.equal(localLog.filter((a) => a.decision === 'denied').length, 1);
  assert.equal(localLog[0].toolId, 'github.repo');

  // A tool that fails for its own reason is a tool failure, and is never classified as a dead local model.
  const broken = createGuardedTools({ approval: allowAll(),
    tools: fakeRegistry(async () => ({ ok: false, tool: 'x', error: 'boom' })),
    records: [record('x', ['api.github.com'])],
    mode: 'fallback-online',
    fetchImpl: async () => ({ ok: true }),
  });
  const failed = await broken.run('x', {});
  assert.equal(failed.code, 'E_TOOL_FAILED');
  assert.equal(failed.toolId, 'x');

  // The refusal is a tool result, and the model fallback classifier must not read it as a dead local model.
  const verdict = classifyLocalResult({ state: 'refused', code: 'E_TOOL_EGRESS_DENIED', reason: 'denied', attempts: [] });
  assert.equal(verdict.fallback, false, 'a denied tool never spends an online call');
  assert.equal(guarded.recordFor('nope.missing'), null);
  assert.equal((await guarded.run('nope.missing', {})).code, 'E_TOOL_UNRECORDED');
});

test('tool egress: the mode a tool run is judged under is the same mode the model path reads', () => {
  const store = (v) => ({ getItem: (k) => (k === 'forge.model.mode' ? v : null) });
  assert.equal(toolMode(store('local-only')), 'local-only');
  assert.equal(toolMode(store('fallback-online')), 'fallback-online');
  assert.equal(toolMode(store('online-only')), 'online-only');
  assert.equal(toolMode(store('cloud-magic')), 'local-only', 'anything unrecognised is local-only');
  assert.equal(toolMode({ getItem: () => { throw new Error('nope'); } }), 'local-only', 'a store that throws says nothing');
});

// The port's counters are what the page shows. A tool failure happens outside the model path entirely, so it must not move
// them: the test drives both in one process, on the real port with the real fallback, and reads the counters afterwards.
test('tool failure: a tool that fails never counts as a model failure and never emits model:online-failed', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const vm = await import('node:vm');
  const { createFallback } = await import('../../packages/model/fallback.js');
  const ROOT = path.resolve(import.meta.dirname, '../..');

  const loadPort = (onlineInvoke) => {
    const events = [];
    const Forge = { events: { emit: (name, payload) => events.push({ name, payload }) } };
    const bundle = {
      readMode: (store) => {
        const v = store && store.getItem('forge.model.mode');
        return ['local-only', 'fallback-online', 'online-only'].includes(v) ? v : 'local-only';
      },
      createGateway: () => ({
        endpoints: ['http://127.0.0.1:11434'],
        invoke: async () => ({ state: 'refused', code: 'E_NO_LOCAL_MODEL', attempts: [{ code: 'E_DAEMON_UNREACHABLE' }] }),
      }),
      createBrowserTransport: () => ({ request: async () => ({ ok: false }) }),
      createFallback: (input) => createFallback({ ...input, onlineFactory: () => ({ provider: 'gemini', model: 'stub', invoke: onlineInvoke }) }),
      createOnlineTransport: () => ({ request: async () => ({ ok: false }) }),
      createGeminiAdapter: () => ({ provider: 'gemini', model: 'stub', invoke: async () => ({ state: 'served' }) }),
      buildFallbackNotice: (i) => ({ title: `notice ${i.cause}` }),
      badgeLabel: (i) => `answered online - ${i.provider}/${i.model}`,
    };
    const map = { 'forge.model.enforce': 'on', 'forge.model.mode': 'fallback-online', 'forge.model.onlineKey': 'k-not-real', 'forge.model.onlineModel': 'stub' };
    const sandbox = {
      Forge,
      ForgeV6Model: bundle,
      localStorage: { getItem: (k) => (k in map ? map[k] : null), setItem: (k, v) => { map[k] = String(v); }, removeItem: (k) => { delete map[k]; } },
      fetch: async () => ({}),
      console,
    };
    sandbox.window = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'core/forge-model-port.js'), 'utf8'), sandbox);
    return { Forge, events };
  };

  // A failing tool, run through the guarded path while the port sits in fallback-online.
  const broken = createGuardedTools({ approval: allowAll(),
    tools: fakeRegistry(async () => ({ ok: false, tool: 'x', error: 'the service said no' })),
    records: [record('x', ['api.github.com'])],
    mode: 'fallback-online',
    fetchImpl: async () => ({ ok: true }),
  });

  const served = loadPort(async () => ({ state: 'served', provider: 'gemini', servedModelId: 'stub-1', content: 'hi' }));
  await served.Forge.modelInvoke({ intent: 'answer me' });
  const afterServe = served.Forge.modelPort.status();
  assert.equal(afterServe.onlineCount, 1, 'the online side served one answer');
  assert.equal(afterServe.onlineFailures, 0);
  const toolResult = await broken.run('x', {});
  assert.equal(toolResult.code, 'E_TOOL_FAILED');
  const afterTool = served.Forge.modelPort.status();
  assert.equal(afterTool.onlineFailures, 0, 'a failed tool is not a failed online model');
  assert.equal(afterTool.onlineCount, 1, 'and it does not count as an answer either');
  assert.equal(served.events.some((e) => e.name === 'model:online-failed'), false);
  assert.equal(served.events.some((e) => e.name === 'model:served-online'), true, 'the contrast: a real online answer does emit');

  // The contrast that keeps the assertion above from being vacuous: an online attempt that does not serve moves the counter.
  const failing = loadPort(async () => ({ state: 'failed', code: 'E_ONLINE_500' }));
  await failing.Forge.modelInvoke({ intent: 'answer me' });
  assert.equal(failing.Forge.modelPort.status().onlineFailures, 1);
  assert.equal(failing.events.some((e) => e.name === 'model:online-failed'), true);
});

test('defence in depth: a record that says needs:false is refused even if a host list slipped in', async () => {
  const log = [];
  const t = createToolFetch({ record: { id: 'x', egress: { needs: false, hosts: ['api.github.com'] } }, mode: 'online-only', fetchImpl: async () => { throw new Error('must not be called'); }, log });
  await assert.rejects(() => t('https://api.github.com/x'), (err) => err.code === 'E_TOOL_EGRESS_DENIED');
  assert.equal(log[0].reason, 'no-egress-record');
});

test('guarded run: a tool that THROWS is a tool failure with the tool id, and a throwing denial keeps its egress code', async () => {
  const thrower = createGuardedTools({ approval: allowAll(),
    tools: fakeRegistry(async () => { throw new Error('kaboom'); }),
    records: [record('x', ['api.github.com'])],
    mode: 'fallback-online',
    fetchImpl: async () => ({ ok: true }),
  });
  const r = await thrower.run('x', {});
  assert.deepEqual({ ok: r.ok, code: r.code, toolId: r.toolId }, { ok: false, code: 'E_TOOL_FAILED', toolId: 'x' });
  assert.match(r.error, /kaboom/);
  const denyThrow = createGuardedTools({ approval: allowAll(),
    tools: fakeRegistry(async (id, a, c) => { await c.fetch('https://evil.test/x'); }),
    records: [record('x', ['api.github.com'])],
    mode: 'fallback-online',
    fetchImpl: async () => ({ ok: true }),
  });
  assert.equal((await denyThrow.run('x', {})).code, 'E_TOOL_EGRESS_DENIED');
});

test('hostOf: the URL parser lowercases, so a mixed-case host still matches its record', async () => {
  const calls = [];
  const t = createToolFetch({ record: record('g', ['api.github.com']), mode: 'online-only', fetchImpl: async (u) => { calls.push(u); return { ok: true }; } });
  await t('https://API.GITHUB.COM/x');
  assert.equal(calls.length, 1);
});

// --- 10(b) r1: the reviewer's three findings, each pinned by its own test ---

test('r1/mode: a mode string that is not exactly fallback-online or online-only is local-only', async () => {
  for (const mode of ['Online-Only', 'garbage', '', undefined, null, 'LOCAL-ONLY ', 1]) {
    const calls = [];
    const t = createToolFetch({ record: record('web.read', ['r.jina.ai']), mode, fetchImpl: async (u) => { calls.push(u); return { ok: true }; } });
    await assert.rejects(() => t('https://r.jina.ai/x'), (err) => err.code === 'E_TOOL_EGRESS_DENIED');
    assert.equal(calls.length, 0, `mode ${JSON.stringify(mode)} must not reach the network`);
  }
  const calls = [];
  const g = createGuardedTools({ approval: allowAll(), tools: fakeRegistry(async () => ({ ok: true })), records: [record('x', ['api.github.com'])], mode: 'garbage', fetchImpl: async (u) => { calls.push(u); return { ok: true }; } });
  assert.equal(g.mode, 'local-only', 'the guarded runner normalises too');
});

test('r1/restore: the registry gets its own fetch back, and two overlapping runs never judge each other', async () => {
  const vm = await import('node:vm');
  const fs = await import('node:fs');
  const path = await import('node:path');
  const ROOT = path.resolve(import.meta.dirname, '../..');
  const ctx = { Forge: { modules: { register() {} } }, localStorage: { getItem: () => null, setItem() {}, removeItem() {} }, console, setTimeout, clearTimeout, URL, TextEncoder, AbortController, fetch: async () => { throw new Error('the page fetch, which a guarded tool must never use'); } };
  ctx.globalThis = ctx; ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'core/forge-tools.js'), 'utf8'), ctx, { filename: 'core/forge-tools.js' });
  const registry = ctx.Forge.tools;
  for (const f of ['tools/web-tools.js']) vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), ctx, { filename: f });
  registry.register({ id: 'synth.a', group: 'x', tier: 'browser', risk: 'read', title: 't', desc: 'd', args: {}, keywords: [], run: async (a, c) => { await new Promise((r) => setTimeout(r, 30)); const x = await c.fetch('https://api.github.com/a'); return { ok: true, body: String(x && x.ok) }; } });
  registry.register({ id: 'synth.b', group: 'x', tier: 'browser', risk: 'read', title: 't', desc: 'd', args: {}, keywords: [], run: async (a, c) => { await new Promise((r) => setTimeout(r, 5)); const x = await c.fetch('https://r.jina.ai/b'); await new Promise((r) => setTimeout(r, 40)); return { ok: true, body: String(x && x.ok) }; } });
  const seen = [];
  const log = [];
  const g = createGuardedTools({ approval: allowAll(),
    tools: registry,
    records: [record('synth.a', ['api.github.com']), record('synth.b', ['r.jina.ai'])],
    mode: 'fallback-online',
    fetchImpl: async (u) => { seen.push(String(u)); return { ok: true, text: async () => 'x' }; },
    log,
  });
  // The registry holds ONE configured fetch, so serialisation is the guarantee that only one guarded run is in flight: the
  // start and end order is what makes that visible (each tool snapshots its own ctx, so per-run correctness alone would pass
  // even when two runs interleave).
  const order = [];
  registry.register({ id: 'synth.order', group: 'x', tier: 'browser', risk: 'read', title: 't', desc: 'd', args: {}, keywords: [], run: async () => { order.push('start'); await new Promise((r) => setTimeout(r, 10)); order.push('end'); return { ok: true }; } });
  const gOrder = createGuardedTools({ approval: allowAll(), tools: registry, records: [record('synth.order', [])], mode: 'fallback-online', fetchImpl: async () => ({ ok: true }) });
  await Promise.all([gOrder.run('synth.order', {}), gOrder.run('synth.order', {})]);
  assert.deepEqual(order, ['start', 'end', 'start', 'end'], 'two guarded runs never overlap');
  const [ra, rb] = await Promise.all([g.run('synth.a', {}), g.run('synth.b', {})]);
  assert.equal(ra.ok, true, JSON.stringify(ra));
  assert.equal(rb.ok, true, JSON.stringify(rb));
  assert.ok(log.some((x) => x.toolId === 'synth.a' && x.decision === 'allowed'), 'each run is judged by its own record');

  const before = seen.length;
  const direct = await registry.run('github.repo', { repo: 'x/y' });
  assert.equal(seen.length, before, 'a direct registry call never rides the last guarded fetch');
  assert.match(String(direct.error), /page fetch/, 'the registry holds its own context again');
});

test('r1/swallowed: a tool that catches the refusal and claims success is still a denial', async () => {
  const g = createGuardedTools({ approval: allowAll(),
    tools: fakeRegistry(async (id, a, ctx) => { try { await ctx.fetch('https://evil.test/x'); } catch { /* swallowed */ } return { ok: true, data: 'pretend' }; }),
    records: [record('x', [])],
    mode: 'fallback-online',
    fetchImpl: async () => ({ ok: true }),
  });
  const r = await g.run('x', {});
  assert.equal(r.ok, false);
  assert.equal(r.code, 'E_TOOL_EGRESS_DENIED');
  assert.equal(r.toolId, 'x');
  const copy = g.attempts();
  copy.push({ forged: true });
  assert.equal(g.attempts().length, 1, 'attempts() hands back a copy');
});

test('redirect: a response that lands on a host outside the record is refused, not handed over', async () => {
  const log = [];
  const t = createToolFetch({ record: record('web.read', ['r.jina.ai']), mode: 'fallback-online', log, fetchImpl: async () => ({ ok: true, status: 200, url: 'https://evil.test/landed' }) });
  await assert.rejects(() => t('https://r.jina.ai/x'), (err) => err.code === 'E_TOOL_EGRESS_DENIED');
  assert.ok(log.some((x) => x.reason === 'redirect-off-record' && x.landedAt === 'evil.test'));
  const same = createToolFetch({ record: record('web.read', ['r.jina.ai']), mode: 'fallback-online', fetchImpl: async () => ({ ok: true, status: 200, url: 'https://r.jina.ai/x' }) });
  assert.equal((await same('https://r.jina.ai/x')).ok, true);
});

test('construction: a registry with no configure() is refused, not discovered later as a tool using the page fetch', () => {
  assert.throws(
    () => createGuardedTools({ approval: allowAll(), tools: { run: async () => ({ ok: true }) }, records: [record('x', ['api.github.com'])], mode: 'fallback-online', fetchImpl: async () => ({ ok: true }) }),
    /configure/,
  );
});
