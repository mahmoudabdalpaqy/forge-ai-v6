#!/usr/bin/env node
// tests/browser/import-entry-380.playwright.mjs
// The import's entry point as a person meets it: a control in the Files tab, in the page's language, that opens a preview of what an
// older project would bring across - drawn from the same plan the run will use - and says in the same breath that the transfer
// itself is not enabled yet. Nothing in the browser's storage changes when it is used.
// Exits 2 when no browser is available.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { bannerFailures } from './banner-checks.mjs';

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
  console.log('IMPORT_RUN_BROWSER: PENDING (no browser library or no chrome binary in this environment)');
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

const SEED = `(() => {
  try {
    localStorage.setItem('forge.ui.lang', window.__probeLang || 'ar');
    localStorage.setItem('forge.seen', '1');
    localStorage.setItem('forge.cfg', JSON.stringify({ theme: 'dark' }));
    localStorage.setItem('forge.files', JSON.stringify({ 'src/a.js': 'console.log(1)' }));
    localStorage.setItem('forge.broken.one', '{not json');
  } catch (e) {}
})();`;

const report = [];
const fail = (m) => report.push(`FAIL: ${m}`);
const EXPECT = {
  ar: 'لم يكتمل الاستيراد ولم يتغيّر شيء. النسخة المحفوظة السابقة كما هي، ومشروعك نفسه لم يتغيّر.',
  en: 'The import did not finish and nothing changed. The earlier saved copy is as it was, and your project itself did not change.',
};
let browser;
let srv;
try {
  srv = await serve(SERVE);
  browser = await chromium.launch({ headless: true, executablePath, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  for (const lang of ['ar', 'en']) {
    const context = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 2 });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e && e.message)));
    await page.addInitScript(`window.__probeLang = ${JSON.stringify(lang)};`);
    await page.addInitScript(SEED);
    await page.goto(srv.origin + '/index.html', { waitUntil: 'load' });
    await page.waitForFunction(() => !!document.getElementById('import-entry') && window.ForgeKeyStore && window.ForgeKeyStore.available === true, null, { timeout: 30000 });
    const rawBefore = await page.evaluate(() => JSON.stringify(Object.fromEntries(Object.keys(localStorage).filter((k) => k !== 'forge.import.done').sort().map((k) => [k, localStorage.getItem(k)]))));
    const storeSnap = () => page.evaluate(async () => { const s = window.ForgeKeyStore; const ks = (await s.keys()).sort(); return JSON.stringify(await Promise.all(ks.map(async (k) => [k, await s.get(k)]))); });
    await page.waitForTimeout(1200); // the app's own boot writes reach the store a moment after load; the snapshot is taken after them
    const storeBefore = await storeSnap();
    // The second write the store is asked for fails, the way a full or blocked disk does.
    await page.evaluate(() => { const s = window.ForgeKeyStore; const set = s.set.bind(s); let n = 0; s.set = async (k, v) => { n += 1; if (n === 2) throw new Error('disk full'); return set(k, v); }; });
    await page.evaluate(() => document.getElementById('import-entry').click());
    await page.waitForTimeout(250);
    await page.evaluate(() => { const t = document.getElementById('import-backup'); if (t) { t.disabled = false; t.checked = true; t.dispatchEvent(new Event('change')); } });
    await page.evaluate(() => document.getElementById('import-start').click());
    await page.waitForTimeout(900);
    const out = await page.evaluate(() => ({ status: (document.getElementById('import-status') || {}).textContent, marker: !!localStorage.getItem('forge.import.done'), raw: JSON.stringify(Object.fromEntries(Object.keys(localStorage).filter((k) => k !== 'forge.import.done').sort().map((k) => [k, localStorage.getItem(k)]))), startDisabled: !!document.getElementById('import-start').disabled, scrollX: document.documentElement.scrollWidth - document.documentElement.clientWidth }));
    if (out.status !== EXPECT[lang]) fail(`${lang}: the panel says ${JSON.stringify(out.status)}, expected ${JSON.stringify(EXPECT[lang])}`);
    if ((await storeSnap()) !== storeBefore) fail(`${lang}: a failed run changed what the store holds (staging left behind or a key overwritten)`);
    if (out.marker) fail(`${lang}: a run that failed left a marker`);
    if (out.raw !== rawBefore) fail(`${lang}: a run that failed changed the project in the browser`);
    if (!out.startDisabled) fail(`${lang}: the start control can be pressed again on a plan that just failed`);
    if (out.scrollX > 0) fail(`${lang}: the page scrolls sideways by ${out.scrollX}px`);
    if (!process.env.FORGE_NO_SHOTS) await page.screenshot({ path: path.join(OUT, `import-run-stopped-${lang}-380.png`) });
    report.push(`${lang}: failed while staging -> ${JSON.stringify(out.status)}; no marker; project unchanged`);
    if (errors.length) fail(`${lang}: page errors: ${errors.join(' | ')}`);
    await context.close();
  }
} catch (e) {
  fail(`probe crashed: ${e && e.message}`);
} finally {
  if (browser) await browser.close();
  if (srv) srv.server.close();
}
for (const line of report) console.log(line);
if (report.some((l) => l.startsWith('FAIL'))) { console.log('IMPORT_RUN: RED'); process.exit(1); }
console.log('IMPORT_RUN: PASS');
