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
if (chromium && !executablePath) { try { executablePath = chromium.executablePath(); } catch { /* registry browser not installed */ } }
const FORGE_CHANNEL = process.env.FORGE_BROWSER_CHANNEL || null;
if (!chromium || (!executablePath && !FORGE_CHANNEL)) {
  console.log('SAVED_COPY_BROWSER: PENDING (no browser library or no chrome binary in this environment)');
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

async function importNow(page) {
  // The product's own plan and run, called directly: the panel's press is a check until the run is put back into it.
  await page.waitForFunction(() => window.ForgeKeyStore && window.ForgeKeyStore.available === true && window.ForgeV6Persistence && window.ForgeV6Persistence.runImport, null, { timeout: 15000 });
  return page.evaluate(async () => {
    const P = window.ForgeV6Persistence;
    const plan = P.planImport({ storage: localStorage });
    const r = await P.runImport({ storage: localStorage, store: window.ForgeKeyStore, plan });
    return { ok: r.ok, reason: r.reason, markerInStore: r.markerInStore };
  });
}
const snapshot = (page) => page.evaluate(() => ({ cfg: localStorage.getItem('forge.cfg'), files: localStorage.getItem('forge.files'), marker: !!localStorage.getItem('forge.import.done') }));
const banner = (page) => page.evaluate(() => {
  const b = document.getElementById('restored');
  const r = b ? b.getBoundingClientRect() : null;
  return { shown: !!(b && !b.hidden && r && r.height > 0), title: b ? (b.querySelector('[data-i18n="shell.restored"]') || {}).textContent : null, hint: b ? (b.querySelector('[data-i18n="shell.restored.hint"]') || {}).textContent : null };
});
const settingsLine = async (page) => {
  await page.evaluate(() => { const b = document.querySelector('#nav button[data-t="set"]'); if (b) b.click(); });
  // The line is drawn when the copy has been checked, which can include one retry for a save that had not caught up yet.
  await page.waitForSelector('#copy-status', { timeout: 6000 }).catch(() => {});
  // Same rule as copy-choice-380: the line changes while the copy catches up, so wait until it has been unchanged for 1.2 s (at most 10 s).
  const readLine = () => page.evaluate(() => { const l = document.getElementById('copy-status-line'); return l ? l.textContent.trim() : null; });
  let last = await readLine(); let since = Date.now(); const t0 = Date.now();
  while (Date.now() - since < 1200 && Date.now() - t0 < 10000) { await page.waitForTimeout(150); const now = await readLine(); if (now !== last) { last = now; since = Date.now(); } }
  if (Date.now() - since < 1200) { console.log('FAIL: the status line never settled in 10 s'); process.exitCode = 1; globalThis.__neverSettled = true; }
  return page.evaluate(() => {
    const n = document.getElementById('copy-status');
    const l = document.getElementById('copy-status-line');
    return { present: !!n, line: l ? l.textContent.trim() : null, controls: n ? n.querySelectorAll('input,button,select,textarea').length : -1, scrollX: document.documentElement.scrollWidth - document.documentElement.clientWidth };
  });
};

const TEXT = {
  ar: { restored: 'استُعيد مشروعك', ok: /^توجد نسخة متحقَّق منها بتاريخ .+\. تُعيد هذه النسخة مشروعك إذا فُقدت نسخة المتصفح\.$/, bad: 'تعذّر التحقق من النسخة المحفوظة الآن، ولن تُستخدم لإعادة مشروعك.', partial: 'توجد نسخة محفوظة، لكنها لا تُستخدم لأن في مشروعك الحالي جزءًا ناقصًا. تُركت النسخة المحفوظة كما هي، فلا يعود إليك شيء حذفتَه.' },
  en: { restored: 'Your project was restored', ok: /^A verified copy exists, from .+\. It brings your project back if this browser's copy goes missing\.$/, bad: 'The saved copy could not be verified now, so it will not be used to bring your project back.', partial: 'A saved copy exists, but it is not being used because your current project is missing part of itself. The saved copy is left alone, so nothing you deleted comes back.' },
};

let browser;
let srv;
try {
  srv = await serve(SERVE);
  console.log(`runner: cpus=${(await import('node:os')).cpus().length} (a serial run on a loaded box is not a product result)`);
  browser = await chromium.launch(FORGE_CHANNEL ? { channel: FORGE_CHANNEL, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] } : { executablePath, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  for (const lang of ['ar', 'en']) {
    for (const mode of ['wipe', 'partial']) {
      const tag = `${lang}/${mode}`;
      const context = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 2 });
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(String(e && e.message)));
      await page.addInitScript(`window.__probeLang = ${JSON.stringify(lang)};`);
      await page.addInitScript(SEED);
      await page.route(/\/vendor\/monaco\//, (r) => r.abort());
  await page.goto(srv.origin + '/index.html', { waitUntil: 'load' });
      const imp = await importNow(page);
      if (!imp.ok) fail(`${tag}: the import did not finish: ${imp.reason}`);
      if (imp.markerInStore !== true) fail(`${tag}: the marker has no second home in the store`);
      const before = await snapshot(page);
      const b0 = await banner(page);
      if (b0.shown) fail(`${tag}: the restored line is up before anything was restored`);
      if (mode === 'wipe') {
        await page.evaluate((l) => { localStorage.clear(); localStorage.setItem('forge.ui.lang', l); localStorage.setItem('forge.seen', '1'); }, lang);
      } else {
        await page.evaluate(() => { localStorage.removeItem('forge.files'); });
      }
      await page.reload({ waitUntil: 'load' });
      await sleep(1800);
      const after = await snapshot(page);
      const b = await banner(page);
      if (mode === 'wipe') {
        if (after.files !== before.files || after.cfg !== before.cfg) fail(`${tag}: the project that came back is not the project that was saved`);
        if (!after.marker) fail(`${tag}: the marker did not come back beside the project`);
        if (!b.shown) fail(`${tag}: the project came back and nothing said so`);
        if (!process.env.FORGE_NO_SHOTS) await page.locator('#restored').screenshot({ path: path.join(OUT, `restore-banner-${lang}-380.png`) }).catch(() => {});
        if (b.title !== TEXT[lang].restored) fail(`${tag}: the restored line reads ${JSON.stringify(b.title)}`);
        if (lang === 'en' && !/\b\d{1,2} [A-Z][a-z]+ \d{4}, \d{1,2}:\d{2} [ap]m\b/.test(b.hint || '')) fail(`${tag}: the English time is not a written date: ${JSON.stringify(b.hint)}`);
        if (!b.hint || /\{time\}/.test(b.hint) || !/[\d٠-٩]/.test(b.hint)) fail(`${tag}: the restored line does not name the copy's time: ${JSON.stringify(b.hint)}`);
        const s = await settingsLine(page);
        if (!s.present || !TEXT[lang].ok.test(s.line || '')) fail(`${tag}: Settings line reads ${JSON.stringify(s.line)}`);
        if (!process.env.FORGE_NO_SHOTS) { await page.evaluate(() => { const n = document.getElementById('copy-status'); if (n) { n.scrollIntoView({ block: 'center' }); } }); await page.waitForTimeout(150); await page.screenshot({ path: path.join(OUT, `copy-status-verified-${lang}-380.png`) }); }
        if (s.controls !== 0) fail(`${tag}: the Settings block carries ${s.controls} controls; it must carry none`);
        if (s.scrollX > 0) fail(`${tag}: the page scrolls sideways by ${s.scrollX}px`);
        // An ordinary edit keeps the copy current instead of ageing it: the key's own time moves, and the marker's time stays the files' time.
        const edit = await page.evaluate(async () => {
          const m0 = JSON.parse(localStorage.getItem('forge.import.done'));
          await new Promise((r) => setTimeout(r, 30));
          window.Forge.storage.writeJson('forge.cfg', { theme: 'light' });
          await new Promise((r) => setTimeout(r, 600));
          const m1 = JSON.parse(localStorage.getItem('forge.import.done'));
          const inStore = await window.ForgeKeyStore.get('forge.cfg');
          const markerInStore = JSON.parse(await window.ForgeKeyStore.get('forge.import.done'));
          return { moved: m1.checksums['forge.cfg'] !== m0.checksums['forge.cfg'], at: (m1.times && m1.times['forge.cfg'] > ((m0.times && m0.times['forge.cfg']) || 0)) && m1.at === m0.at, store: inStore, storeMarkerMatches: markerInStore.checksums['forge.cfg'] === m1.checksums['forge.cfg'] };
        });
        if (edit.store !== '{"theme":"light"}') fail(`${tag}: the edit did not reach the store (${edit.store})`);
        if (!edit.moved || !edit.at) fail(`${tag}: the edit left the marker ageing`);
        if (!edit.storeMarkerMatches) fail(`${tag}: the store's copy of the marker does not match the browser's`);
        await page.evaluate(() => { const b = document.querySelector('#nav button[data-t="chat"]') || document.querySelector('#nav button'); if (b) b.click(); window.scrollTo(0, 0); });
        if (!process.env.FORGE_NO_SHOTS) await page.screenshot({ path: path.join(OUT, `restored-${lang}-380.png`) });
        report.push(`${tag}: restored ${JSON.stringify(b.title)} / ${JSON.stringify(b.hint)}; settings ${JSON.stringify(s.line)}; edit kept copy current`);
      } else {
        if (b.shown) fail(`${tag}: a partly missing project was announced as restored`);
        if (after.files !== null) fail(`${tag}: a partly missing project was written to`);
        const s = await settingsLine(page);
        if (!s.present || s.line !== TEXT[lang].partial) fail(`${tag}: Settings line reads ${JSON.stringify(s.line)}, expected the copy is not used`);
        if (!process.env.FORGE_NO_SHOTS) { await page.evaluate(() => { const n = document.getElementById('copy-status'); if (n) { n.scrollIntoView({ block: 'center' }); } }); await page.waitForTimeout(150); await page.screenshot({ path: path.join(OUT, `copy-status-partial-${lang}-380.png`) }); }
        report.push(`${tag}: nothing restored, no restored line, Settings says ${JSON.stringify(s.line)}`);
      }
      if (errors.length) fail(`${tag}: page errors: ${errors.join(' | ')}`);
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
if (globalThis.__neverSettled || report.some((l) => l.startsWith('FAIL'))) { console.log('SAVED_COPY: RED'); process.exit(1); }
console.log('SAVED_COPY: PASS');
