#!/usr/bin/env node
// tests/browser/storage-too-small-380.playwright.mjs
// The storage-too-small state as the app produces it: no probe calls the shell. The quota refusal is injected at the one place
// the browser can refuse a write (IDBObjectStore.put for the open-time probe key), and everything after it is the app's own
// path - openWritable probes storage, names the state, boot shows it. That injection is the limit of this probe: it does not
// fill a real quota, which cannot be done at 10 GiB in a test. The layer's conversion of a real QuotaExceededError is covered
// by the node tests; what this proves is that a refusal at open reaches a user's screen in both languages.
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
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.wasm': 'application/wasm' };

let chromium = null;
let executablePath = null;
try {
  const pw = await import('playwright-core');
  chromium = pw.chromium;
  for (const p of ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']) if (fs.existsSync(p)) { executablePath = p; break; }
} catch { /* no browser library */ }
if (!chromium || !executablePath) {
  console.log('STORAGE_TOO_SMALL_BROWSER: PENDING (no browser library or no chrome binary in this environment)');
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

const AR = 'التخزين ممتلئ أو غير كافٍ لهذا المشروع';
const EN = 'storage is full or too small for this project';
const report = [];
const fail = (m) => report.push(`FAIL: ${m}`);

// The refusal, injected before any app script runs. It is placed at BOTH backends the layer can use, and only for the open-time
// probe file/key, so the rest of the page behaves: on the Origin Private File System the writable for the probe file refuses,
// and in IndexedDB the probe key refuses. Which one fires depends on the backend this browser gives the app, and the probe
// reports that backend rather than assuming it.
const REFUSE = `(() => {
  const put = IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put = function (value, key) {
    if (key === 'storage-probe') throw new DOMException('quota refused for this probe', 'QuotaExceededError');
    return put.apply(this, arguments);
  };
  if (typeof FileSystemFileHandle !== 'undefined') {
    const cw = FileSystemFileHandle.prototype.createWritable;
    FileSystemFileHandle.prototype.createWritable = function () {
      if (this.name === 'storage-probe') throw new DOMException('quota refused for this probe', 'QuotaExceededError');
      return cw.apply(this, arguments);
    };
  }
})();`;

async function readState(page) {
  return page.evaluate(() => {
    const n = document.getElementById('storage-too-small');
    const line = n ? n.querySelector('[data-i18n="shell.storageTooSmall"]') : null;
    const hint = n ? n.querySelector('[data-i18n="shell.storageTooSmall.hint"]') : null;
    const rect = n ? n.getBoundingClientRect() : null;
    const children = n ? Array.from(n.children).map((c) => { const r = c.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right }; }) : [];
    return {
      storage: window.ForgePersistence ? window.ForgePersistence.storage : null,
      backend: window.ForgePersistence ? window.ForgePersistence.backend : null,
      code: window.ForgePersistence ? (window.ForgePersistence.flushFailure ? window.ForgePersistence.flushFailure.code : null) : null,
      error: window.ForgePersistenceError || null,
      visible: n ? !n.hasAttribute('hidden') : null,
      text: line ? line.textContent.trim() : null,
      hint: hint ? hint.textContent.trim() : null,
      box: rect ? { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right } : null,
      children,
      scrollX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      runLine: (() => { const r = document.getElementById('runst'); return r ? r.textContent.trim() : null; })(),
    };
  });
}

function check(state, expected, lang) {
  if (state.error) { fail(`${lang}: the page could not open the database: ${state.error}`); return; }
  if (state.storage !== 'too-small') fail(`${lang}: the handle's storage is ${JSON.stringify(state.storage)}, not too-small`);
  if (state.code !== 'storage-too-small') fail(`${lang}: the named state is ${JSON.stringify(state.code)}`);
  if (!state.visible) { fail(`${lang}: storage is too-small but nothing is on screen`); return; }
  if (state.text !== expected) fail(`${lang}: the banner reads ${JSON.stringify(state.text)}; expected ${JSON.stringify(expected)}`);
  if (!state.hint || state.hint.length < 20) fail(`${lang}: the hint line is ${JSON.stringify(state.hint)}`);
  const b = state.box;
  if (!b || b.bottom - b.top < 40) fail(`${lang}: the banner has no real height (${b ? b.bottom - b.top : 'none'})`);
  if (b && (b.left < 0 || b.right > WIDTH + 0.5)) fail(`${lang}: the banner leaves the ${WIDTH}px viewport (${b.left}..${b.right})`);
  for (const c of state.children) {
    if (b && (c.top < b.top - 0.5 || c.bottom > b.bottom + 0.5)) fail(`${lang}: a line runs out of the banner (${c.top}..${c.bottom} vs ${b.top}..${b.bottom})`);
    if (c.right > WIDTH + 0.5 || c.left < -0.5) fail(`${lang}: a line leaves the viewport (${c.left}..${c.right})`);
  }
  if (state.scrollX > 0) fail(`${lang}: the page scrolls sideways by ${state.scrollX}px`);
  report.push(`${lang}: visible on ${state.backend}, text and hint match, contained, no sideways scroll (${Math.round(b ? b.bottom - b.top : 0)}px)`);
}

let browser;
let srv;
try {
  srv = await serve(SERVE);
  browser = await chromium.launch({ headless: true, executablePath, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const context = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 2 });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e && e.message)));
  await page.addInitScript(REFUSE);
  await page.goto(srv.origin + '/index.html', { waitUntil: 'load' });
  await page.waitForFunction(() => !!window.ForgePersistence || !!window.ForgePersistenceError, null, { timeout: 30000 });
  await page.evaluate(() => {
    const btns = Array.from(document.querySelectorAll('button'));
    const ok = btns.find((x) => (x.textContent || '').trim() === 'حسنًا') || btns.find((x) => (x.textContent || '').trim() === 'OK');
    if (ok) ok.click();
  });
  await page.waitForTimeout(250);
  check(await readState(page), AR, 'ar');
  if (!process.env.FORGE_NO_SHOTS) {
    await page.screenshot({ path: path.join(OUT, 'storage-too-small-ar-380.png') });
    report.push(`shot: ${OUT}/storage-too-small-ar-380.png`);
  }
  // The language switch the way the app does it, not by calling the shell.
  await page.evaluate(() => { try { localStorage.setItem('forge.ui.lang', 'en'); } catch (e) { /* reported below */ } });
  await page.reload({ waitUntil: 'load' });
  await page.waitForFunction(() => !!window.ForgePersistence || !!window.ForgePersistenceError, null, { timeout: 30000 });
  await page.waitForTimeout(250);
  check(await readState(page), EN, 'en');
  if (!process.env.FORGE_NO_SHOTS) {
    await page.screenshot({ path: path.join(OUT, 'storage-too-small-en-380.png') });
    report.push(`shot: ${OUT}/storage-too-small-en-380.png`);
  }
  if (errors.length) fail(`page errors: ${errors.join(' | ')}`);
} finally {
  if (browser) await browser.close();
  if (srv) srv.server.close();
}

for (const line of report) console.log(line);
if (report.some((l) => l.startsWith('FAIL'))) { console.log('STORAGE_TOO_SMALL: RED'); process.exit(1); }
console.log('STORAGE_TOO_SMALL: PASS');
