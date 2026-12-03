#!/usr/bin/env node
// tests/browser/renderer-kill.playwright.mjs
// Two REAL windows on one origin: A writes (holds the instance lock) and completes the move; B waits read-only. Then A's
// renderer is KILLED (CDP Page.crash - what "End task" on the tab's process is, not a clean close, so no beforeunload runs).
// B's queued lock request must be granted by the browser, and B's next step through the app's own save path must LAND in the
// key store. Exits 2 without a browser.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.wasm': 'application/wasm', '.json': 'application/json', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.ttf': 'font/ttf', '.woff2': 'font/woff2' };
let chromium = null; let executablePath = null;
try {
  const pw = await import('playwright-core'); chromium = pw.chromium;
  for (const p of ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']) if (fs.existsSync(p)) { executablePath = p; break; }
} catch { /* none */ }
if (chromium && !executablePath) { try { executablePath = chromium.executablePath(); } catch { /* registry browser not installed */ } }
const FORGE_CHANNEL = process.env.FORGE_BROWSER_CHANNEL || null;
if (!chromium || (!executablePath && !FORGE_CHANNEL)) { console.log('RENDERER_KILL: PENDING (no browser)'); process.exit(2); }

const server = http.createServer((req, res) => {
  const rel = decodeURIComponent((req.url || '/').split('?')[0]).replace(/^\/+/, '');
  const full = path.resolve(ROOT, rel === '' ? 'index.html' : rel);
  if (!full.startsWith(ROOT) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) { res.writeHead(404); res.end('no'); return; }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream' });
  fs.createReadStream(full).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch(FORGE_CHANNEL ? { channel: FORGE_CHANNEL, headless: true, args: ['--no-sandbox', '--process-per-tab'] } : { executablePath, headless: true, args: ['--no-sandbox', '--process-per-tab'] });
const ENGINE = `${FORGE_CHANNEL || 'chromium'} ${browser.version()}`; console.log('BROWSER ' + ENGINE);
const context = await browser.newContext({ locale: 'ar-EG', viewport: { width: 1280, height: 800 } });
await context.addInitScript(() => { try { localStorage.setItem('forge.ui.lang', 'ar'); localStorage.setItem('forge.seen', '1'); } catch { /* no storage */ } });
let lastStep = 'start'; const step = (m) => { lastStep = m; console.log('STEP ' + new Date().toISOString().slice(11, 19) + ' ' + m); };
const watchdog = setTimeout(() => { console.log('RENDERER_KILL: FAIL (watchdog: stuck after step "' + lastStep + '")'); process.exit(1); }, Number(process.env.FORGE_KILL_BUDGET_MS || 240000)); watchdog.unref && watchdog.unref();
const results = []; let failed = 0;
const check = (name, ok, detail) => { results.push(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`); if (!ok) failed += 1; };

try {
  step('open A'); const A = await context.newPage();
  await A.goto(origin + '/index.html');
  await A.waitForFunction('!!(window.Forge && window.ForgeSnapshots && window.ForgeV6Persistence && window.ForgeKeyStore && window.ForgeKeyStore.available === true)', null, { timeout: 30000 });
  await A.evaluate(async () => {
    const t = window.ForgeV6Persistence.keyStoreTarget(window.ForgeKeyStore);
    await t.transaction((tx) => tx.put('meta', { key: 'migration', value: JSON.stringify({ state: 'complete' }) }));
    await t.flush();
    const S = window.ForgeSnapshots;
    const db = await S.openSnapshotDb();
    const store = S.createSnapshotStore({ db });
    const files = { 'note.txt': 'سطر عربي يتكرر ليملأ الخطوة بمحتوى حقيقي. '.repeat(400) };
    const steps = S.createPageSnapshots({ store, files: () => files, hist: () => [{ role: 'user', content: 'x' }], snaps: () => [], lang: () => 'ar', onChange: () => {} });
    await steps.begin(); files['note.txt'] += 'تغيير.'; await steps.end(); db.close();
  });
  await A.goto(origin + '/index.html');
  await A.waitForFunction('!!window.ForgeStepsLauncher', null, { timeout: 30000 });
  step('open B'); const B = await context.newPage();
  await B.goto(origin + '/index.html');
  await B.waitForFunction('!!window.ForgeStepsLauncher', null, { timeout: 30000 });
  await B.waitForFunction('!!(window.Forge && window.Forge.snapshots && window.Forge.snapshots.ready && window.Forge.snapshots.ready())', null, { timeout: 30000 });

  step('A runs the move'); const moved = await A.evaluate(async () => { const r = await window.ForgeStepsLauncher.act('start'); return { ok: r.ok, state: r.view && r.view.state }; });
  check('A: the move completes in the writing window', moved.ok === true && moved.state === 7, JSON.stringify(moved));

  // While A lives, B is read-only: a probe write through the switch refuses.
  step('B pre-kill write'); const before = await B.evaluate(async () => { try { await window.ForgeStepsLauncher.db.put('meta', { id: 'probe-pre-kill', bytes: 1, order: 9 }); return 'landed'; } catch (e) { return 'refused ' + ((e && e.code) || e); } });
  check('B: read-only while the writing window lives (probe write refused)', String(before).startsWith('refused'), String(before));

  // Kill A's renderer - the Task Manager "End task" on the tab: no beforeunload, no release call, the browser must revoke the lock.
  // Page.crash commonly throws "Target page, context or browser has been closed" on success:
  // the renderer is already gone when the ack returns. Judge the kill by the page being dead.
  const within = (p, ms, label) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('hard timeout: ' + label)), ms))]);
  step('kill A renderer: open CDP session');
  let cdp = null;
  try { cdp = await within(context.newCDPSession(A), 10000, 'newCDPSession'); } catch (e) { step('CDP session failed: ' + String(e && e.message).slice(0, 80)); }
  step('kill A renderer: send Page.crash');
  if (cdp) { try { await within(cdp.send('Page.crash'), 5000, 'Page.crash'); } catch (e) { step('Page.crash ack: ' + String(e && e.message).slice(0, 80)); } }
  step('kill A renderer: probe A is dead');
  let dead = false;
  try { await within(A.evaluate(() => 1, null, { timeout: 5000 }), 8000, 'A.evaluate'); } catch { dead = true; }
  check('A: the renderer is dead (no evaluate answers after the kill)', dead === true, `dead=${dead}`);

  // B's queued lock request is granted: a probe write lands, then the app's own save path lands in the key store.
  step('poll B writable'); let writable = null;
  let deadline = Date.now() + 40000;
  while (Date.now() < deadline) {
    try {
      writable = await B.evaluate(async () => {
        try { await window.ForgeStepsLauncher.db.put('meta', { id: 'probe-post-kill', bytes: 1, order: 9 }); await window.ForgeStepsLauncher.db.del('meta', 'probe-post-kill'); return true; } catch (e) { return String((e && e.code) || e); }
      }, null, { timeout: 5000 });
    } catch (e) { writable = 'page ' + String(e && e.message).slice(0, 60); }
    if (writable === true) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  check('B: the lock passes to the surviving window after the kill (probe write lands)', writable === true, `writable=${writable}`);

  step('B app-path step'); await B.evaluate(async () => {
    const F = window.Forge;
    F.state.snaps.push(JSON.parse(JSON.stringify(F.state.getFiles() || {})));
    const next = Object.assign({}, F.state.getFiles() || {});
    next['probe-renderer-kill.txt'] = 'خطوة بعد قتل النافذة الكاتبة ' + Date.now();
    F.state.replaceFiles(next);
  });
  let landed = null;
  deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    landed = await B.evaluate(async () => {
      const t = window.ForgeV6Persistence.keyStoreTarget(window.ForgeKeyStore);
      const row = await t.get('meta', 'steps:first-after-move');
      const snaps = await t.all('snapshots');
      return { marker: !!row, count: snaps.length };
    });
    if (landed && landed.marker) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  check('B: its next step through the app path LANDS in the key store (marker written with the row)', !!landed && landed.marker === true && landed.count > 0, JSON.stringify(landed));
} catch (e) {
  check('run without a thrown error', false, String(e && e.message).slice(0, 200));
}

step('done'); console.log(results.join('\n'));
console.log(`[${ENGINE}] RENDERER_KILL: ${failed === 0 ? 'PASS' : 'FAIL'} (${results.length} checks)`);
await Promise.race([browser.close(), new Promise((r) => setTimeout(r, 5000))]);
server.close();
process.exit(failed === 0 ? 0 : 1);
