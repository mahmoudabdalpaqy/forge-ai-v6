// P7 slice 10(d) part 2 probe: the rerouted registry, refresh, uninstall identity, and the ways around it.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
// The repo this script lives in - no absolute sandbox path, so it runs on a fresh extract.
const ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
const { installToolRuntime, FLAG } = await import(path.join(ROOT, 'packages/tool-runtime/page-wiring.js'));
const { TOOL_RECORDS } = await import(path.join(ROOT, 'packages/tool-runtime/records.generated.js'));
let pass = 0; const fails = [];
const ck = (n, c, d) => { if (c) pass += 1; else fails.push(n + (d === undefined ? '' : ' :: ' + d)); };
const withTimeout = (p, ms) => Promise.race([p.then((v) => ({ settled: true, v }), (e) => ({ settled: true, e })), new Promise((r) => setTimeout(() => r({ settled: false }), ms))]);

function loadForge(sandboxFetch) {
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
  return sb.Forge;
}
const store = (map) => ({ getItem: (k) => (k in map ? map[k] : null), setItem: (k, v) => { map[k] = String(v); }, removeItem: (k) => { delete map[k]; } });
const ctxOf = (tools) => JSON.stringify(tools.configure({}), (k, v) => (typeof v === 'function' ? '[fn]' : v));

// 1. flag off is still untouched
{
  const Forge = loadForge();
  const before = ctxOf(Forge.tools); const runBefore = Forge.tools.run;
  const r = installToolRuntime({ Forge, store: store({}), records: TOOL_RECORDS, fetchImpl: async () => ({ ok: true }) });
  ck('flag off installs nothing and leaves run alone', r.installed === false && Forge.tools.run === runBefore && ctxOf(Forge.tools) === before && Forge.toolRuntime === undefined, JSON.stringify(r));
}

// 2. the registry's own run is the guarded path while installed
{
  const Forge = loadForge();
  const original = Forge.tools.run;
  const map = { [FLAG]: 'on', 'forge.model.mode': 'local-only' };
  const seen = [];
  const api = installToolRuntime({ Forge, store: store(map), records: TOOL_RECORDS, fetchImpl: async (u) => { seen.push(String(u)); return { ok: true }; } });
  ck('the registry run is replaced while installed', Forge.tools.run !== original, String(Forge.tools.run === original));
  const direct = await withTimeout(Forge.tools.run('github.repo', { repo: 'x/y' }), 2000);
  ck('a direct registry.run is guarded in local-only', direct.settled && direct.v && direct.v.code === 'E_TOOL_EGRESS_DENIED' && seen.length === 0, JSON.stringify(direct));
  ck('the direct call is on the attempt trail', api.attempts().some((a) => a.toolId === 'github.repo' && a.decision === 'denied'), JSON.stringify(api.attempts()));
  // and it works through the same door once the mode allows it
  map['forge.model.mode'] = 'fallback-online';
  ck('refresh returns the new mode', api.refresh() === 'fallback-online', api.mode);
  const direct2 = await withTimeout(Forge.tools.run('github.repo', { repo: 'x/y' }), 2000);
  ck('after refresh a direct registry.run reaches a listed host', direct2.settled && seen.length === 1 && /api\.github\.com/.test(seen[0]), JSON.stringify(direct2) + ' ' + JSON.stringify(seen));
  ck('api.mode follows the refresh', api.mode === 'fallback-online', api.mode);
}

// 3. uninstall restores the original run, after refresh and over cycles
{
  const Forge = loadForge();
  const original = Forge.tools.run;
  const before = ctxOf(Forge.tools);
  const map = { [FLAG]: 'on', 'forge.model.mode': 'local-only' };
  const api = installToolRuntime({ Forge, store: store(map), records: TOOL_RECORDS, fetchImpl: async () => ({ ok: true }) });
  api.refresh();
  const u = api.uninstall();
  ck('uninstall after refresh restores the original run', u === true && Forge.tools.run === original && Forge.toolRuntime === undefined, String(Forge.tools.run === original));
  ck('uninstall leaves the context as V5 made it', ctxOf(Forge.tools) === before, ctxOf(Forge.tools));
  let ok = true;
  for (let k = 0; k < 5; k += 1) {
    const a = installToolRuntime({ Forge, store: store(map), records: TOOL_RECORDS, fetchImpl: async () => ({ ok: true }) });
    if (!a.installed || Forge.tools.run === original) ok = false;
    a.refresh(); a.refresh();
    a.uninstall();
    if (Forge.tools.run !== original || Forge.toolRuntime !== undefined || ctxOf(Forge.tools) !== before) ok = false;
  }
  ck('five install/refresh/uninstall cycles restore the identity every time', ok, String(Forge.tools.run === original));
}

// 4. reentrancy: a tool that calls another tool through the registry
{
  const Forge = loadForge();
  Forge.tools.register({ id: 'synth.inner', group: 'x', tier: 'browser', risk: 'read', title: 't', desc: 'd', args: {}, keywords: [], run: async () => ({ ok: true, inner: true }) });
  Forge.tools.register({ id: 'synth.outer', group: 'x', tier: 'browser', risk: 'read', title: 't', desc: 'd', args: {}, keywords: [], run: async () => { const r = await Forge.tools.run('synth.inner', {}); return { ok: true, innerSaid: r && r.ok }; } });
  const api = installToolRuntime({ Forge, store: store({ [FLAG]: 'on', 'forge.model.mode': 'fallback-online' }), records: [...TOOL_RECORDS, { id: 'synth.inner', egress: { needs: false, hosts: [] } }, { id: 'synth.outer', egress: { needs: false, hosts: [] } }], fetchImpl: async () => ({ ok: true }) });
  const r = await withTimeout(Forge.tools.run('synth.outer', {}), 1500);
  ck('a tool that calls another tool through the registry does not hang', r.settled, r.settled ? JSON.stringify(r.v) : 'HUNG after 1500ms');
  // and the chain after it: one reentrant tool must not brick every later call
  const later = await withTimeout(Forge.tools.run('synth.inner', {}), 1500);
  ck('a later call still runs after a reentrant one', later.settled && later.v && later.v.ok === true, later.settled ? JSON.stringify(later.v) : 'HUNG after 1500ms');
}

// 5. the ways around the reroute, so the doc can name them
{
  const Forge = loadForge();
  const seen = [];
  const api = installToolRuntime({ Forge, store: store({ [FLAG]: 'on', 'forge.model.mode': 'local-only' }), records: TOOL_RECORDS, fetchImpl: async (u) => { seen.push(String(u)); return { ok: true }; } });
  const def = Forge.tools.get('web.read');
  const viaDef = await withTimeout(def.run({ url: 'https://example.com' }, {}), 1500).then((x) => x, (e) => ({ settled: true, e }));
  console.log('BYPASS via Forge.tools.get(id).run: ' + JSON.stringify(viaDef).slice(0, 200));
  ck('a tool definition invoked directly is not guarded (a stated limit, not a pass)', seen.length === 0 || viaDef.settled === false, JSON.stringify(viaDef).slice(0, 120) + ' fetches=' + seen.length);
  // attempts after a refresh
  const a1 = installToolRuntime({ Forge: loadForge(), store: store({ [FLAG]: 'on', 'forge.model.mode': 'local-only' }), records: TOOL_RECORDS, fetchImpl: async () => ({ ok: true }) });
  await a1.run('github.repo', { repo: 'x/y' });
  const before = a1.attempts().length;
  a1.refresh();
  console.log('ATTEMPTS before refresh ' + before + ', after refresh ' + a1.attempts().length);
}

// 6. plan/lines still reachable, no DOM
{
  const Forge = loadForge();
  const api = installToolRuntime({ Forge, store: store({ [FLAG]: 'on' }), records: TOOL_RECORDS, fetchImpl: async () => ({ ok: true }) });
  const plan = api.plan({ text: 'read a web page', budgetTokens: 3072 });
  ck('plan/lines still work through the api', plan.described.length > 0 && api.lines().length === plan.described.length);
  ck('the wiring still touches no DOM', !/document\.|innerHTML|textContent|querySelector|createElement/.test(fs.readFileSync(ROOT + '/packages/tool-runtime/page-wiring.js', 'utf8')));
}

console.log('probe: ' + pass + ' passed, ' + fails.length + ' failed');
for (const f of fails) console.log('  FAIL ' + f);
