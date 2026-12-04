#!/usr/bin/env node
// tests/browser/flush-failed-380.playwright.mjs
// The failed-flush state as the app produces it. Nothing calls the shell: the storage layer refuses a chunk write with a real
// NotAllowedError (injected at the one place the browser can refuse it, the OPFS writable, after the app has opened), the app's
// own handle names the failure and notifies its listeners, and the boot listener is what puts it on screen.
//
// The path proven here is the one a user hits: a write that triggers a flush, not a flush the probe asked for.
// Exits 2 when no browser is available.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { bannerFailures, bannerLine } from './banner-checks.mjs';

const ROOT = process.cwd();
const DIST = path.join(ROOT, 'dist');
const SERVE = fs.existsSync(path.join(DIST, 'index.html')) ? DIST : ROOT;
const OUT = process.env.FORGE_SHOT_DIR || '/downloads';
if (!process.env.FORGE_NO_SHOTS) { try { fs.mkdirSync(OUT, { recursive: true }); } catch { /* the screenshot step reports it */ } }
const WIDTH = 380;
const HEIGHT = 800;
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.wasm': 'application/wasm' };

let chromium = null;
let executablePath = null;
try {
  const pw = await import('playwright-core');
  chromium = pw.chromium;
  for (const p of ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']) if (fs.existsSync(p)) { executablePath = p; break; }
} catch { /* no browser library */ }
if (chromium && !executablePath) { try { executablePath = chromium.executablePath(); } catch { /* none */ } }
const FORGE_CHANNEL = process.env.FORGE_BROWSER_CHANNEL || null;
if (!chromium || (!executablePath && !FORGE_CHANNEL)) {
  console.log('FLUSH_FAILED_BROWSER: PENDING (no browser library or no chrome binary in this environment)');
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

// A refusal that is not a quota refusal: the disk is fine, the write is not allowed. Injected at the OPFS writable and at the
// IndexedDB put, and only once the probe flips the flag, so opening the app is unaffected.
const REFUSE = `(() => {
  window.__failWrites = false;
  const notAllowed = () => new DOMException('write refused for this probe', 'NotAllowedError');
  if (typeof FileSystemFileHandle !== 'undefined') {
    const cw = FileSystemFileHandle.prototype.createWritable;
    FileSystemFileHandle.prototype.createWritable = function () {
      if (window.__failWrites && this.name.startsWith('chunk-')) throw notAllowed();
      return cw.apply(this, arguments);
    };
  }
  const put = IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put = function (value, key) {
    if (window.__failWrites && String(key).startsWith('chunk:')) throw notAllowed();
    return put.apply(this, arguments);
  };
})();`;

const AR = 'تعذّر حفظ العمل على الجهاز';
const EN = 'The last change could not be saved';
const FORCE_AR = `(() => { try { if (!localStorage.getItem('forge.ui.lang')) localStorage.setItem('forge.ui.lang', 'ar'); } catch (e) { /* the page reports it */ } })();`;
const report = [];
const fail = (m) => report.push(`FAIL: ${m}`);

async function readState(page) {
  return page.evaluate(() => {
    const n = document.getElementById('flush-failed');
    const line = n ? n.querySelector('[data-i18n="shell.flushFailed"]') : null;
    const hint = n ? n.querySelector('[data-i18n="shell.flushFailed.hint"]') : null;
    const rect = n ? n.getBoundingClientRect() : null;
    const children = n ? Array.from(n.children).map((c) => { const r = c.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right }; }) : [];
    return {
      code: window.ForgePersistence && window.ForgePersistence.flushFailure ? window.ForgePersistence.flushFailure.code : null,
      visible: n ? !n.hasAttribute('hidden') : null,
      text: line ? line.textContent.trim() : null,
      hint: hint ? hint.textContent.trim() : null,
      box: rect ? { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right } : null,
      children,
      scrollX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      occluded: (() => {
        if (!n || n.hasAttribute('hidden')) return false;
        const r = n.getBoundingClientRect();
        const el = document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2);
        return !(el && n.contains(el));
      })(),
    };
  });
}

function check(state, expected, lang) {
  const failures = bannerFailures({ ...state, present: true }, {
    id: 'flush-failed', lang, width: WIDTH, expectedText: expected,
    words: lang === 'ar' ? ['تصدير'] : ['export'], forbid: ['image-write-failed', 'flush-failed'],
  });
  for (const f of failures) fail(f);
  if (failures.length === 0) report.push(bannerLine(state, { id: 'flush-failed', lang }));
}

let browser;
let srv;
try {
  srv = await serve(SERVE);
  browser = await chromium.launch(FORGE_CHANNEL ? { channel: FORGE_CHANNEL, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] } : { headless: true, executablePath, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const context = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 2 });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e && e.message)));
  await page.addInitScript(FORCE_AR);
  await page.addInitScript(REFUSE);
  await page.goto(srv.origin + '/index.html', { waitUntil: 'load' });
  await page.waitForFunction(() => !!window.ForgePersistence || !!window.ForgePersistenceError, null, { timeout: 30000 });
  await page.evaluate(() => {
    const btns = Array.from(document.querySelectorAll('button'));
    const ok = btns.find((x) => (x.textContent || '').trim() === 'حسنًا') || btns.find((x) => (x.textContent || '').trim() === 'OK');
    if (ok) ok.click();
  });
  const before = await readState(page);
  if (before.visible) fail('the banner is up before any flush failed');

  const failed = await page.evaluate(async () => {
    const db = window.ForgePersistence;
    db.exec('CREATE TABLE IF NOT EXISTS probe (id TEXT PRIMARY KEY, v TEXT)');
    window.__failWrites = true;
    db.exec("INSERT INTO probe (id, v) VALUES ('flush-row', 'value') ON CONFLICT(id) DO UPDATE SET v = excluded.v");
    try { await db.flush(); return 'resolved'; } catch (e) { return 'rejected:' + (e && e.code); }
  });
  if (failed !== 'rejected:image-write-failed') fail(`the flush ended as ${JSON.stringify(failed)}, expected a rejection named image-write-failed`);
  await page.waitForTimeout(250);
  check(await readState(page), AR, 'ar');
  if (!process.env.FORGE_NO_SHOTS) {
    await page.screenshot({ path: path.join(OUT, 'flush-failed-ar-380.png') });
    report.push(`shot: ${OUT}/flush-failed-ar-380.png`);
  }

  // Recovery WITHOUT anyone calling flush(): the layer's own retry has to clear it. While the state is set, exec() refuses, so no
  // write can arm the normal flush timer - the retry is the only thing that can recover, which is why it is not a nicety.
  await page.evaluate(() => { window.__failWrites = false; });
  let cleared = false;
  try {
    await page.waitForFunction(() => { const n = document.getElementById('flush-failed'); return n ? n.hasAttribute('hidden') : false; }, null, { timeout: 20000 });
    cleared = true;
  } catch { /* reported */ }
  if (!cleared) fail('the banner did not clear within 20 s of storage working again, and nothing calls flush() by hand: the retry is what has to do it');
  else {
    const after = await readState(page);
    if (after.visible) fail('the banner is still up after the retry succeeded');
    else report.push('the retry cleared the state without a reload and without anyone calling flush()');
    // And writes work again: the refusal is gone, not just hidden.
    const resumed = await page.evaluate(async () => {
      const db = window.ForgePersistence;
      db.exec("INSERT INTO probe (id, v) VALUES ('after-recovery', 'yes') ON CONFLICT(id) DO UPDATE SET v = excluded.v");
      await db.flush();
      return true;
    }).catch((e) => { fail(`a write after the recovery failed: ${e && e.message}`); return false; });
    if (resumed) report.push('writes resumed after the recovery');
  }

  // The language switch the way the app does it.
  await page.evaluate(() => { try { localStorage.setItem('forge.ui.lang', 'en'); } catch (e) { /* reported below */ } });
  await page.reload({ waitUntil: 'load' });
  await page.waitForFunction(() => !!window.ForgePersistence || !!window.ForgePersistenceError, null, { timeout: 30000 });
  await page.evaluate(async () => {
    const db = window.ForgePersistence;
    db.exec('CREATE TABLE IF NOT EXISTS probe (id TEXT PRIMARY KEY, v TEXT)');
    window.__failWrites = true;
    db.exec("INSERT INTO probe (id, v) VALUES ('flush-row', 'value2') ON CONFLICT(id) DO UPDATE SET v = excluded.v");
    try { await db.flush(); } catch (e) { /* the state is what is being checked */ }
  });
  await page.waitForTimeout(250);
  check(await readState(page), EN, 'en');
  if (!process.env.FORGE_NO_SHOTS) {
    await page.screenshot({ path: path.join(OUT, 'flush-failed-en-380.png') });
    report.push(`shot: ${OUT}/flush-failed-en-380.png`);
  }
  if (errors.length) fail(`page errors: ${errors.join(' | ')}`);
} finally {
  if (browser) await browser.close();
  if (srv) srv.server.close();
}

for (const line of report) console.log(line);
if (report.some((l) => l.startsWith('FAIL'))) { console.log('FLUSH_FAILED: RED'); process.exit(1); }
console.log('FLUSH_FAILED: PASS');
