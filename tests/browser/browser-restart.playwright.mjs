#!/usr/bin/env node
// tests/browser/browser-restart.playwright.mjs
// The accident: the whole browser is ended (Task Manager "End task" on the browser, taskkill /F /T on Windows, SIGKILL
// elsewhere) while a step is being saved. No beforeunload, no close, no lock release. The same profile directory is then
// opened again by a NEW browser process. Asserts: the move is still complete (state 7), the window is writable, and a new
// step through the app's own save path lands in the key store. Whether the step that was in flight is present or gone is
// REPORTED, not asserted (either is honest; a half-written step is the failure and the count/marker checks catch that).
// Exits 2 without a browser.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

const ROOT = process.cwd();
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.wasm': 'application/wasm', '.json': 'application/json', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.ttf': 'font/ttf', '.woff2': 'font/woff2' };
const CHANNEL = process.env.FORGE_BROWSER_CHANNEL || '';
let chromium = null; let exe = null;
try {
  const pw = await import('playwright-core'); chromium = pw.chromium;
  const cands = CHANNEL === 'msedge'
    ? ['C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe', '/usr/bin/microsoft-edge']
    : ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'];
  for (const p of cands) if (fs.existsSync(p)) { exe = p; break; }
  if (!exe && !CHANNEL) { try { exe = chromium.executablePath(); if (!fs.existsSync(exe)) exe = null; } catch { exe = null; } }
} catch { /* none */ }
if (!chromium || !exe) { console.log('BROWSER_RESTART: PENDING (no browser)'); process.exit(2); }

let lastStep = 'start'; const step = (m) => { lastStep = m; console.log('STEP ' + new Date().toISOString().slice(11, 19) + ' ' + m); };
const watchdog = setTimeout(() => { console.log('BROWSER_RESTART: FAIL (watchdog: stuck after step "' + lastStep + '")'); process.exit(1); }, Number(process.env.FORGE_RESTART_BUDGET_MS || 240000)); watchdog.unref && watchdog.unref();
const within = (p, ms, label) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('hard timeout: ' + label)), ms))]);
const results = []; let failed = 0;
const check = (name, ok, detail) => { results.push(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`); if (!ok) failed += 1; };

const server = http.createServer((req, res) => {
  const rel = decodeURIComponent((req.url || '/').split('?')[0]).replace(/^\/+/, '');
  const full = path.resolve(ROOT, rel === '' ? 'index.html' : rel);
  if (!full.startsWith(ROOT) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) { res.writeHead(404); res.end('no'); return; }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream' });
  fs.createReadStream(full).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${server.address().port}`;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-restart-'));
let port = 9300 + Math.floor(Math.random() * 400);
let proc = null; let browser = null; let ENGINE = 'unknown';

async function launch() {
  port += 1;
  proc = spawn(exe, ['--user-data-dir=' + profile, '--remote-debugging-port=' + port, '--headless=new', '--no-sandbox', '--no-first-run', '--no-default-browser-check', '--lang=ar-EG', '--window-size=1280,800', 'about:blank'], { stdio: 'ignore', detached: process.platform !== 'win32' });
  const end = Date.now() + 30000; let ok = false;
  while (Date.now() < end) { try { const r = await fetch(`http://127.0.0.1:${port}/json/version`); if (r.ok) { ok = true; break; } } catch { /* not up yet */ } await new Promise((r) => setTimeout(r, 300)); }
  if (!ok) throw new Error('browser did not open its debugging port');
  browser = await within(chromium.connectOverCDP(`http://127.0.0.1:${port}`), 20000, 'connectOverCDP');
  ENGINE = `${CHANNEL || 'chromium'} ${browser.version()}`;
  const ctx = browser.contexts()[0];
  return ctx;
}
function killWhole() {
  if (process.platform === 'win32') { const r = spawnSync('taskkill', ['/F', '/T', '/PID', String(proc.pid)], { encoding: 'utf8' }); return 'taskkill exit ' + r.status; }
  try { process.kill(-proc.pid, 'SIGKILL'); return 'SIGKILL group'; } catch (e) { try { process.kill(proc.pid, 'SIGKILL'); return 'SIGKILL pid'; } catch { return 'kill failed ' + e.message; } }
}

try {
  step('launch browser 1'); let ctx = await launch(); console.log('BROWSER ' + ENGINE);
  const A = ctx.pages()[0] || await ctx.newPage();
  await A.goto(origin + '/index.html');
  await A.evaluate(() => { try { localStorage.setItem('forge.ui.lang', 'ar'); localStorage.setItem('forge.seen', '1'); } catch { /* no storage */ } });
  await A.goto(origin + '/index.html');
  await A.waitForFunction('!!(window.Forge && window.ForgeSnapshots && window.ForgeV6Persistence && window.ForgeKeyStore && window.ForgeKeyStore.available === true)', null, { timeout: 30000 });
  step('seed old-place step');
  await A.evaluate(async () => {
    const t = window.ForgeV6Persistence.keyStoreTarget(window.ForgeKeyStore);
    await t.transaction((tx) => tx.put('meta', { key: 'migration', value: JSON.stringify({ state: 'complete' }) }));
    await t.flush();
    const S = window.ForgeSnapshots; const db = await S.openSnapshotDb(); const store = S.createSnapshotStore({ db });
    const files = { 'note.txt': 'سطر عربي يتكرر ليملأ الخطوة بمحتوى حقيقي. '.repeat(400) };
    const steps = S.createPageSnapshots({ store, files: () => files, hist: () => [{ role: 'user', content: 'x' }], snaps: () => [], lang: () => 'ar', onChange: () => {} });
    await steps.begin(); files['note.txt'] += 'تغيير.'; await steps.end(); db.close();
  });
  await A.goto(origin + '/index.html');
  await A.waitForFunction('!!window.ForgeStepsLauncher', null, { timeout: 30000 });
  step('run the move');
  const moved = await A.evaluate(async () => { const r = await window.ForgeStepsLauncher.act('start'); return { ok: r.ok, state: r.view && r.view.state }; });
  check('browser 1: the move completes', moved.ok === true && moved.state === 7, JSON.stringify(moved));
  step('baseline step count');
  const before = await A.evaluate(async () => { const t = window.ForgeV6Persistence.keyStoreTarget(window.ForgeKeyStore); return (await t.all('snapshots')).length; });

  step('start a step and kill the whole browser while it saves');
  // Fire the step but do not wait for it: the kill lands while the save may be in flight.
  A.evaluate(() => {
    const F = window.Forge; F.state.snaps.push(JSON.parse(JSON.stringify(F.state.getFiles() || {})));
    const next = Object.assign({}, F.state.getFiles() || {}); next['probe-in-flight.txt'] = 'خطوة أثناء إغلاق المتصفح ' + Date.now(); F.state.replaceFiles(next);
  }).catch(() => { /* the browser dies under it */ });
  const killed = killWhole(); step('kill: ' + killed);
  await new Promise((r) => setTimeout(r, 1500));
  let alive = true; try { const r = await within(fetch(`http://127.0.0.1:${port}/json/version`), 2000, 'port'); alive = r.ok; } catch { alive = false; }
  check('browser 1 is gone (its debugging port no longer answers)', alive === false, 'alive=' + alive);
  try { browser.close().catch(() => {}); } catch { /* already gone */ }

  step('launch browser 2 on the same profile'); ctx = await launch(); console.log('BROWSER2 ' + ENGINE);
  const B = ctx.pages()[0] || await ctx.newPage();
  await B.goto(origin + '/index.html');
  await B.waitForFunction('!!(window.ForgeStepsLauncher && window.ForgeKeyStore && window.ForgeKeyStore.available === true)', null, { timeout: 30000 });
  step('read state after restart');
  const view = await B.evaluate(async () => { const r = await window.ForgeStepsLauncher.act('reopen'); return { state: r.view && r.view.state }; });
  check('browser 2: the move is still complete (state 7)', view.state === 7, JSON.stringify(view));
  const after = await B.evaluate(async () => { const t = window.ForgeV6Persistence.keyStoreTarget(window.ForgeKeyStore); const snaps = await t.all('snapshots'); return { count: snaps.length, withInFlight: JSON.stringify(snaps).includes('probe-in-flight') }; });
  console.log(`INFO in-flight step: before=${before} after=${after.count} contains-in-flight-file=${after.withInFlight} (present or gone are both honest; a torn row is the failure)`);
  check('browser 2: no step was lost or torn (count is the baseline or baseline+1)', after.count === before || after.count === before + 1, `before=${before} after=${after.count}`);

  step('poll browser 2 writable'); let writable = null; const end = Date.now() + 40000;
  while (Date.now() < end) {
    try { writable = await B.evaluate(async () => { try { await window.ForgeStepsLauncher.db.put('meta', { id: 'probe-post-restart', bytes: 1, order: 9 }); await window.ForgeStepsLauncher.db.del('meta', 'probe-post-restart'); return true; } catch (e) { return String((e && e.code) || e); } }, null); } catch (e) { writable = 'page ' + String(e && e.message).slice(0, 60); }
    if (writable === true) break; await new Promise((r) => setTimeout(r, 500));
  }
  check('browser 2: writable after the kill (probe write lands)', writable === true, `writable=${writable}`);

  step('browser 2 app-path step');
  await B.evaluate(async () => {
    const F = window.Forge; F.state.snaps.push(JSON.parse(JSON.stringify(F.state.getFiles() || {})));
    const next = Object.assign({}, F.state.getFiles() || {}); next['probe-after-restart.txt'] = 'خطوة بعد إعادة التشغيل ' + Date.now(); F.state.replaceFiles(next);
  });
  let landed = null; const end2 = Date.now() + 20000;
  while (Date.now() < end2) {
    landed = await B.evaluate(async () => { const t = window.ForgeV6Persistence.keyStoreTarget(window.ForgeKeyStore); const snaps = await t.all('snapshots'); return { count: snaps.length, has: JSON.stringify(snaps).includes('probe-after-restart') }; });
    if (landed && landed.has) break; await new Promise((r) => setTimeout(r, 500));
  }
  check('browser 2: its next step through the app path LANDS in the key store', !!landed && landed.has === true, JSON.stringify(landed));
} catch (e) {
  check('run without a thrown error', false, String(e && e.message).slice(0, 200));
}

step('done'); console.log(results.join('\n'));
console.log(`[${ENGINE}] BROWSER_RESTART: ${failed === 0 ? 'PASS' : 'FAIL'} (${results.length} checks)`);
try { killWhole(); } catch { /* gone */ }
server.close();
try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* locked on windows, temp dir */ }
process.exit(failed === 0 ? 0 : 1);
