// P7 slice 9c r1 probe: the real bundle, the real port, a routed fetch stub. No real provider, no key.
import fs from 'node:fs';
import vm from 'node:vm';

import path from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
const PORT = fs.readFileSync(ROOT + '/core/forge-model-port.js', 'utf8');
const BUNDLE = fs.readFileSync(ROOT + '/core/forge-v6-model.bundle.js', 'utf8');
const KEY = 'AIza-test-key-never-logged-9c';

let pass = 0; const fails = [];
function ck(name, cond, detail) { if (cond) pass += 1; else fails.push(name + (detail === undefined ? '' : ' :: ' + detail)); }

function makeStorage(values, reads) {
  const map = { 'forge.model.enforce': 'on', ...values };
  return {
    getItem: (k) => { if (reads) reads.push(k); return k in map ? map[k] : null; },
    setItem: (k, v) => { map[k] = String(v); },
    removeItem: (k) => { delete map[k]; },
  };
}

// A fetch that routes by host: loopback is a dead daemon, the provider answers with what the case asks for.
function makeFetch(plan) {
  const calls = [];
  const f = async (url, init) => {
    const u = String(url);
    calls.push({ url: u, headers: (init && init.headers) || {}, redirect: init && init.redirect, body: init && init.body });
    if (u.includes('127.0.0.1') || u.includes('localhost')) { const e = new Error('connect ECONNREFUSED 127.0.0.1:11434'); e.code = 'ECONNREFUSED'; throw e; }
    if (u.includes('generativelanguage.googleapis.com')) {
      if (plan.providerThrows) throw new Error('network down');
      const status = plan.providerStatus || 200;
      const body = plan.providerBody !== undefined ? plan.providerBody
        : JSON.stringify({ candidates: [{ content: { parts: [{ text: 'online answer' }] } }], modelVersion: 'gemini-2.0-flash' });
      return { ok: status >= 200 && status < 300, status, text: async () => body };
    }
    throw new Error('unexpected host ' + u);
  };
  return { fetch: f, calls };
}

function load(values, plan) {
  const events = [];
  const reads = [];
  const { fetch, calls } = makeFetch(plan);
  const Forge = { events: { emit: (name, payload) => events.push({ name, payload }) } };
  const sandbox = { Forge, localStorage: makeStorage(values, reads), fetch, console, AbortController, AbortSignal, URL, URLSearchParams, TextEncoder, TextDecoder, setTimeout, clearTimeout, setInterval, clearInterval };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(BUNDLE, sandbox);
  vm.runInContext(PORT, sandbox);
  return { Forge, events, reads, calls, sandbox };
}

const mode = (m) => ({ 'forge.model.mode': m });

// A: local-only with a key sitting in settings: the key is never read and nothing online is built.
{
  const t = load({ ...mode('local-only'), 'forge.model.onlineKey': KEY }, {});
  const r = await t.Forge.modelInvoke({ intent: 'do the thing' });
  ck('A local-only: status mode', t.Forge.modelPort.status().mode === 'local-only', t.Forge.modelPort.status().mode);
  ck('A local-only: the key is never read', !t.reads.includes('forge.model.onlineKey'), JSON.stringify(t.reads));
  ck('A local-only: no provider host is contacted', t.calls.every((c) => !c.url.includes('generativelanguage')), JSON.stringify(t.calls.map((c) => c.url)));
  ck('A local-only: the local failure is the answer', r.state === 'refused' || r.state === 'unavailable', JSON.stringify(r).slice(0, 200));
  ck('A local-only: no model:fallback event', t.events.every((e) => e.name !== 'model:fallback'), JSON.stringify(t.events.map((e) => e.name)));
  ck('A local-only: onlineCount stays 0', t.Forge.modelPort.status().onlineCount === 0, String(t.Forge.modelPort.status().onlineCount));
}

// B: fallback-online with no key: the local result is returned with the reason, nothing is sent.
{
  const t = load(mode('fallback-online'), {});
  const r = await t.Forge.modelInvoke({ intent: 'do the thing' });
  ck('B no key: the local failure is still the reported code', r.code === 'E_NO_LOCAL_MODEL', JSON.stringify({ state: r.state, code: r.code }));
  ck('B no key: the reason says why nothing else was tried', /no online provider is configured/.test(String(r.reason)), r.reason);
  ck('B no key: nothing reached the provider host', t.calls.every((c) => !c.url.includes('generativelanguage')), JSON.stringify(t.calls.map((c) => c.url)));
  ck('B no key: no model:fallback event', t.events.every((e) => e.name !== 'model:fallback'));
  ck('B no key: status reports the mode', t.Forge.modelPort.status().mode === 'fallback-online', t.Forge.modelPort.status().mode);
}

// C: fallback-online with a key and a provider that answers 500: the reply does NOT come from the provider.
{
  const t = load({ ...mode('fallback-online'), 'forge.model.onlineKey': KEY }, { providerStatus: 500, providerBody: '{"error":"boom"}' });
  const r = await t.Forge.modelInvoke({ intent: 'do the thing' });
  const ev = t.events.filter((e) => e.name === 'model:fallback');
  ck('C provider 500: the result is an online unavailability', r.state === 'unavailable' && r.code === 'E_ONLINE_UNAVAILABLE', JSON.stringify({ state: r.state, code: r.code }));
  ck('C provider 500: the provider was actually contacted once', t.calls.filter((c) => c.url.includes('generativelanguage')).length === 1, String(t.calls.length));
  ck('C provider 500: the key is in the header and nowhere else', t.calls.some((c) => c.headers && c.headers['x-goog-api-key'] === KEY));
  ck('C provider 500: no notice claims a reply that does not exist', ev.length === 0, JSON.stringify(ev.map((e) => e.payload && e.payload.notice && e.payload.notice.title)));
  ck('C provider 500: no badge claims an online answer', ev.every((e) => !/answered online/.test(String(e.payload && e.payload.badge))), JSON.stringify(ev.map((e) => e.payload && e.payload.badge)));
  ck('C provider 500: the key is not in status, events or the result', !JSON.stringify({ s: t.Forge.modelPort.status(), e: t.events, r }).includes(KEY));
}

// D: fallback-online with a key and a served answer: the notice and the badge are emitted, the count moves.
{
  const t = load({ ...mode('fallback-online'), 'forge.model.onlineKey': KEY }, {});
  const r = await t.Forge.modelInvoke({ intent: 'do the thing' });
  const ev = t.events.filter((e) => e.name === 'model:fallback');
  ck('D served: the answer comes from the provider', r.state === 'served' && /online answer/.test(String(r.content)), JSON.stringify({ state: r.state, content: r.content }));
  ck('D served: one model:fallback event', ev.length === 1, String(ev.length));
  ck('D served: the notice names where the reply came from', /this reply comes from gemini\/gemini-2\.0-flash/.test(String(ev[0] && ev[0].payload.notice.title)), JSON.stringify(ev[0] && ev[0].payload.notice.title));
  ck('D served: the notice says what is sent and what is not', Array.isArray(ev[0] && ev[0].payload.notice.lines) && ev[0].payload.notice.lines.length === 4, JSON.stringify(ev[0] && ev[0].payload.notice.lines));
  ck('D served: the badge names the model that answered', /answered online - gemini\/gemini-2\.0-flash/.test(String(ev[0] && ev[0].payload.badge)), JSON.stringify(ev[0] && ev[0].payload.badge));
  ck('D served: onlineCount is 1', t.Forge.modelPort.status().onlineCount === 1, String(t.Forge.modelPort.status().onlineCount));
  ck('D served: the key is not in status, events or the result', !JSON.stringify({ s: t.Forge.modelPort.status(), e: t.events, r }).includes(KEY));
  ck('D served: the local attempt is on the record too', Array.isArray(r.attempts) && r.attempts.length >= 1, JSON.stringify(r.attempts));
}

// E: online-only with a key: local is never attempted, and the notice says so.
{
  const t = load({ ...mode('online-only'), 'forge.model.onlineKey': KEY }, {});
  const r = await t.Forge.modelInvoke({ intent: 'do the thing' });
  const ev = t.events.filter((e) => e.name === 'model:fallback');
  ck('E online-only: served from the provider', r.state === 'served', JSON.stringify(r).slice(0, 160));
  ck('E online-only: the local daemon was never contacted', t.calls.every((c) => !c.url.includes('127.0.0.1')), JSON.stringify(t.calls.map((c) => c.url)));
  ck('E online-only: the skip is on the record', r.localSkipped === 'online-only', String(r.localSkipped));
  ck('E online-only: the notice says the app is set to online only', /set to use the online model only/.test(String(ev[0] && ev[0].payload.notice.title)), JSON.stringify(ev[0] && ev[0].payload.notice.title));
}

// F: an unknown mode value is local-only, not a guess.
{
  const t = load(mode('cloud-magic'), {});
  ck('F unknown mode: local-only', t.Forge.modelPort.status().mode === 'local-only', t.Forge.modelPort.status().mode);
  ck('F unknown mode: the key is not read', !t.reads.includes('forge.model.onlineKey'), JSON.stringify(t.reads));
  await t.Forge.modelInvoke({ intent: 'x' });
  ck('F unknown mode: no provider host is contacted', t.calls.every((c) => !c.url.includes('generativelanguage')));
}

// G: an over-budget conversation on the fallback path: refused before sending, and nothing claims a reply.
{
  const t = load({ ...mode('fallback-online'), 'forge.model.onlineKey': KEY }, {});
  const r = await t.Forge.modelInvoke({ intent: 'x'.repeat(120000) });
  const ev = t.events.filter((e) => e.name === 'model:fallback');
  ck('G over budget: refused as E_CONTEXT_BUDGET', r.code === 'E_CONTEXT_BUDGET', JSON.stringify({ state: r.state, code: r.code }));
  ck('G over budget: nothing reached the provider', t.calls.every((c) => !c.url.includes('generativelanguage')), JSON.stringify(t.calls.map((c) => c.url)));
  ck('G over budget: no notice claims a reply that does not exist', ev.length === 0, JSON.stringify(ev.map((e) => e.payload && e.payload.notice && e.payload.notice.title)));
}

// H: the mode is read once at load; changing it afterwards needs a reload (a note, not a defect).
{
  const t = load(mode('local-only'), {});
  t.sandbox.localStorage.setItem('forge.model.mode', 'fallback-online');
  const r = await t.Forge.modelInvoke({ intent: 'do the thing' });
  ck('H mode flip at runtime: the installed path does not change until reload', t.Forge.modelPort.status().mode === 'local-only', t.Forge.modelPort.status().mode);
  ck('H mode flip at runtime: no online side is built by the stored value alone', t.calls.every((c) => !c.url.includes('generativelanguage')), JSON.stringify(t.calls.map((c) => c.url)));
  ck('H mode flip at runtime: the local failure is what comes back', r.code === 'E_NO_LOCAL_MODEL', JSON.stringify({ state: r.state, code: r.code }));
}


// V5 untouched, reported on its own line and never folded into the pass total: a tarball extract has no git history, so this
// check can only answer "not checked" there, and a pass count must not silently include it.
{
  let v5 = 'not checked (no git history in this tree)';
  try {
    const { execFileSync } = await import('node:child_process');
    const diff = execFileSync('git', ['diff', '--name-only', 'p7-slice9b-r1', '--', 'core', 'tools', 'brain'], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    v5 = diff === '' ? 'unchanged since p7-slice9b-r1' : 'CHANGED: ' + diff;
  } catch { v5 = 'not checked (git could not answer)'; }
  console.log('V5 diff vs p7-slice9b-r1: ' + v5);
}
console.log(`probe: ${pass} passed, ${fails.length} failed`);
for (const f of fails) console.log('  FAIL ' + f);

// Detail for the report: what the local trail and the stop cause actually are on a dead daemon.
{
  const t = load({ ...mode('fallback-online'), 'forge.model.onlineKey': KEY }, { providerStatus: 500 });
  const r = await t.Forge.modelInvoke({ intent: 'do the thing' });
  console.log('DETAIL localStopped =', JSON.stringify(r.localStopped));
  console.log('DETAIL attempts =', JSON.stringify((r.attempts || []).map((a) => ({ kind: a.kind, step: a.step, state: a.state, code: a.code }))));
  console.log('DETAIL via =', JSON.stringify(r.via));
  console.log('DETAIL state/code =', r.state, r.code);
}

// Detail: how many notices a session gets on repeated online-served calls.
{
  const t = load({ ...mode('fallback-online'), 'forge.model.onlineKey': KEY }, {});
  await t.Forge.modelInvoke({ intent: 'one' });
  await t.Forge.modelInvoke({ intent: 'two' });
  await t.Forge.modelInvoke({ intent: 'three' });
  const ev = t.events.filter((e) => e.name === 'model:fallback');
  console.log('DETAIL model:fallback events over three served calls =', ev.length, '| onlineCount =', t.Forge.modelPort.status().onlineCount);
}
