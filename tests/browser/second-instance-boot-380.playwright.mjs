#!/usr/bin/env node
// tests/browser/second-instance-boot-380.playwright.mjs
// The second-instance state as the app produces it, with nobody calling the API: two tabs of the REAL app, and the second one
// shows the banner because the boot path opened the database and got a read-only handle.
//
// This is the probe that makes the earlier one honest. The shell probe proves the surface renders; this one proves the app
// reaches it, which is the difference between a mechanism and a user-visible state.
// Exits 2 when no browser is available.

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const DIST = path.join(ROOT, 'dist');
const SERVE = fs.existsSync(path.join(DIST, 'index.html')) ? DIST : ROOT;
const OUT = '/downloads';
const WIDTH = 380;
const HEIGHT = 800;
const TAKEOVER_MS = 8000;
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.wasm': 'application/wasm' };

let chromium = null;
let executablePath = null;
try {
  const pw = await import('playwright-core');
  chromium = pw.chromium;
  for (const p of ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']) if (fs.existsSync(p)) { executablePath = p; break; }
} catch { /* no browser library */ }
if (!chromium || !executablePath) {
  console.log('SECOND_INSTANCE_BOOT_BROWSER: PENDING (no browser library or no chrome binary in this environment)');
  process.exit(2);
}

function serve(baseDir) {
  const server = http.createServer((req, res) => {
    const clean = decodeURIComponent((req.url || '/').split('?')[0]);
    const rel = clean === '/' ? 'index.html' : clean.replace(/^\/+/, '');
    const full = path.resolve(baseDir, rel);
    if (!full.startsWith(baseDir) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) { res.writeHead(404); res.end('not found'); return; }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream' });
    fs.createReadStream(full).pipe(res);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, origin: `http://127.0.0.1:${server.address().port}` })));
}

const AR = 'هذا التطبيق مفتوح في نافذة أخرى';
const report = [];
const fail = (m) => report.push(`FAIL: ${m}`);

let browser;
let srv;
try {
  srv = await serve(SERVE);
  browser = await chromium.launch({ headless: true, executablePath, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const context = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 2 });
  const a = await context.newPage();
  const aErrors = [];
  a.on('pageerror', (e) => aErrors.push(String(e && e.message)));
  await a.goto(srv.origin + '/index.html', { waitUntil: 'load' });
  await a.waitForFunction(() => !!window.ForgePersistence || !!window.ForgePersistenceError, null, { timeout: 30000 });
  const first = await a.evaluate(() => ({ mode: window.ForgePersistence ? window.ForgePersistence.mode : null, error: window.ForgePersistenceError || null, banner: (() => { const n = document.getElementById('second-instance'); return n ? !n.hasAttribute('hidden') : null; })() }));
  if (first.error) fail(`the first tab could not open the database: ${first.error}`);
  else {
    if (first.mode !== 'read-write') fail(`the first tab opened ${first.mode}`);
    if (first.banner) fail('the first tab shows the second-instance banner: it holds the database');
    else report.push('first tab: read-write, no banner');

    const b = await context.newPage();
    const bErrors = [];
    b.on('pageerror', (e) => bErrors.push(String(e && e.message)));
    await b.goto(srv.origin + '/index.html', { waitUntil: 'load' });
    await b.waitForFunction(() => !!window.ForgePersistence || !!window.ForgePersistenceError, null, { timeout: 30000 });
    // The first load opens the how-it-works panel over the shell; a shot taken under it shows the panel, not the banner.
    await b.evaluate(() => {
      const btns = Array.from(document.querySelectorAll('button'));
      const ok = btns.find((x) => (x.textContent || '').trim() === 'حسنًا') || btns.find((x) => (x.textContent || '').trim() === 'OK');
      if (ok) ok.click();
    });
    await b.waitForTimeout(250);

    const second = await b.evaluate(() => {
      const n = document.getElementById('second-instance');
      const line = n ? n.querySelector('[data-i18n="shell.secondInstance"]') : null;
      return { mode: window.ForgePersistence ? window.ForgePersistence.mode : null, reason: window.ForgePersistence ? window.ForgePersistence.reason : null, error: window.ForgePersistenceError || null, visible: n ? !n.hasAttribute('hidden') : null, text: line ? line.textContent.trim() : null };
    });
    if (second.error) fail(`the second tab could not open: ${second.error}`);
    else {
      if (second.mode !== 'read-only') fail(`the second tab opened ${second.mode}, not read-only`);
      if (second.reason !== 'another-window') fail(`the second tab's reason is ${JSON.stringify(second.reason)}`);
      if (!second.visible) fail('the second tab is read-only but the banner is not shown: the app never reached the surface');
      if (second.text !== AR) fail(`the second tab's banner reads ${JSON.stringify(second.text)}; expected ${JSON.stringify(AR)}`);
      if (!process.env.FORGE_NO_SHOTS) {
        await b.screenshot({ path: path.join(OUT, 'second-instance-boot-380.png') });
        report.push(`shot: ${OUT}/second-instance-boot-380.png`);
      }
      report.push(`second tab: ${second.mode} (${second.reason}), banner shown, text matches`);
    }

    await a.close();
    let cleared = false;
    try {
      await b.waitForFunction(() => { const n = document.getElementById('second-instance'); return n ? n.hasAttribute('hidden') : false; }, null, { timeout: TAKEOVER_MS });
      cleared = true;
    } catch { /* reported */ }
    if (!cleared) fail(`the banner did not clear within ${TAKEOVER_MS} ms of the first tab closing, so the second tab did not take over`);
    else report.push('second tab took over and cleared the banner');
    if (bErrors.length) fail(`second tab page errors: ${bErrors.join(' | ')}`);
  }
  if (aErrors.length) fail(`first tab page errors: ${aErrors.join(' | ')}`);
} finally {
  if (browser) await browser.close();
  if (srv) srv.server.close();
}

for (const line of report) console.log(line);
if (report.some((l) => l.startsWith('FAIL'))) { console.log('SECOND_INSTANCE_BOOT: RED'); process.exit(1); }
console.log('SECOND_INSTANCE_BOOT: PASS');
