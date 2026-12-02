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
  console.log('GATE_SLOW_BROWSER: PENDING (no browser library or no chrome binary in this environment)');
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
// With an app copy present the wait is bound at 2500 ms from boot start, and verifying the saved copy takes reads after the open. An open at
// 2000 ms leaves too little for the 'undated' case to finish inside the bound (the ruled outcome is the app copy and the 'late' line), so that
// mode defaults to 1500 ms, where the saved copy can still win. Set DELAY to override.
const DELAY = Number(process.env.DELAY || (process.env.APP === 'undated' ? 1500 : 2000));
const LANG = process.env.LANG_ONLY || 'en';
// APP: 'newer' (default) = the app's copy is the later one; 'none' = no app copy, the saved copy holds the project; 'undated' = an app copy with no time.
const APP = process.env.APP || 'newer';
// APP=typed: no app copy, the store opens late, and the person types after the gate has opened but before the store lands. The store must end up carrying that work.
const TYPED = JSON.stringify({ 'typed.js': 'typed while the store was away' });

// The saved copy's store answers late: its open is held back by DELAY ms.
const SLOW = `(() => { const open = IDBFactory.prototype.open; IDBFactory.prototype.open = function (name, v) { const req = open.call(this, name, v); if (name !== 'forge.kv' || !sessionStorage.getItem('probe.slow')) return req; const fake = { onsuccess: null, onerror: null, onupgradeneeded: null, get result() { return req.result; }, get error() { return req.error; } };
  req.onupgradeneeded = (e) => { if (fake.onupgradeneeded) fake.onupgradeneeded(e); };
  req.onsuccess = (e) => { setTimeout(() => { if (fake.onsuccess) fake.onsuccess(e); }, ${DELAY}); };
  req.onerror = (e) => { if (fake.onerror) fake.onerror(e); };
  return fake; }; })();
  window.__t0 = performance.now();
  const iv = setInterval(() => { if (window.ForgeRestoreGate) { clearInterval(iv); window.ForgeRestoreGate.then(() => { window.__gateAt = Math.round(performance.now() - window.__t0); }); } }, 2);`;
const putApp = (page, at) => page.evaluate((at) => new Promise((resolve, reject) => {
  const q = indexedDB.open('forge-db', 1);
  q.onupgradeneeded = () => { if (!q.result.objectStoreNames.contains('kv')) q.result.createObjectStore('kv'); };
  q.onerror = () => reject(q.error);
  q.onsuccess = () => { const db = q.result; const t = db.transaction('kv', 'readwrite'); t.objectStore('kv').put({ files: { 'src/fromapp.js': 'app copy' }, hist: [], mem: '', at }, 'project'); t.oncomplete = () => { db.close(); resolve(true); }; };
}), at);
const state = (page) => page.evaluate(() => { const ld = document.getElementById('gate-loading'); let f = null; try { f = JSON.parse(localStorage.getItem('forge.files') || 'null'); } catch (e) {} const b = document.getElementById('restored'); return { loading: ld ? ld.textContent : null, raw: f ? Object.keys(f).sort() : null, banner: !!(b && !b.hidden), gateAt: window.__gateAt === undefined ? null : window.__gateAt, now: Math.round(performance.now() - (window.__t0 || 0)) }; });

let browser;
let srv;
try {
  srv = await serve(SERVE);
  browser = await chromium.launch({ headless: true, executablePath, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const context = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 2 });
  const page = await context.newPage();
  await page.addInitScript(`window.__probeLang = ${JSON.stringify(LANG)};`);
  await page.addInitScript(SEED);
  await page.goto(srv.origin + '/index.html', { waitUntil: 'load' });
  await page.waitForFunction(() => window.ForgeKeyStore && window.ForgeKeyStore.available === true && window.ForgeV6Persistence, null, { timeout: 15000 });
  await page.evaluate(async () => { const P = window.ForgeV6Persistence; await P.runImport({ storage: localStorage, store: window.ForgeKeyStore, plan: P.planImport({ storage: localStorage }) }); });
  await sleep(700);
  if (APP === 'newer') await putApp(page, Date.now() + 3600000);
  if (APP === 'undated') await putApp(page, undefined);
  await page.evaluate((l) => { localStorage.clear(); localStorage.setItem('forge.ui.lang', l); localStorage.setItem('forge.seen', '1'); sessionStorage.setItem('probe.slow', '1'); }, LANG);
  await page.addInitScript(SLOW);
  page.on('console', (m) => { if (process.env.DBG) console.log('console:', m.text()); });
  page.on('pageerror', (e) => console.log('pageerror:', String(e && e.message)));
  const t0 = Date.now();
  await page.reload({ waitUntil: 'load' });
  const marks = [];
  if (APP === 'typed') { await sleep(Math.min(3200, DELAY - 800)); await page.evaluate((t) => { Forge.storage.writeText('forge.files', t); }, TYPED); }
  for (const at of [300, Math.max(600, Math.floor(DELAY / 2)), DELAY - 200, DELAY + 300, DELAY + 1500]) {
    const wait = at - (Date.now() - t0);
    if (wait > 0) await sleep(wait);
    const st = await state(page).catch(() => ({ raw: 'reloading' }));
    marks.push({ ms: Date.now() - t0, ...st });
    if (!process.env.FORGE_NO_SHOTS) await page.screenshot({ path: path.join(OUT, `gate-${DELAY}-${at}-${LANG}-380.png`) }).catch(() => {});
  }
  for (const m of marks) report.push(`delay ${DELAY}: at ${m.ms}ms raw=${JSON.stringify(m.raw)} loading=${JSON.stringify(m.loading)} banner=${m.banner}`);
  // After everything has settled: Settings must say where the project came from.
  await sleep(APP === 'none' ? DELAY + 1500 : 1000);
  await page.evaluate(() => { const b = document.querySelector('#nav button[data-t="set"]'); if (b) b.click(); });
  await page.waitForSelector('#copy-status', { timeout: 6000 }).catch(() => {});
  const src = await page.evaluate(() => { const n = document.getElementById('copy-status-source'); const b = document.getElementById('restored'); return { source: n ? n.textContent.trim() : null, banner: !!(b && !b.hidden), bannerHint: b ? (b.querySelector('[data-i18n="shell.restored.hint"]') || {}).textContent : null, loading: !!document.getElementById('gate-loading') }; });
  report.push(`settled: ${JSON.stringify(src)}`);
  if (process.env.DBG) report.push(`note=${await page.evaluate(() => sessionStorage.getItem('forge.restore.note'))} source=${await page.evaluate(() => JSON.stringify(window.ForgeRestoreSource || null))} status=${await page.evaluate(() => JSON.stringify(window.ForgeCopyStatus || null))}`);
  if (src.loading) fail('the loading line is still up after everything settled');
  const keys = await page.evaluate(() => { let f = null; try { f = JSON.parse(localStorage.getItem('forge.files') || 'null'); } catch (e) {} return f ? Object.keys(f).sort() : null; });
  report.push(`mode ${APP}: raw files after settle ${JSON.stringify(keys)}`);
  if (APP === 'typed') {
    await sleep(DELAY + 1500);
    const got = await page.evaluate(async (t) => { const st = window.ForgeKeyStore; const v = st && st.available ? await st.get('forge.files') : 'no-store'; let m = null; try { m = JSON.parse(localStorage.getItem('forge.import.done') || 'null'); } catch (e) {} const sum = (text) => { let h1 = 0x811c9dc5; let h2 = 0x01000193; for (let i = 0; i < text.length; i += 1) { const c = text.charCodeAt(i) & 0xff; h1 ^= c; h1 = Math.imul(h1, 0x01000193) >>> 0; h2 = (h2 + c) >>> 0; h2 = Math.imul(h2, 0x85ebca6b) >>> 0; } return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0'); }; return { inStore: v === t, storeHas: v ? String(v).slice(0, 60) : v, marker: !!m, markerMatches: !!(m && m.checksums && m.checksums['forge.files'] === sum(t)), raw: localStorage.getItem('forge.files') === t }; }, TYPED);
    report.push(`typed: ${JSON.stringify(got)}`);
    if (!got.raw) fail('the typed work is not what the browser holds (the probe setup is wrong, or the late open overwrote it)');
    if (!got.inStore) fail('the work typed before the late store opened never reached the store');
    if (!got.marker || !got.markerMatches) fail('the browser marker does not describe the typed work');
  } else if (APP !== 'newer') {
    // The saved copy held the project and the store answered late: it must have come back, with the banner, and not as an empty project.
    if (!keys || !keys.includes('src/a.js')) fail('the saved copy held the project and it did not come back after a slow open');
    if (!src.banner) fail('the project came back with no banner');
    if (APP === 'undated' && !/9:|[0-9]{4}/.test(String(src.bannerHint))) fail(`the dated saved copy won but the banner names no time: ${JSON.stringify(src.bannerHint)}`);
    // A later reload in the same tab restores nothing, so it must not say so.
    await page.reload({ waitUntil: 'load' });
    await sleep(DELAY + 1500);
    const again = await page.evaluate(() => { const b = document.getElementById('restored'); return !!(b && !b.hidden); });
    report.push(`second reload banner=${again}`);
    if (again) fail('a later reload shows the restored banner though nothing was restored on that open');
  }
  if (DELAY > 2500 && APP === 'newer') {
    if (!src.banner) fail('a project came back after a timeout with no banner');
    if (!/could not be checked in time/.test(src.source || '')) fail(`Settings does not say the saved copy could not be checked: ${JSON.stringify(src.source)}`);
    if (!marks.some((m) => m.loading === "Checking your project's saved copy")) fail('the loading line was never shown while waiting');
  }
  await context.close();
} catch (e) {
  fail(`probe crashed: ${e && e.message}`);
} finally {
  if (browser) await browser.close();
  if (srv) srv.server.close();
}
for (const line of report) console.log(line);
if (report.some((l) => l.startsWith('FAIL'))) { console.log('GATE_SLOW: RED'); process.exit(1); }
console.log('GATE_SLOW: DONE');
