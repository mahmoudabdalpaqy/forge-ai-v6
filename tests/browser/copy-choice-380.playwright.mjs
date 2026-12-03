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
  console.log('COPY_CHOICE_BROWSER: PENDING (no browser library or no chrome binary in this environment)');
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

const putApp = (page, at, extra = {}) => page.evaluate(({ at, extra }) => new Promise((resolve, reject) => {
  const q = indexedDB.open('forge-db', 1);
  q.onupgradeneeded = () => { if (!q.result.objectStoreNames.contains('kv')) q.result.createObjectStore('kv'); };
  q.onerror = () => reject(q.error);
  q.onsuccess = () => {
    const db = q.result;
    const t = db.transaction('kv', 'readwrite');
    const rec = { files: { 'src/fromapp.js': 'app copy' }, hist: [], mem: '', ...extra };
    if (at !== undefined) rec.at = at;
    t.objectStore('kv').put(rec, 'project');
    t.oncomplete = () => { db.close(); resolve(true); };
    t.onerror = () => reject(t.error);
  };
}), { at, extra });

async function setup(page, srv, lang, at) {
  await page.addInitScript(`window.__probeLang = ${JSON.stringify(lang)};`);
  await page.addInitScript(SEED);
  // Every value written to forge.cfg is remembered across the reload, so the restore can be seen even though the app later rewrites cfg in its own shape.
  await page.addInitScript(`(() => { const o = Storage.prototype.setItem; Storage.prototype.setItem = function (k, v) { if (k === 'forge.cfg') { try { const l = JSON.parse(sessionStorage.getItem('probe.cfg') || '[]'); l.push(String(v)); sessionStorage.setItem('probe.cfg', JSON.stringify(l)); } catch (e) {} } return o.call(this, k, v); }; })();`);
  await page.route(/\/vendor\/monaco\//, (r) => r.abort());
  await page.goto(srv.origin + '/index.html', { waitUntil: 'load' });
  await page.waitForFunction(() => window.ForgeKeyStore && window.ForgeKeyStore.available === true && window.ForgeV6Persistence && window.ForgeV6Persistence.runImport, null, { timeout: 15000 });
  const imp = await page.evaluate(async () => { const P = window.ForgeV6Persistence; const r = await P.runImport({ storage: localStorage, store: window.ForgeKeyStore, plan: P.planImport({ storage: localStorage }) }); return { ok: r.ok, reason: r.reason }; });
  if (!imp.ok) fail(`import: ${imp.reason}`);
  const marker = await page.evaluate(() => JSON.parse(localStorage.getItem('forge.import.done')));
  await sleep(700);
  await putApp(page, at === 'newer' ? Date.now() + 3600000 : at === 'older' ? 1000 : undefined);
  await page.evaluate((l) => { localStorage.clear(); localStorage.setItem('forge.ui.lang', l); localStorage.setItem('forge.seen', '1'); }, lang);
  await page.reload({ waitUntil: 'load' });
  await sleep(2500);
  return marker;
}

const read = (page) => page.evaluate(() => {
  const b = document.getElementById('restored');
  let files = null; try { files = JSON.parse(localStorage.getItem('forge.files') || 'null'); } catch (e) {}
  return { cfg: (JSON.parse(sessionStorage.getItem('probe.cfg') || '[]').includes(JSON.stringify({ theme: 'dark' })) ? JSON.stringify({ theme: 'dark' }) : localStorage.getItem('forge.cfg')), title: b ? (b.querySelector('[data-i18n="shell.restored"]') || {}).textContent : null, files: files ? Object.keys(files).sort() : null, shown: !!(b && !b.hidden), hint: b ? (b.querySelector('[data-i18n="shell.restored.hint"]') || {}).textContent : null };
});
const sourceLine = async (page) => {
  await page.evaluate(() => { const b = document.querySelector('#nav button[data-t="set"]'); if (b) b.click(); });
  await page.waitForSelector('#copy-status', { timeout: 6000 }).catch(() => {});
  // The line changes while the copy catches up to the app's work, so one read after a fixed wait measures load order. Read until the
  // text has been the same for 1.2 s (at most 10 s), and say when it never settled.
  const readLine = () => page.evaluate(() => { const n = document.getElementById('copy-status-source'); return n ? n.textContent.trim() : null; });
  let last = await readLine(); let since = Date.now(); const t0 = Date.now();
  while (Date.now() - since < 1200 && Date.now() - t0 < 10000) { await page.waitForTimeout(150); const now = await readLine(); if (now !== last) { last = now; since = Date.now(); } }
  if (Date.now() - since < 1200) { console.log('FAIL: the status line never settled in 10 s'); process.exitCode = 1; globalThis.__neverSettled = true; }
  return last;
};

const SAVED = ['src/a.js', 'src/b.js'];
const WANT = {
  ar: { app: /^آخر استعادة في هذه الجلسة كانت من النسخة التي يحتفظ بها التطبيق نفسه، بتاريخ .+\.$/, appNoTime: /^آخر استعادة في هذه الجلسة كانت من النسخة التي يحتفظ بها التطبيق نفسه\.$/, saved: /^آخر استعادة في هذه الجلسة كانت من النسخة المحفوظة، بتاريخ .+\.$/ },
  en: { app: /^The last restore this session came from the copy the app keeps itself, from .+\.$/, appNoTime: /^The last restore this session came from the copy the app keeps itself\.$/, saved: /^The last restore this session came from the saved copy, from .+\.$/ },
};
// at: newer = the app's copy is later than the saved copy; older = earlier; missing = the record carries no readable time.
const CASES = [
  { at: 'newer', files: ['src/fromapp.js'], kind: 'app' },
  { at: 'older', files: SAVED, kind: 'saved' },
  { at: 'missing', files: SAVED, kind: 'saved' },
];

let browser;
let srv;
try {
  srv = await serve(SERVE);
  console.log(`runner: cpus=${(await import('node:os')).cpus().length} (a serial run on a loaded box is not a product result)`);
  browser = await chromium.launch(FORGE_CHANNEL ? { channel: FORGE_CHANNEL, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] } : { executablePath, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  for (const lang of (process.env.LANGS || 'ar,en').split(',')) {
    for (const c of CASES) {
      const tag = `${lang}/app-${c.at}`;
      const context = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 2 });
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(String(e && e.message)));
      await setup(page, srv, lang, c.at);
      const r = await read(page);
      if (process.env.DBG) console.log(JSON.stringify(await page.evaluate(async () => { const P = window.ForgeV6Persistence; const st = window.ForgeKeyStore; const m = P.parseMarker(await st.get('forge.import.done')); const v = await P.verifyStore({ storage: localStorage, store: st, marker: m }); return { note: sessionStorage.getItem('forge.restore.note'), v, ls: Object.keys(localStorage), mk: m && m.keys }; })));
      if (JSON.stringify(r.files) !== JSON.stringify(c.files)) fail(`${tag}: the project that came back holds ${JSON.stringify(r.files)}, expected ${JSON.stringify(c.files)}`);
      if (r.cfg !== JSON.stringify({ theme: 'dark' })) fail(`${tag}: the rest of the project did not come back with the files: cfg is ${JSON.stringify(r.cfg)}`);
      const TITLE = { ar: 'استُعيد مشروعك', en: 'Your project was restored' }[lang];
      if (!r.shown || r.title !== TITLE) fail(`${tag}: the banner title is ${JSON.stringify(r.title)}, expected ${JSON.stringify(TITLE)} with no source named`);
      if (c.kind === 'saved' && !r.shown) fail(`${tag}: the project came back and nothing said so`);
      if (c.kind === 'app' && r.shown && !/[\d٠-٩]/.test(r.hint || '')) fail(`${tag}: the restored line does not name a time: ${JSON.stringify(r.hint)}`);
      const line = await sourceLine(page);
      if (c.kind === 'app') {
        const st = await page.evaluate(() => { const n = document.getElementById('copy-status-line'); return n ? n.textContent.trim() : null; });
        // The restore brings the app's work keys to the copy and the marker names the carried keys the project holds, so the copy has caught up and
        // verifies; the line is the verified one. A leftover 'older' line here would mean a carried key was never added to the marker.
        if (!/A verified copy exists|توجد نسخة متحقَّق منها/.test(String(st))) fail(`${tag}: the copy should have caught up and verify, and Settings says: ${JSON.stringify(st)}`);
      }
      // The time is judged against the copy's own time (the one the restore carried across the reload, formatted by the product's own
      // function), never against a clock read here: the banner and the Settings line both have to show exactly that.
      if (c.kind !== 'appNoTime') {
        const exp = await page.evaluate((lg) => { let n = null; try { n = JSON.parse(sessionStorage.getItem('forge.restore.note') || 'null'); } catch (e) {} const P = window.ForgeV6Persistence; return n && n.at && P && P.copyTime ? P.copyTime(n.at, lg) : null; }, lang);
        if (!exp) fail(`${tag}: the restore carried no time for the copy`);
        else {
          if (!(r.hint || '').includes(exp)) fail(`${tag}: the banner does not show the copy's time ${JSON.stringify(exp)}: ${JSON.stringify(r.hint)}`);
          if (!(line || '').includes(exp)) fail(`${tag}: the Settings line does not show the copy's time ${JSON.stringify(exp)}: ${JSON.stringify(line)}`);
        }
      }
      if (!line || !WANT[lang][c.kind].test(line)) fail(`${tag}: the Settings source line reads ${JSON.stringify(line)}`);
      const notes = await page.evaluate(() => { const t = (document.getElementById('setbox') || document.body).innerText || ''; return { selling: /Selling what you build|Security boundary|Notes\b/.test(t), ar: /[\u0600-\u06FF]/.test(t), clear: (document.getElementById('clr') || {}).textContent }; });
      if (lang === 'ar' && notes.selling) fail(`${tag}: English notes are still in the Arabic Settings`);
      if (lang === 'ar' && notes.clear !== 'مسح المحادثة والمشروع') fail(`${tag}: the clear button reads ${JSON.stringify(notes.clear)}`);
      if (lang === 'en' && notes.clear !== 'Clear chat and project') fail(`${tag}: the clear button reads ${JSON.stringify(notes.clear)}`);
      if (!process.env.FORGE_NO_SHOTS && c.at === 'newer') { await page.setViewportSize({ width: WIDTH, height: 2100 }); await page.evaluate(() => window.scrollTo(0, 0)); await page.waitForTimeout(250); await page.screenshot({ path: path.join(OUT, `banner-settings-${lang}-380.png`) }); await page.setViewportSize({ width: WIDTH, height: HEIGHT }); }
      if (!process.env.FORGE_NO_SHOTS && c.at === 'newer') { await page.evaluate(() => { const n = document.getElementById('clr'); if (n) n.scrollIntoView({ block: 'end' }); }); await page.waitForTimeout(200); await page.screenshot({ path: path.join(OUT, `notes-${lang}-380.png`) }); }
      if (!process.env.FORGE_NO_SHOTS && c.at === 'newer') { await page.evaluate(() => { const n = document.getElementById('copy-status'); if (n) n.scrollIntoView({ block: 'center' }); }); await page.waitForTimeout(150); await page.screenshot({ path: path.join(OUT, `copy-source-app-${lang}-380.png`) }); }
      report.push(`${tag}: files ${JSON.stringify(r.files)}; banner ${r.shown ? JSON.stringify(r.hint) : 'none'}; Settings ${JSON.stringify(line)}`);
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
if (globalThis.__neverSettled || report.some((l) => l.startsWith('FAIL'))) { console.log('COPY_CHOICE: RED'); process.exit(1); }
console.log('COPY_CHOICE: PASS');
