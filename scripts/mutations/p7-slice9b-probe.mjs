import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// The repo this script lives in - no absolute sandbox path, so it runs on a fresh extract.
const ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
const { classifyOnlineUrl, createOnlineTransport, createOnlineDenyAll, ONLINE_PROVIDER_HOSTS } = await import(path.join(ROOT, 'packages/model/online-transport.js'));
const { createGeminiAdapter } = await import(path.join(ROOT, 'packages/model/online-adapters.js'));
const { buildFallbackNotice, badgeLabel, NOTICE_SENT, NOTICE_NOT_SENT, NOTICE_FREE_TIER } = await import(path.join(ROOT, 'packages/model/notice.js'));

let pass = 0; const fails = []; const notes = [];
const check = (n, c, d) => { if (c) pass += 1; else fails.push(`${n} :: ${d === undefined ? '' : JSON.stringify(d)}`); };
const note = (n, v) => notes.push(`${n} = ${JSON.stringify(v)}`);

async function stub(handler) {
  const seen = [];
  const s = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, headers: req.headers, body: raw });
      const out = handler({ url: req.url, headers: req.headers, body: raw });
      res.writeHead(out.status, { 'content-type': 'application/json' });
      res.end(out.body);
    });
  });
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  return { base: `http://127.0.0.1:${s.address().port}`, seen, close: () => new Promise((r) => { s.closeAllConnections && s.closeAllConnections(); s.close(r); }) };
}
const stubTransport = (base) => ({ request: async ({ url, method, headers, body, signal }) => {
  const res = await fetch(url.replace(/^https:\/\/generativelanguage\.googleapis\.com/, base), { method, headers, body, signal });
  return { ok: res.ok, status: res.status, body: await res.text(), url };
} });
const ANSWER = { status: 200, body: JSON.stringify({ candidates: [{ content: { parts: [{ text: 'online answer' }] } }], modelVersion: 'gemini-2.0-flash', usageMetadata: { promptTokenCount: 11, candidatesTokenCount: 3 } }) };

{
  check('host set: exactly the free Gemini host', JSON.stringify([...ONLINE_PROVIDER_HOSTS]) === JSON.stringify(['generativelanguage.googleapis.com']) && Object.isFrozen(ONLINE_PROVIDER_HOSTS), [...ONLINE_PROVIDER_HOSTS]);
  check('host: the provider host is allowed', classifyOnlineUrl('https://generativelanguage.googleapis.com/v1beta/models/x:generateContent').ok === true, 'ok');
  const other = classifyOnlineUrl('https://example.com/x');
  check('host: another host is refused E_ONLINE_HOST_REFUSED', other.ok === false && other.code === 'E_ONLINE_HOST_REFUSED', other);
  check('host: a suffix trick is a different host', classifyOnlineUrl('https://generativelanguage.googleapis.com.evil.test/x').code === 'E_ONLINE_HOST_REFUSED', 'suffix');
  check('host: a path trick is a different host', classifyOnlineUrl('https://evil.test/generativelanguage.googleapis.com').code === 'E_ONLINE_HOST_REFUSED', 'prefix');
  check('host: http is refused', classifyOnlineUrl('http://generativelanguage.googleapis.com/x').code === 'E_BAD_URL', 'http');
  check('host: userinfo is refused', classifyOnlineUrl('https://user:pw@generativelanguage.googleapis.com/x').code === 'E_BAD_URL', 'userinfo');
  check('host: a non-443 port is refused', classifyOnlineUrl('https://generativelanguage.googleapis.com:8443/x').code === 'E_BAD_URL', 'port');
  check('host: the https port is allowed', classifyOnlineUrl('https://generativelanguage.googleapis.com:443/x').ok === true, '443');
  check('host: uppercase is the same host', classifyOnlineUrl('https://GENERATIVELANGUAGE.googleapis.com/x').ok === true, 'case');
  check('host: a trailing dot is not the same host', classifyOnlineUrl('https://generativelanguage.googleapis.com./x').ok === false, 'trailing dot');
  check('host: empty and non-strings are E_BAD_URL', classifyOnlineUrl('').code === 'E_BAD_URL' && classifyOnlineUrl(null).code === 'E_BAD_URL' && classifyOnlineUrl(42).code === 'E_BAD_URL', 'bad inputs');
}
{
  let calls = 0;
  const t = createOnlineTransport({ fetchImpl: async () => { calls += 1; return { status: 200, text: async () => '{}' }; } });
  const blocked = await t.request({ url: 'https://example.com/v1beta/models/x:generateContent' });
  check('transport: an unlisted host is refused before any fetch', blocked.ok === false && blocked.code === 'E_ONLINE_HOST_REFUSED' && calls === 0, { code: blocked.code, calls });
  const redir = await createOnlineTransport({ fetchImpl: async () => ({ status: 302, text: async () => '' }) }).request({ url: 'https://generativelanguage.googleapis.com/x' });
  check('transport: a redirect is refused, not followed', redir.ok === false && redir.code === 'E_REDIRECT', redir.code);
  const denied = createOnlineDenyAll();
  const d = await denied.request({ url: 'https://generativelanguage.googleapis.com/x' });
  check('transport: the online deny-all refuses and records', d.code === 'E_EGRESS_DENIED' && denied.attempts.length === 1, d.code);
  const aborted = await createOnlineTransport({ fetchImpl: async () => { const e = new Error('aborted'); e.name = 'AbortError'; throw e; } }).request({ url: 'https://generativelanguage.googleapis.com/x' });
  check('transport: an abort is E_CANCELLED', aborted.code === 'E_CANCELLED', aborted.code);
  const offline = await createOnlineTransport({ fetchImpl: async () => { throw new TypeError('Failed to fetch'); } }).request({ url: 'https://generativelanguage.googleapis.com/x' });
  check('transport: a network failure is E_ONLINE_UNAVAILABLE', offline.code === 'E_ONLINE_UNAVAILABLE', offline.code);
  const ok2 = await createOnlineTransport({ fetchImpl: async () => ({ status: 200, text: async () => '{}' }) }).request({ url: 'https://generativelanguage.googleapis.com/x' });
  check('transport: a 2xx is ok', ok2.ok === true && ok2.status === 200, ok2.status);
}
{
  const s = await stub(() => ANSWER);
  try {
    const a = createGeminiAdapter({ transport: stubTransport(s.base), apiKey: 'secret-key-value', model: 'gemini-2.0-flash', maxOutputTokens: 512 });
    const r = await a.invoke({ messages: [{ role: 'user', content: 'hi' }] });
    check('adapter: a real answer is served with the provider model id', r.state === 'served' && r.servedModelId === 'gemini-2.0-flash' && r.content === 'online answer', { state: r.state, served: r.servedModelId });
    const sent = s.seen[0];
    check('adapter: the key is in the header, not the URL', sent.headers['x-goog-api-key'] === 'secret-key-value' && !/key=/i.test(sent.url) && !sent.url.includes('secret-key-value'), { url: sent.url });
    check('adapter: the key is not in the body', !sent.body.includes('secret-key-value'), 'body');
    check('adapter: the output cap comes from the adapter profile', JSON.parse(sent.body).generationConfig.maxOutputTokens === 512, JSON.parse(sent.body).generationConfig);
  } finally { await s.close(); }
}
{
  let calls = 0;
  const a = createGeminiAdapter({ transport: { request: async () => { calls += 1; return { ok: false, status: 500 }; } }, apiKey: '' });
  const r = await a.invoke({ messages: [{ role: 'user', content: 'hi' }] });
  check('adapter: no key is refused E_CLOUD_DISABLED and sends nothing', r.state === 'refused' && r.code === 'E_CLOUD_DISABLED' && calls === 0, { code: r.code, calls });
}
{
  const s = await stub(() => ({ status: 429, body: '{"error":"quota"}' }));
  try {
    const a = createGeminiAdapter({ transport: stubTransport(s.base), apiKey: 'k' });
    const r = await a.invoke({ messages: [{ role: 'user', content: 'hi' }] });
    check('adapter: a 429 is unavailable E_ONLINE_UNAVAILABLE', r.state === 'unavailable' && r.code === 'E_ONLINE_UNAVAILABLE', { state: r.state, code: r.code });
    check('adapter: a 429 is not retried', s.seen.length === 1, s.seen.length);
    check('adapter: the quota reason says nothing was retried', /quota/i.test(r.reason) && /retried/i.test(r.reason), r.reason);
  } finally { await s.close(); }
}
{
  const s = await stub(() => ({ status: 200, body: JSON.stringify({ candidates: [{ content: { parts: [{ text: 'nameless' }] } }] }) }));
  try {
    const a = createGeminiAdapter({ transport: stubTransport(s.base), apiKey: 'k' });
    const r = await a.invoke({ messages: [{ role: 'user', content: 'hi' }] });
    check('adapter: an unnamed answer is unverified E_NO_MODEL_ID', r.state === 'unverified' && r.code === 'E_NO_MODEL_ID', { state: r.state, code: r.code });
    check('adapter: an unnamed answer is not presented as the answer', !JSON.stringify(r).includes('nameless'), 'leak');
  } finally { await s.close(); }
}
{
  const s = await stub(() => ({ status: 200, body: JSON.stringify({ candidates: [{ content: { parts: [{ text: '   ' }] } }], modelVersion: 'gemini-2.0-flash' }) }));
  try {
    const a = createGeminiAdapter({ transport: stubTransport(s.base), apiKey: 'k' });
    const r = await a.invoke({ messages: [{ role: 'user', content: 'hi' }] });
    check('adapter: an empty answer is unverified E_EMPTY_ANSWER', r.state === 'unverified' && r.code === 'E_EMPTY_ANSWER', { state: r.state, code: r.code });
  } finally { await s.close(); }
}
{
  const s = await stub(() => ({ status: 200, body: 'not json' }));
  try {
    const a = createGeminiAdapter({ transport: stubTransport(s.base), apiKey: 'k' });
    const r = await a.invoke({ messages: [{ role: 'user', content: 'hi' }] });
    check('adapter: non-JSON is unavailable, never an answer', r.state === 'unavailable' && r.code === 'E_ONLINE_UNAVAILABLE', { state: r.state, code: r.code });
  } finally { await s.close(); }
}
{
  const s = await stub(() => ({ status: 403, body: '{"error":"bad key"}' }));
  try {
    const a = createGeminiAdapter({ transport: stubTransport(s.base), apiKey: 'k' });
    const r = await a.invoke({ messages: [{ role: 'user', content: 'hi' }] });
    check('adapter: a 403 is unavailable, never served', r.state === 'unavailable' && r.code === 'E_ONLINE_UNAVAILABLE', { state: r.state, code: r.code });
    check('adapter: the provider body is not echoed into the reason', !/bad key/.test(r.reason), r.reason);
  } finally { await s.close(); }
}
{
  const s = await stub(() => ANSWER);
  try {
    const a = createGeminiAdapter({ transport: stubTransport(s.base), apiKey: 'k' });
    await a.invoke({ messages: [{ role: 'system', content: 'You are the coder brain.' }, { role: 'user', content: 'do the thing' }] });
    const body = JSON.parse(s.seen[0].body);
    note('adapter: contents for system+user', body.contents);
    note('adapter: systemInstruction present', !!body.systemInstruction);
    check('FINDING a system message stays a system instruction, not a user turn', body.contents.length === 1 && body.contents[0].parts[0].text === 'do the thing' && body.systemInstruction && /coder brain/.test(JSON.stringify(body.systemInstruction)), body.contents);
  } finally { await s.close(); }
}
{
  const s = await stub(() => ANSWER);
  try {
    const a = createGeminiAdapter({ transport: stubTransport(s.base), apiKey: 'k' });
    const huge = 'x'.repeat(200000);
    const r = await a.invoke({ messages: [{ role: 'user', content: huge }] });
    note('adapter: a 200k-char conversation result', { state: r.state, code: r.code, requests: s.seen.length });
    check('FINDING an oversized conversation is refused locally as E_CONTEXT_BUDGET, not sent', r.state === 'refused' && r.code === 'E_CONTEXT_BUDGET' && s.seen.length === 0, { state: r.state, code: r.code, requests: s.seen.length });
  } finally { await s.close(); }
}
{
  const cors = buildFallbackNotice({ cause: 'E_CORS', provider: 'gemini', model: 'gemini-2.0-flash' });
  note('notice: CORS title', cors.title);
  check('FINDING the CORS title does not claim the daemon did not answer', !/did not answer/i.test(cors.title), cors.title);
  check('notice: the CORS title carries the cause sentence', /CORS|browser blocked|may be running/i.test(cors.title), cors.title);
  const down = buildFallbackNotice({ cause: 'local-down', provider: 'gemini', model: 'gemini-2.0-flash', downSince: '2026-12-01T14:00:00Z' });
  check('notice: the down title says it is still marked down', /marked down/i.test(down.title) && /2026-12-01/.test(down.title), down.title);
  const only = buildFallbackNotice({ cause: 'online-only', provider: 'gemini' });
  check('notice: the online-only title names the mode', /online model only/i.test(only.title), only.title);
  const text = buildFallbackNotice({ cause: 'E_DAEMON_UNREACHABLE', provider: 'gemini', model: 'gemini-2.0-flash' }).text;
  check('notice: it says what is sent, including file contents and paths', text.includes(NOTICE_SENT) && /contents and paths/i.test(text), 'sent line');
  check('notice: it says what is not sent', text.includes(NOTICE_NOT_SENT), 'not sent');
  check('notice: it carries the free-tier line', text.includes(NOTICE_FREE_TIER), 'free tier');
  check('notice: the badge names provider and model', badgeLabel({ provider: 'gemini', model: 'gemini-2.0-flash' }) === 'answered online - gemini/gemini-2.0-flash', badgeLabel({ provider: 'gemini', model: 'gemini-2.0-flash' }));
}
{
  const seen = [];
  const fakeFetch = async (url, init) => { seen.push({ url: String(url), headers: init && init.headers, redirect: init && init.redirect }); return { ok: true, status: 200, text: async () => ANSWER.body }; };
  const t = createOnlineTransport({ fetchImpl: fakeFetch });
  const a = createGeminiAdapter({ transport: t, apiKey: 'k' });
  const r = await a.invoke({ messages: [{ role: 'user', content: 'hi' }] });
  check('composed: adapter -> real transport -> fetch serves, on the provider host', r.state === 'served' && seen.length === 1 && seen[0].url.startsWith('https://generativelanguage.googleapis.com/'), { state: r.state, url: seen[0] && seen[0].url });
  check('composed: the key rides the header and the redirect mode is manual', seen[0] && seen[0].headers['x-goog-api-key'] === 'k' && seen[0].redirect === 'manual', seen[0] && { h: !!seen[0].headers['x-goog-api-key'], redirect: seen[0].redirect });
  const strict = createOnlineTransport({ fetchImpl: fakeFetch });
  const a2 = createGeminiAdapter({ transport: strict, baseUrl: 'https://127.0.0.1', apiKey: 'k' });
  const r2 = await a2.invoke({ messages: [{ role: 'user', content: 'hi' }] });
  check('composed: a loopback base URL is refused by the default host set', r2.state === 'refused' && r2.code === 'E_ONLINE_HOST_REFUSED', { state: r2.state, code: r2.code });
}


// V5 untouched, reported on its own line and never folded into the pass total: a tarball extract has no git history, so this
// check can only answer "not checked" there, and a pass count must not silently include it.
{
  let v5 = 'not checked (no git history in this tree)';
  try {
    const { execFileSync } = await import('node:child_process');
    const diff = execFileSync('git', ['diff', '--name-only', 'p7-slice9a', '--', 'core', 'tools', 'brain'], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    v5 = diff === '' ? 'unchanged since p7-slice9a' : 'CHANGED: ' + diff;
  } catch { v5 = 'not checked (git could not answer)'; }
  console.log('V5 diff vs p7-slice9a: ' + v5);
}
console.log(`probe: ${pass} passed, ${fails.length} failed`);
for (const f of fails) console.log(`  FAIL ${f}`);
for (const n of notes) console.log(`  note ${n}`);
