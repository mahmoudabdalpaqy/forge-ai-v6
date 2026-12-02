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
  console.log('REPAIR_BROWSER: PENDING (no browser library or no chrome binary in this environment)');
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
    localStorage.setItem('forge.hist', JSON.stringify([{ t: 1, what: 'only the store will hold this' }]));
  } catch (e) {}
})();`;

const DELAY = 6000;
const SLOW = `(() => { const open = IDBFactory.prototype.open; IDBFactory.prototype.open = function (name, v) { const req = open.call(this, name, v); if (name !== 'forge.kv' || !sessionStorage.getItem('probe.slow')) return req; const fake = { onsuccess: null, onerror: null, onupgradeneeded: null, get result() { return req.result; }, get error() { return req.error; } };
  req.onupgradeneeded = (e) => { if (fake.onupgradeneeded) fake.onupgradeneeded(e); };
  req.onsuccess = (e) => { setTimeout(() => { if (fake.onsuccess) fake.onsuccess(e); }, ${DELAY}); };
  req.onerror = (e) => { if (fake.onerror) fake.onerror(e); };
  return fake; }; })();
  window.__t0 = performance.now();
  const iv = setInterval(() => { if (window.ForgeRestoreGate) { clearInterval(iv); window.ForgeRestoreGate.then(() => { window.__gateAt = Math.round(performance.now() - window.__t0); }); } }, 2);`;

const HIST = JSON.stringify([{ t: 1, what: 'only the store will hold this' }]);
const TYPED = JSON.stringify({ 'typed.js': 'typed while the store was away' });
const NEWFILES = JSON.stringify({ 'new.js': 'saved after the history went' });
const fails = [];
const fail = (m) => fails.push(`FAIL: ${m}`);
const LANG = process.env.LANG_ONLY || 'en';
const WANT = { en: { title: /came back/, what: /history/ }, ar: { title: /عاد جزء/, what: /السجل/ } }[LANG];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
if (process.env.DBG) { /* console passthrough below */ }
const state = (page) => page.evaluate(async () => {
  const st = window.ForgeKeyStore; const P = window.ForgeV6Persistence;
  const bm = localStorage.getItem('forge.import.done'); const sm = st ? await st.get('forge.import.done') : null;
  const parsed = P && bm ? P.parseMarker(bm) : null;
  const v = parsed ? await P.verifyStore({ storage: localStorage, store: st, marker: parsed }) : null;
  const b = document.getElementById('restored');
  const missing = bm ? JSON.parse(bm).keys.filter((k) => localStorage.getItem(k) === null) : null;
  return { missing, rawHist: localStorage.getItem('forge.hist'), storeHist: st ? await st.get('forge.hist') : 'nostore', files: localStorage.getItem('forge.files'), bKeys: bm ? JSON.parse(bm).keys : null, sKeys: sm ? JSON.parse(sm).keys : null, v: v && v.reason, shown: !!(b && !b.hidden), title: b ? (b.querySelector('span') || {}).textContent : null, hint: b ? (b.querySelector('span.hint') || {}).textContent : null };
});
async function fresh(browser, srv, slow) {
  const context = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 2 });
  const page = await context.newPage();
  if (process.env.DBG) page.on('console', (m) => console.log('console:', m.text().slice(0, 200)));
  await page.addInitScript(`window.__probeLang = ${JSON.stringify(LANG)};`);
  await page.addInitScript(SEED);
  await page.goto(srv.origin + '/index.html', { waitUntil: 'load' });
  await page.waitForFunction(() => window.ForgeKeyStore && window.ForgeKeyStore.available === true && window.ForgeV6Persistence && window.ForgeV6Persistence.runImport, null, { timeout: 15000 });
  const run = await page.evaluate(async () => { const P = window.ForgeV6Persistence; const r = await P.runImport({ storage: localStorage, store: window.ForgeKeyStore, plan: P.planImport({ storage: localStorage }) }); return r.ok; });
  if (!run) fail('setup: the import did not run');
  await sleep(700);
  return page;
}

let browser; let srv;
try {
  srv = await serve(SERVE);
  browser = await chromium.launch({ headless: true, executablePath, args: ['--no-sandbox', '--disable-dev-shm-usage'] });

  // s9: the marker is lost, the history is gone from raw, then the person SAVES files (a save, not a boot).
  {
    const page = await fresh(browser, srv);
    await page.evaluate(() => { localStorage.removeItem('forge.import.done'); localStorage.removeItem('forge.hist'); });
    await page.evaluate((f) => { Forge.storage.writeText('forge.files', f); }, NEWFILES);
    await sleep(2000);
    const s = await state(page);
    if (s.rawHist !== HIST) fail(`s9: the history was not put back into raw: ${JSON.stringify(s.rawHist)}`);
    if (s.storeHist !== HIST) fail(`s9: the store no longer holds the history: ${JSON.stringify(s.storeHist)}`);
    if (!s.bKeys || (s.bKeys.includes('forge.hist') && s.rawHist === null)) fail(`s9: the marker names a key raw does not hold: ${JSON.stringify(s.bKeys)}`);
    if (s.v !== 'verified') fail(`s9: the pair does not verify: ${s.v}`);
    if (s.files !== NEWFILES) fail('s9: the saved files were overwritten');
    if (!s.shown || !WANT.title.test(s.title || '') || !WANT.what.test(s.hint || '') || /restored|استُعيد/i.test(s.title || '')) fail(`s9: the one line is wrong: ${JSON.stringify([s.title, s.hint])}`);
    if (!process.env.FORGE_NO_SHOTS) await page.screenshot({ path: `/downloads/repair-notice-${LANG}-380.png`, clip: { x: 0, y: 180, width: WIDTH, height: 160 } });
    await page.context().close();
  }

  // s10: a wiped browser copy, a store that opens six seconds late, new files typed at 3.5 s, then the late open lands.
  {
    const page = await fresh(browser, srv);
    await page.evaluate((l) => { localStorage.clear(); localStorage.setItem('forge.ui.lang', l); localStorage.setItem('forge.seen', '1'); sessionStorage.setItem('probe.slow', '1'); }, LANG);
    await page.addInitScript(SLOW);
    await page.reload({ waitUntil: 'load' });
    await sleep(3500);
    await page.evaluate((t) => { Forge.storage.writeText('forge.files', t); }, TYPED);
    await sleep(DELAY - 3500 + 3000);
    await page.waitForFunction(() => window.ForgeKeyStore && window.ForgeKeyStore.available === true, null, { timeout: 15000 }).catch(() => {});
    const s = await state(page);
    if (s.files !== TYPED) fail(`s10: the typed files are not the project: ${JSON.stringify(s.files)}`);
    if (s.rawHist !== HIST) fail(`s10: the history that only the store held did not come back into raw: ${JSON.stringify(s.rawHist)}`);
    if (s.storeHist !== HIST) fail(`s10: the store lost the history: ${JSON.stringify(s.storeHist)}`);
    // Nothing the marker names is missing from raw, so the copy is never called incomplete. It may read 'marker-stale' (the typed files and the
    // app's own defaults written at boot are newer than the copy, which Settings words as 'older'); raw-partial would be the defect.
    if (!s.missing || s.missing.length) fail(`s10: the marker names keys raw does not hold: ${JSON.stringify(s.missing)}`);
    if (s.v === 'raw-partial') fail('s10: the copy reads as missing part of the project after the repair');
    if (!s.shown || !WANT.title.test(s.title || '')) fail(`s10: nothing said the history came back: ${JSON.stringify([s.shown, s.title])}`);
    await page.context().close();
  }

  // The store does not verify: the copy of the history was changed behind the marker's back. Nothing is repaired and nothing is removed.
  {
    const page = await fresh(browser, srv);
    await page.evaluate(async () => { await window.ForgeKeyStore.set('forge.hist', 'changed behind the marker'); localStorage.removeItem('forge.import.done'); localStorage.removeItem('forge.hist'); });
    await page.reload({ waitUntil: 'load' });
    await sleep(3000);
    await page.evaluate((f) => { Forge.storage.writeText('forge.files', f); }, NEWFILES);
    await sleep(1500);
    const s = await state(page);
    if (s.rawHist !== null) fail(`noverify: raw gained a history from a copy that did not verify: ${JSON.stringify(s.rawHist)}`);
    if (s.storeHist !== 'changed behind the marker') fail(`noverify: the store's copy was removed or changed: ${JSON.stringify(s.storeHist)}`);
    if (s.shown && WANT.title.test(s.title || '')) fail('noverify: a line said something came back');
    await page.context().close();
  }
} catch (e) {
  fail(`probe threw: ${e && e.message}`);
} finally {
  if (browser) await browser.close();
  if (srv) srv.server.close();
}
for (const f of fails) console.log(f);
console.log(`REPAIR: ${fails.length ? 'RED' : 'PASS'}`);
