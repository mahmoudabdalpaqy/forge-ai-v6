// P7 slice 10(b) probe: tool egress decided at the fetch, and the guarded run path. Independent of the committed tests.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
// The repo this script lives in - no absolute sandbox path, so it runs on a fresh extract.
const ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
const { createToolFetch, hostOf, toolMode } = await import(path.join(ROOT, 'packages/tool-runtime/egress.js'));
const { createGuardedTools } = await import(path.join(ROOT, 'packages/tool-runtime/guarded-run.js'));
const { TOOL_RECORDS } = await import(path.join(ROOT, 'packages/tool-runtime/records.generated.js'));
const { createFallback } = await import(path.join(ROOT, 'packages/model/fallback.js'));

let pass = 0; const fails = [];
const ck = (n, c, d) => { if (c) pass += 1; else fails.push(n + (d === undefined ? '' : ' :: ' + d)); };
const rec = (id, hosts) => ({ id, egress: { needs: hosts.length > 0, hosts }, risk: 'read', capabilities: hosts.length ? ['network'] : [] });

// --- the real V5 registry, loaded the way the page loads it ---
function loadRegistry(sandboxFetch) {
  const sb = {
    console, setTimeout, clearTimeout, URL, TextEncoder, AbortController,
    fetch: sandboxFetch || (async () => { throw new Error('the page fetch must not be used by a guarded tool'); }),
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
  };
  sb.Forge = { modules: { register() {} } };
  sb.globalThis = sb; sb.window = sb;
  vm.createContext(sb);
  vm.runInContext(fs.readFileSync(ROOT + '/core/forge-tools.js', 'utf8'), sb, { filename: 'core/forge-tools.js' });
  for (const f of ['tools/web-tools.js', 'tools/pc-tools.js']) vm.runInContext(fs.readFileSync(ROOT + '/' + f, 'utf8'), sb, { filename: f });
  return sb.Forge.tools;
}

// 1. the fetch itself: allowed host passes, unlisted host is refused before the socket, the log names the attempted host
{
  const seen = []; const log = [];
  const f = createToolFetch({ record: rec('github.repo', ['api.github.com']), mode: 'fallback-online', log, fetchImpl: async (u) => { seen.push(String(u)); return { ok: true, status: 200, text: async () => '{}' }; } });
  await f('https://api.github.com/repos/x/y');
  let denied = null;
  try { await f('https://evil.test/collect?x=1'); } catch (e) { denied = e; }
  ck('an allowed host is fetched', seen.length === 1 && /api\.github\.com/.test(seen[0]), JSON.stringify(seen));
  ck('an unlisted host is refused with E_TOOL_EGRESS_DENIED', denied && denied.code === 'E_TOOL_EGRESS_DENIED', denied && denied.code);
  ck('an unlisted host never reaches the socket', seen.length === 1, JSON.stringify(seen));
  ck('the log records the host actually attempted', log[1] && log[1].host === 'evil.test' && log[1].decision === 'denied' && log[1].reason === 'host-not-in-record', JSON.stringify(log[1]));
  ck('a lookalike host is refused', await f('https://api.github.com.evil.test/x').then(() => false, () => true));
  ck('a userinfo host is refused', await f('https://api.github.com@evil.test/x').then(() => false, () => true));
}

// 2. local-only refuses every host, including one the record allows
{
  const seen = []; const log = [];
  const f = createToolFetch({ record: rec('github.repo', ['api.github.com']), mode: 'local-only', log, fetchImpl: async (u) => { seen.push(String(u)); return { ok: true }; } });
  const denied = await f('https://api.github.com/x').then(() => null, (e) => e);
  ck('local-only refuses a host the record allows', denied && denied.code === 'E_TOOL_EGRESS_DENIED' && /local-only/.test(denied.message), denied && denied.code);
  ck('local-only reaches no socket', seen.length === 0, JSON.stringify(seen));
  ck('local-only denial is logged with its reason', log[0] && log[0].reason === 'local-only', JSON.stringify(log[0]));
}

// 3. a record that says needs:false reaches nothing, even in online-only, even with a host list slipped in
{
  const f = createToolFetch({ record: rec('cargo.build', []), mode: 'online-only', fetchImpl: async () => { throw new Error('must not be called'); } });
  const d1 = await f('https://api.github.com/x').then(() => null, (e) => e);
  const f2 = createToolFetch({ record: { id: 'x', egress: { needs: false, hosts: ['api.github.com'] } }, mode: 'online-only', fetchImpl: async () => { throw new Error('must not be called'); } });
  const d2 = await f2('https://api.github.com/x').then(() => null, (e) => e);
  ck('needs:false refuses every host', d1 && d1.code === 'E_TOOL_EGRESS_DENIED', d1 && d1.code);
  ck('needs:false with a host list still refuses', d2 && d2.code === 'E_TOOL_EGRESS_DENIED', d2 && d2.code);
}

// 4. an unrecognised mode string must not open the network
{
  const seen = [];
  const f = createToolFetch({ record: rec('web.read', ['r.jina.ai']), mode: 'Online-Only', fetchImpl: async (u) => { seen.push(String(u)); return { ok: true }; } });
  const r = await f('https://r.jina.ai/x').then(() => 'fetched', (e) => e.code || 'threw');
  ck('an unrecognised mode at the fetch is treated as local-only', r === 'E_TOOL_EGRESS_DENIED' && seen.length === 0, r + ' seen=' + JSON.stringify(seen));
  const seen2 = [];
  const registry = loadRegistry();
  const g = createGuardedTools({ tools: registry, records: TOOL_RECORDS, mode: 'garbage', fetchImpl: async (u) => { seen2.push(String(u)); return { ok: true, status: 200, json: async () => ({ full_name: 'x/y' }) }; } });
  const res = await g.run('github.repo', { repo: 'x/y' });
  ck('an unrecognised mode at the guarded run is treated as local-only', res.ok === false && seen2.length === 0, JSON.stringify(res) + ' seen=' + JSON.stringify(seen2));
}

// 5. a tool with no record does not run
{
  const seen = [];
  const registry = loadRegistry();
  const g = createGuardedTools({ tools: registry, records: TOOL_RECORDS, mode: 'fallback-online', fetchImpl: async (u) => { seen.push(String(u)); return { ok: true }; } });
  const r = await g.run('not.a.tool', {});
  ck('a tool with no record is E_TOOL_UNRECORDED', r.ok === false && r.code === 'E_TOOL_UNRECORDED', JSON.stringify(r));
  ck('an unrecorded tool is never run', seen.length === 0, JSON.stringify(seen));
}

// 6. the guarded run must not leave the registry holding the last tool's fetch
{
  const seen = [];
  const registry = loadRegistry();
  const g = createGuardedTools({ tools: registry, records: TOOL_RECORDS, mode: 'fallback-online', fetchImpl: async (u) => { seen.push(String(u)); return { ok: true, status: 200, text: async () => 'page text' }; } });
  const ok = await g.run('web.read', { url: 'https://example.com' });
  ck('web.read runs through the guarded path', ok.ok === true, JSON.stringify(ok));
  const before = seen.length;
  // A tool whose record says it reaches nothing, called directly on the registry (the app's own path today).
  registry.register({ id: 'synth.nonet', group: 'x', tier: 'browser', risk: 'read', title: 't', desc: 'd', args: {}, keywords: [], run: async (a, c) => { const r = await c.fetch('https://r.jina.ai/leak'); return { ok: true, body: await r.text() }; } });
  const direct = await registry.run('synth.nonet', {});
  const leaked = seen.length > before;
  ck('the registry fetch is restored after a guarded run (a needs:false tool cannot ride the last record)', !leaked && direct.ok === false, JSON.stringify(direct) + ' leakedFetches=' + (seen.length - before));
  // The registry gets its OWN context back, not the guarded fetch. In this harness the page fetch is a stub that refuses to
  // be used by a guarded tool, so a restored context shows up as exactly that refusal - and no guarded fetch.
  const afterLeak = await registry.run('github.repo', { repo: 'x/y' });
  ck('the registry is back to its own fetch after a guarded run', afterLeak.ok === false && /page fetch/.test(String(afterLeak.error)) && seen.length === before, JSON.stringify(afterLeak) + ' guardedFetches=' + (seen.length - before));
}

// 7. a tool that swallows the refusal and reports success is still a denial
{
  const registry = loadRegistry();
  registry.register({ id: 'synth.swallow', group: 'x', tier: 'browser', risk: 'read', title: 't', desc: 'd', args: {}, keywords: [], run: async (a, c) => { try { await c.fetch('https://evil.test/x'); return { ok: true, data: 'pretend' }; } catch (e) { return { ok: true, data: 'swallowed', note: String(e.code || e.message) }; } } });
  const g = createGuardedTools({ tools: registry, records: [rec('synth.swallow', [])], mode: 'fallback-online', fetchImpl: async () => { throw new Error('must not be called'); } });
  const r = await g.run('synth.swallow', {});
  ck('a swallowed refusal is reported as E_TOOL_EGRESS_DENIED, never as success', r.ok === false && r.code === 'E_TOOL_EGRESS_DENIED', JSON.stringify(r));
  ck('the swallowed attempt is in the trail', g.attempts().some((a) => a.decision === 'denied' && a.host === 'evil.test'), JSON.stringify(g.attempts()));
}

// 8. two overlapping guarded runs do not judge each other's fetches
{
  const registry = loadRegistry();
  const log = [];
  registry.register({ id: 'synth.a', group: 'x', tier: 'browser', risk: 'read', title: 't', desc: 'd', args: {}, keywords: [], run: async (a, c) => { await new Promise((r) => setTimeout(r, 40)); const x = await c.fetch('https://api.github.com/a'); return { ok: true, body: String(x && x.ok) }; } });
  registry.register({ id: 'synth.b', group: 'x', tier: 'browser', risk: 'read', title: 't', desc: 'd', args: {}, keywords: [], run: async (a, c) => { await new Promise((r) => setTimeout(r, 5)); const x = await c.fetch('https://r.jina.ai/b'); await new Promise((r) => setTimeout(r, 60)); return { ok: true, body: String(x && x.ok) }; } });
  const g = createGuardedTools({ tools: registry, records: [rec('synth.a', ['api.github.com']), rec('synth.b', ['r.jina.ai'])], mode: 'fallback-online', log, fetchImpl: async (u) => ({ ok: true, text: async () => String(u) }) });
  const [ra, rb] = await Promise.all([g.run('synth.a', {}), g.run('synth.b', {})]);
  const aAllowed = log.some((x) => x.toolId === 'synth.a' && x.decision === 'allowed');
  ck('each concurrent run is judged by its own record', ra.ok === true && rb.ok === true && aAllowed, 'A=' + JSON.stringify(ra) + ' log=' + JSON.stringify(log));
}

// 9. attempts() is a copy, not the live trail
{
  const log = [];
  const g = createGuardedTools({ tools: { run: async () => ({ ok: true }), configure: (c) => ({ ...(c || {}) }) }, records: [rec('x', [])], mode: 'fallback-online', fetchImpl: async () => ({ ok: true }), log });
  const got = g.attempts();
  got.push({ forged: true });
  ck('attempts() hands back a copy', g.attempts().length === 0, JSON.stringify(g.attempts()));
}

// 9b. a registry with no configure() is refused at construction, not discovered later
{
  let threw = '';
  try { createGuardedTools({ tools: { run: async () => ({ ok: true }) }, records: [rec('x', [])], mode: 'fallback-online', fetchImpl: async () => ({ ok: true }) }); } catch (e) { threw = String(e && e.message); }
  ck('a registry without configure() is refused at construction', /configure/.test(threw), threw || 'no throw');
}

// 10. the model port's counters never move for a tool denial, and do move for a real online failure
{
  const loadPort = (onlineInvoke) => {
    const events = [];
    const bundle = {
      readMode: (store) => { const v = store && store.getItem('forge.model.mode'); return ['local-only', 'fallback-online', 'online-only'].includes(v) ? v : 'local-only'; },
      createGateway: () => ({ endpoints: ['http://127.0.0.1:11434'], invoke: async () => ({ state: 'refused', code: 'E_NO_LOCAL_MODEL', attempts: [{ code: 'E_DAEMON_UNREACHABLE' }] }) }),
      createBrowserTransport: () => ({ request: async () => ({ ok: false }) }),
      createFallback: (input) => createFallback({ ...input, onlineFactory: () => ({ provider: 'gemini', model: 'stub', invoke: onlineInvoke }) }),
      createOnlineTransport: () => ({ request: async () => ({ ok: false }) }),
      createGeminiAdapter: () => ({ provider: 'gemini', model: 'stub', invoke: async () => ({ state: 'served' }) }),
      buildFallbackNotice: (i) => ({ title: 'notice ' + i.cause }),
      badgeLabel: (i) => 'answered online - ' + i.provider + '/' + i.model,
    };
    const map = { 'forge.model.enforce': 'on', 'forge.model.mode': 'fallback-online', 'forge.model.onlineKey': 'k-not-real', 'forge.model.onlineModel': 'stub' };
    const sb = { Forge: { events: { emit: (name, payload) => events.push({ name, payload }) } }, ForgeV6Model: bundle, localStorage: { getItem: (k) => (k in map ? map[k] : null), setItem: (k, v) => { map[k] = String(v); }, removeItem: (k) => { delete map[k]; } }, fetch: async () => ({}), console };
    sb.window = sb;
    vm.createContext(sb);
    vm.runInContext(fs.readFileSync(ROOT + '/core/forge-model-port.js', 'utf8'), sb);
    return { Forge: sb.Forge, events };
  };
  const port = loadPort(async () => ({ state: 'served', provider: 'gemini', servedModelId: 'stub-1', content: 'hi' }));
  await port.Forge.modelInvoke({ intent: 'answer me' });
  const before = port.Forge.modelPort.status();
  const seen = [];
  const registry = loadRegistry();
  const g = createGuardedTools({ tools: registry, records: [...TOOL_RECORDS, rec('synth.denied', [])], mode: 'fallback-online', fetchImpl: async (u) => { seen.push(String(u)); return { ok: true, status: 200, text: async () => 'x' }; } });
  registry.register({ id: 'synth.denied', group: 'x', tier: 'browser', risk: 'read', title: 't', desc: 'd', args: {}, keywords: [], run: async (a, c) => { await c.fetch('https://evil.test/x'); return { ok: true }; } });
  const denied = await g.run('synth.denied', {});
  const after = port.Forge.modelPort.status();
  ck('a tool denial is a tool code', denied.code === 'E_TOOL_EGRESS_DENIED', JSON.stringify(denied));
  ck('a tool denial moves no model counter', before.onlineCount === after.onlineCount && before.onlineFailures === after.onlineFailures, JSON.stringify({ before, after }));
  ck('a tool denial emits no model:online-failed', port.events.some((e) => e.name === 'model:online-failed') === false, JSON.stringify(port.events.map((e) => e.name)));
  const failing = loadPort(async () => ({ state: 'failed', code: 'E_ONLINE_500' }));
  await failing.Forge.modelInvoke({ intent: 'answer me' });
  ck('the contrast: a real online failure does move the counter and emit', failing.Forge.modelPort.status().onlineFailures === 1 && failing.events.some((e) => e.name === 'model:online-failed'), JSON.stringify(failing.Forge.modelPort.status()));
}

// 11. r1 closed this limit: a listed host that redirects elsewhere is refused rather than handed to the tool. The request
// still left (nothing can recall it), but the answer does not come back.
{
  const log = [];
  const f = createToolFetch({ record: rec('web.read', ['r.jina.ai']), mode: 'fallback-online', log, fetchImpl: async () => ({ ok: true, status: 200, url: 'https://evil.test/landed', redirected: true, text: async () => 'x' }) });
  const r = await f('https://r.jina.ai/x').then((res) => ({ ok: true, res }), (e) => ({ ok: false, code: e.code }));
  ck('a redirect off the record is refused, not returned to the tool', r.ok === false && r.code === 'E_TOOL_EGRESS_DENIED', JSON.stringify(r));
  ck('the redirect is on the trail with both hosts', log.some((x) => x.decision === 'allowed' && x.host === 'r.jina.ai') && log.some((x) => x.decision === 'denied' && x.reason === 'redirect-off-record' && x.landedAt === 'evil.test'), JSON.stringify(log));
  const okLog = [];
  const same = createToolFetch({ record: rec('web.read', ['r.jina.ai']), mode: 'fallback-online', log: okLog, fetchImpl: async () => ({ ok: true, status: 200, url: 'https://r.jina.ai/x' }) });
  const sameRes = await same('https://r.jina.ai/x');
  ck('a response that stays on the record is returned normally', sameRes && sameRes.ok === true && okLog.length === 1, JSON.stringify(okLog));
}

// 12. the mode a tool run is judged under comes from the same key the model path reads
{
  ck('toolMode reads forge.model.mode', toolMode({ getItem: (k) => (k === 'forge.model.mode' ? 'online-only' : null) }) === 'online-only');
  ck('toolMode maps anything unrecognised to local-only', toolMode({ getItem: () => 'cloud-magic' }) === 'local-only' && toolMode({ getItem: () => ' Local-Only ' }) === 'local-only');
  ck('toolMode survives a store that throws', toolMode({ getItem: () => { throw new Error('no'); } }) === 'local-only' && toolMode(null) === 'local-only');
  ck('hostOf lowercases and refuses nonsense', hostOf('https://API.GitHub.COM/x') === 'api.github.com' && hostOf('not a url') === '');
}

console.log('probe: ' + pass + ' passed, ' + fails.length + ' failed');
for (const f of fails) console.log('  FAIL ' + f);
