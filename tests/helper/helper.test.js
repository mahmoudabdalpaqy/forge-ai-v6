import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createRequire } from 'node:module';
const { create } = createRequire(import.meta.url)('../../helper/forge-helper.cjs');

const ORIGIN = 'https://mahmoudabdalpaqy.github.io';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fh-'));
const root = path.join(tmp, 'proj'); fs.mkdirSync(root);
const outside = path.join(tmp, 'secret'); fs.mkdirSync(outside); fs.writeFileSync(path.join(outside, 'x.txt'), 'top secret');
fs.writeFileSync(path.join(root, 'a.txt'), 'hello world\nsecond line');
fs.writeFileSync(path.join(root, '.env'), 'KEY=1');
fs.mkdirSync(path.join(root, '.ssh')); fs.writeFileSync(path.join(root, '.ssh', 'id'), 'k');
let linkOk = true; try { fs.symlinkSync(outside, path.join(root, 'link'), 'dir'); } catch (e) { linkOk = false; }
// A helper that is never closed keeps its listening socket open, and node's test runner waits for the event loop to empty:
// one failing assertion between listen() and close() hangs this file instead of reporting the failure. Every helper a test
// opens is registered here and closed at the end of the file, whether its test reached its own close() or not.
const live = new Set();
const mk = (extra = {}) => { const h = create({ origins: [ORIGIN], roots: [root], logFile: path.join(tmp, 'log' + Math.random() + '.jsonl'), trashDir: path.join(tmp, 'trash'), ...extra }); live.add(h); return h; };
after(async () => {
  for (const h of live) {
    const child = h.state.running && h.state.running.child;
    if (child) { try { child.kill('SIGKILL'); } catch (e) { /* already gone */ } }
    try { await h.close(); } catch (e) { /* already closed */ }
  }
  live.clear();
});

async function call(h, method, url, { body, token, origin = ORIGIN, host } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (origin) headers.origin = origin;
  if (token) headers.authorization = 'Bearer ' + token;
  if (host) headers.host = host;
  if (host) return await new Promise((res, rej) => { const rq = http.request({ host: '127.0.0.1', port: h.state.port, path: url, method, headers: { ...headers, host } }, rs => { let d = ''; rs.on('data', c => d += c); rs.on('end', () => { let j = null; try { j = JSON.parse(d); } catch (e) {} res({ s: rs.statusCode, j, h: { get: k => rs.headers[k] || null } }); }); }); rq.on('error', rej); rq.end(body ? JSON.stringify(body) : undefined); });
  const r = await fetch(`http://127.0.0.1:${h.state.port}${url}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  let j = null; try { j = await r.json(); } catch (e) {}
  return { s: r.status, j, h: r.headers };
}
async function pairedHelper(extra) { const h = mk(extra); await h.listen(0); const r = await call(h, 'POST', '/pair', { body: { code: h.pairCode() } }); assert.equal(r.s, 200); return { h, t: r.j.token }; }

test('health works without a token, everything else needs one', async () => {
  const h = mk(); await h.listen(0);
  assert.equal((await call(h, 'GET', '/health')).s, 200);
  assert.equal((await call(h, 'POST', '/fs/read', { body: { path: 'a.txt' } })).s, 401);
  await h.close();
});
test('pairing: wrong code fails, right code works once, 5 wrong codes lock', async () => {
  const h = mk(); await h.listen(0);
  assert.equal((await call(h, 'POST', '/pair', { body: { code: '000000' } })).s, 401);
  const ok = await call(h, 'POST', '/pair', { body: { code: h.pairCode() } });
  assert.equal(ok.s, 200); assert.match(ok.j.token, /^[0-9a-f]{64}$/);
  assert.equal((await call(h, 'POST', '/pair', { body: { code: h.pairCode() } })).s, 403, 'code is single use');
  await h.close();
  const g = mk(); await g.listen(0);
  for (let i = 0; i < 5; i++) await call(g, 'POST', '/pair', { body: { code: 'bad' + i } });
  assert.equal((await call(g, 'POST', '/pair', { body: { code: g.pairCode() } })).s, 423);
  await g.close();
});
test('bad tokens never lock the helper (only pairing failures lock)', async () => {
  const { h, t } = await pairedHelper();
  for (let i = 0; i < 6; i++) assert.equal((await call(h, 'POST', '/fs/list', { token: 'a'.repeat(64) })).s, 401);
  assert.equal((await call(h, 'POST', '/fs/list', { token: t, body: {} })).s, 200, 'the valid token still works after bad-token attempts');
  await h.close();
});
test('origin and host checks (a bad origin or DNS-rebinding host is rejected, even with a valid token)', async () => {
  const { h, t } = await pairedHelper();
  assert.equal((await call(h, 'POST', '/fs/list', { token: t, origin: 'https://evil.example' })).s, 403);
  assert.equal((await call(h, 'POST', '/fs/list', { token: t, host: 'evil.example' })).s, 403);
  const ok = await call(h, 'POST', '/fs/list', { token: t });
  assert.equal(ok.s, 200);
  assert.equal(ok.h.get('access-control-allow-origin'), ORIGIN);
  const bad = await call(h, 'POST', '/fs/list', { token: t, origin: 'https://evil.example' });
  assert.equal(bad.h.get('access-control-allow-origin'), null);
  await h.close();
});
test('preflight answers Private Network Access for the allowed origin only', async () => {
  const h = mk(); await h.listen(0);
  const r = await call(h, 'OPTIONS', '/fs/read');
  assert.equal(r.s, 204); assert.equal(r.h.get('access-control-allow-private-network'), 'true');
  const e = await call(h, 'OPTIONS', '/fs/read', { origin: 'https://evil.example' });
  assert.equal(e.s, 403);
  await h.close();
});
test('files: read inside works; ../, absolute outside, UNC, protected names are blocked', async () => {
  const { h, t } = await pairedHelper();
  const rd = p => call(h, 'POST', '/fs/read', { token: t, body: { path: p } });
  assert.equal((await rd('a.txt')).j.content.startsWith('hello'), true);
  assert.equal((await rd('../secret/x.txt')).s, 403);
  assert.equal((await rd(path.join(outside, 'x.txt'))).s, 403);
  assert.equal((await rd('\\\\server\\share\\x')).s, 403);
  assert.equal((await rd('.env')).s, 403);
  assert.equal((await rd('.ssh/id')).s, 403);
  assert.equal((await rd('a.txt\0.png')).s, 400);
  if (linkOk) assert.equal((await rd('link/x.txt')).s, 403, 'symlink out of the folder');
  await h.close();
});
test('write makes a backup and undo restores it; writing outside is blocked', async () => {
  const { h, t } = await pairedHelper();
  const w = await call(h, 'POST', '/fs/write', { token: t, body: { path: 'a.txt', content: 'NEW' } });
  assert.equal(w.s, 200); assert.equal(fs.readFileSync(path.join(root, 'a.txt'), 'utf8'), 'NEW');
  await call(h, 'POST', '/fs/undo', { token: t, body: { undoId: w.j.undoId } });
  assert.equal(fs.readFileSync(path.join(root, 'a.txt'), 'utf8').startsWith('hello'), true);
  const n = await call(h, 'POST', '/fs/write', { token: t, body: { path: 'sub/new.txt', content: 'x' } });
  assert.equal(n.j.created, true);
  await call(h, 'POST', '/fs/undo', { token: t, body: { undoId: n.j.undoId } });
  assert.equal(fs.existsSync(path.join(root, 'sub', 'new.txt')), false);
  assert.equal((await call(h, 'POST', '/fs/write', { token: t, body: { path: '../outside.txt', content: 'x' } })).s, 403);
  assert.equal((await call(h, 'POST', '/fs/write', { token: t, body: { path: '.env', content: 'x' } })).s, 403);
  if (linkOk) assert.equal((await call(h, 'POST', '/fs/write', { token: t, body: { path: 'link/new.txt', content: 'x' } })).s, 403);
  await h.close();
});
test('search finds text and skips protected files', async () => {
  const { h, t } = await pairedHelper();
  const r = await call(h, 'POST', '/fs/search', { token: t, body: { query: 'second' } });
  assert.equal(r.j.hits.length, 1); assert.equal(r.j.hits[0].file, 'a.txt');
  assert.equal((await call(h, 'POST', '/fs/search', { token: t, body: { query: 'KEY=1' } })).j.hits.length, 0);
  await h.close();
});
test('commands: blocked programs, paths, bad cwd, and nothing runs without approval', async () => {
  const { h, t } = await pairedHelper();
  const run = b => call(h, 'POST', '/run', { token: t, body: b });
  for (const p of ['powershell', 'cmd.exe', 'bash', 'sh', 'curl', 'reg', 'format', 'sudo']) assert.equal((await run({ program: p, args: [] })).s, 403, p);
  assert.equal((await run({ program: '/bin/ls', args: [] })).s, 403);
  assert.equal((await run({ program: 'run.bat', args: [] })).s, 403);
  assert.equal((await run({ program: 'node', args: ['../x.js'] })).s, 403);
  assert.equal((await run({ program: 'node', args: [path.join(outside, 'x.txt')] })).s, 403);
  assert.equal((await run({ program: 'node', args: ['-v'], cwd: outside })).s, 403);
  const r = await run({ program: 'node', args: ['-v'] });
  assert.equal(r.s, 200); assert.equal(r.j.status, 'pending');
  await new Promise(x => setTimeout(x, 300));
  const st = await call(h, 'POST', '/run/status', { token: t, body: { id: r.j.id } });
  assert.equal(st.j.status, 'pending', 'still waiting for approval');
  await h.close();
});
test('commands: approve runs it, deny does not, flags show inline code and installs', async () => {
  const { h, t } = await pairedHelper({ approveMode: 'ui' });
  const run = b => call(h, 'POST', '/run', { token: t, body: b });
  const r = await run({ program: 'node', args: ['-e', 'console.log(6*7)'] });
  assert.ok(r.j.flags.some(f => /inline/.test(f)));
  const pend = await call(h, 'GET', '/approvals', { token: t });
  assert.equal(pend.j.pending.length, 1);
  await call(h, 'POST', '/approve', { token: t, body: { id: r.j.id, approve: true } });
  let st; for (let i = 0; i < 40; i++) { st = await call(h, 'POST', '/run/status', { token: t, body: { id: r.j.id } }); if (st.j.status === 'done') break; await new Promise(x => setTimeout(x, 100)); }
  assert.equal(st.j.status, 'done'); assert.match(st.j.result.output, /42/); assert.equal(st.j.result.exit, 0);
  const d = await run({ program: 'node', args: ['-v'] });
  await call(h, 'POST', '/approve', { token: t, body: { id: d.j.id, approve: false } });
  assert.equal((await call(h, 'POST', '/run/status', { token: t, body: { id: d.j.id } })).j.status, 'denied');
  const i = await run({ program: 'npm', args: ['install', 'left-pad'] });
  assert.ok(i.j.flags.some(f => /installs/.test(f)));
  await h.close();
});
test('commands: timeout kills the process; output is capped; secrets are masked', async () => {
  const { h, t } = await pairedHelper({ approveMode: 'ui' });
  const go = async (args, timeout) => { const r = await call(h, 'POST', '/run', { token: t, body: { program: 'node', args, timeout } }); await call(h, 'POST', '/approve', { token: t, body: { id: r.j.id, approve: true } }); let st; for (let i = 0; i < 80; i++) { st = await call(h, 'POST', '/run/status', { token: t, body: { id: r.j.id } }); if (st.j.status === 'done') break; await new Promise(x => setTimeout(x, 100)); } return st.j.result; };
  const a = await go(['-e', 'setInterval(()=>{},1000)'], 1);
  assert.equal(a.timedOut, true);
  const b = await go(['-e', 'console.log("x".repeat(500000))'], 10);
  assert.equal(b.truncated, true); assert.ok(b.output.length < 210000);
  const c = await go(['-e', 'console.log("key AIzaSyA1234567890abcdefghijklmnopqrstu")'], 10);
  assert.match(c.output, /\[masked\]/); assert.doesNotMatch(c.output, /AIzaSyA1234/);
  await h.close();
});
test('child programs do not receive secret environment variables', async () => {
  process.env.MY_SECRET_TOKEN = 'abc-should-not-leak-123456';
  const { h, t } = await pairedHelper({ approveMode: 'ui' });
  const r = await call(h, 'POST', '/run', { token: t, body: { program: 'node', args: ['-e', 'console.log(process.env.MY_SECRET_TOKEN||"none")'] } });
  await call(h, 'POST', '/approve', { token: t, body: { id: r.j.id, approve: true } });
  let st; for (let i = 0; i < 40; i++) { st = await call(h, 'POST', '/run/status', { token: t, body: { id: r.j.id } }); if (st.j.status === 'done') break; await new Promise(x => setTimeout(x, 100)); }
  assert.match(st.j.result.output, /none/);
  await h.close();
});
test('terminal approval mode: the web page cannot approve', async () => {
  const { h, t } = await pairedHelper({ approveMode: 'terminal', askTerminal: () => {} });
  const r = await call(h, 'POST', '/run', { token: t, body: { program: 'node', args: ['-v'] } });
  assert.equal((await call(h, 'POST', '/approve', { token: t, body: { id: r.j.id, approve: true } })).s, 403);
  await h.close();
});
test('closing the helper kills a command that is still running', async () => {
  const { h, t } = await pairedHelper({ approveMode: 'ui' });
  const r = await call(h, 'POST', '/run', { token: t, body: { program: 'node', args: ['-e', 'setInterval(()=>{},1000)'], timeout: 60 } });
  await call(h, 'POST', '/approve', { token: t, body: { id: r.j.id, approve: true } });
  let pid = null; for (let i = 0; i < 50 && !pid; i++) { pid = h.state.running && h.state.running.child && h.state.running.child.pid; if (!pid) await new Promise(x => setTimeout(x, 100)); }
  assert.ok(pid, 'the approved command started');
  await h.close();
  await new Promise(x => setTimeout(x, 300));
  let alive = true; try { process.kill(pid, 0); } catch (e) { alive = false; }
  assert.equal(alive, false, 'the command is gone once the helper is closed');
});
test('log records actions and never the token', async () => {
  const lf = path.join(tmp, 'checklog.jsonl');
  const { h, t } = await pairedHelper({ logFile: lf });
  await call(h, 'POST', '/fs/read', { token: t, body: { path: 'a.txt' } });
  const text = fs.readFileSync(lf, 'utf8');
  assert.match(text, /"kind":"read"/); assert.ok(!text.includes(t));
  await h.close();
});
test('log endpoint returns recent entries and needs the token', async () => {
  const { h, t } = await pairedHelper();
  assert.equal((await call(h, 'GET', '/log')).s, 401);
  await call(h, 'POST', '/fs/read', { token: t, body: { path: 'a.txt' } });
  const r = await call(h, 'GET', '/log', { token: t });
  assert.equal(r.s, 200); assert.ok(r.j.entries.some(e => e.kind === 'read'));
  await h.close();
});
test('toolchains lists installed tools without running anything else', async () => {
  const { h, t } = await pairedHelper();
  const r = await call(h, 'GET', '/toolchains', { token: t });
  assert.equal(r.s, 200); assert.ok(r.j.tools.node);
  await h.close();
});
