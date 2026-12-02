#!/usr/bin/env node
// tests/browser/read-side-380.playwright.mjs
// The switch and the line beside it, on the real page, in both languages. The line is the half that matters: it says which side the
// project is actually read from, and with the switch on and nothing verified it must say the old side, not the one asked for.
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
  console.log('STEPS_BROWSER: PENDING (no browser library or no chrome binary in this environment)');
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
    if (sessionStorage.getItem('probe.seeded')) return;
    sessionStorage.setItem('probe.seeded', '1');
    localStorage.setItem('forge.ui.lang', window.__probeLang || 'ar');
    localStorage.setItem('forge.seen', '1');
    localStorage.setItem('forge.cfg', JSON.stringify({ theme: 'dark' }));
    localStorage.setItem('forge.files', JSON.stringify({ 'src/a.js': 'console.log(1)', 'src/b.js': 'two' }));
  } catch (e) {}
})();`;

const report = [];
const fail = (m) => report.push(`FAIL: ${m}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const STORE_RAW = `(() => { try { if (sessionStorage.getItem('probe.seeded')) return; sessionStorage.setItem('probe.seeded', '1'); localStorage.setItem('forge.ui.lang', window.__probeLang || 'ar'); localStorage.setItem('forge.seen', '1'); localStorage.setItem('forge.cfg', JSON.stringify({ theme: 'dark' })); localStorage.setItem('forge.files', JSON.stringify({ 'src/a.js': 'console.log(1)' })); if (window.__probeRefused) localStorage.setItem('forge.hist', 'not json at all'); } catch (e) {} })();`;
const WANT = {
  ar: { bad: 'تعذّر التحقق من النسخة المحفوظة الآن، ولن تُستخدم لإعادة مشروعك.', refused: 'لا يمكن الاستيراد لأن بعض العناصر المذكورة أعلاه لا تُقرأ كما هي، فلم يُنسخ شيء. مشروعك نفسه لم يتغيّر.', stale: 'تغيّر المشروع منذ المعاينة. خُذ معاينة جديدة.' },
  en: { bad: 'The saved copy could not be verified now, so it will not be used to bring your project back.', refused: 'The import cannot run because some of the items listed above cannot be read as they are, so nothing was copied. Your project itself did not change.', stale: 'The project changed since the preview. Take a new preview.' },
};
const settings = async (page) => {
  await page.evaluate(() => { const b = document.querySelector('#nav button[data-t="set"]'); if (b) b.click(); });
  await page.waitForSelector('#copy-status', { timeout: 6000 }).catch(() => {});
  await page.waitForTimeout(200);
  return page.evaluate(() => { const l = document.getElementById('copy-status-line'); return l ? l.textContent.trim() : null; });
};
const rawFiles = (page) => page.evaluate(() => localStorage.getItem('forge.files'));
const panel = async (page) => {
  await page.evaluate(() => document.getElementById('import-entry').click());
  await page.waitForTimeout(250);
  await page.evaluate(() => { const t = document.getElementById('import-backup'); if (t) { t.disabled = false; t.checked = true; t.dispatchEvent(new Event('change')); } });
  await page.evaluate(() => document.getElementById('import-start').click());
  await page.waitForTimeout(900);
  return page.evaluate(() => ({ status: (document.getElementById('import-status') || {}).textContent, marker: !!localStorage.getItem('forge.import.done') }));
};

let browser;
let srv;
try {
  srv = await serve(SERVE);
  browser = await chromium.launch({ headless: true, executablePath, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  for (const lang of (process.env.LANGS || 'ar,en').split(',')) {
    // Step 6: a store that was corrupted after the import. With the project there, and with the project gone, neither reads from it.
    for (const mode of ['present', 'gone']) {
      const tag = `${lang}/corrupt-${mode}`;
      const context = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 2 });
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(String(e && e.message)));
      await page.addInitScript(`window.__probeLang = ${JSON.stringify(lang)};`);
      await page.addInitScript(STORE_RAW);
      await page.goto(srv.origin + '/index.html', { waitUntil: 'load' });
      await page.waitForFunction(() => window.ForgeKeyStore && window.ForgeKeyStore.available === true && window.ForgeV6Persistence, null, { timeout: 15000 });
      const imp = await page.evaluate(async () => { const P = window.ForgeV6Persistence; const r = await P.runImport({ storage: localStorage, store: window.ForgeKeyStore, plan: P.planImport({ storage: localStorage }) }); return r.ok; });
      if (!imp) fail(`${tag}: import failed`);
      await sleep(600);
      const before = await rawFiles(page);
      await page.evaluate(async () => { await window.ForgeKeyStore.set('forge.files', '{"src/a.js":"CORRUPT'); });
      if (mode === 'gone') await page.evaluate((l) => { localStorage.clear(); localStorage.setItem('forge.ui.lang', l); localStorage.setItem('forge.seen', '1'); }, lang);
      await page.reload({ waitUntil: 'load' });
      await sleep(2500);
      const after = await rawFiles(page);
      const shown = await page.evaluate(() => { const b = document.getElementById('restored'); return !!(b && !b.hidden); });
      const line = await settings(page);
      if (mode === 'present') {
        if (after !== before) fail(`${tag}: the project changed (${after})`);
        if (line !== WANT[lang].bad) fail(`${tag}: Settings reads ${JSON.stringify(line)}`);
      } else {
        if (after !== null && /CORRUPT/.test(after)) fail(`${tag}: the corrupted copy was written into the project`);
        if (shown) fail(`${tag}: a restore was announced from a corrupted copy`);
      }
      report.push(`${tag}: project ${mode === 'present' ? 'unchanged' : JSON.stringify(after)}; restore line ${shown ? 'SHOWN' : 'none'}; Settings ${JSON.stringify(line)}`);
      if (errors.length) fail(`${tag}: page errors: ${errors.join(' | ')}`);
      await context.close();
    }
    // Step 7: a refused key and a changed source are different sentences, and neither writes.
    {
      const tag = `${lang}/refused`;
      const context = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 2 });
      const page = await context.newPage();
      await page.addInitScript(`window.__probeLang = ${JSON.stringify(lang)}; window.__probeRefused = true;`);
      await page.addInitScript(STORE_RAW);
      await page.goto(srv.origin + '/index.html', { waitUntil: 'load' });
      await page.waitForFunction(() => !!document.getElementById('import-entry') && window.ForgeKeyStore && window.ForgeKeyStore.available === true, null, { timeout: 30000 });
      await page.waitForTimeout(1200);
      const storeBefore = await page.evaluate(async () => JSON.stringify((await window.ForgeKeyStore.keys()).sort()));
      const out = await panel(page);
      if (out.status !== WANT[lang].refused) fail(`${tag}: the panel says ${JSON.stringify(out.status)}`);
      if (out.status === WANT[lang].stale) fail(`${tag}: a refused key was reported as a changed source`);
      if (out.marker) fail(`${tag}: a marker was written`);
      const storeAfter = await page.evaluate(async () => JSON.stringify((await window.ForgeKeyStore.keys()).sort()));
      if (storeAfter !== storeBefore) fail(`${tag}: the store changed: ${storeBefore} -> ${storeAfter}`);
      report.push(`${tag}: ${JSON.stringify(out.status)}; no marker; store unchanged`);
      await context.close();
    }
  }
} catch (e) {
  fail(`probe crashed: ${e && e.message}`);
} finally {
  if (browser) await browser.close();
  if (srv) srv.server.close();
}

for (const line of report) console.log(line);
if (report.some((l) => l.startsWith('FAIL'))) { console.log('STEPS: RED'); process.exit(1); }
console.log('STEPS: PASS');
