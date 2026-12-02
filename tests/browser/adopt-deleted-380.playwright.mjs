#!/usr/bin/env node
// tests/browser/adopt-deleted-380.playwright.mjs
// A work key the browser lacks and the verified copy holds is repaired into the browser at boot (a loss, not a deletion). Nothing is
// removed from the copy or the marker.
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
  console.log('ADOPT_DELETED: PENDING (no browser library or no chrome binary in this environment)');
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
    localStorage.setItem('forge.hist', JSON.stringify([{ t: 1, what: 'old' }]));
  } catch (e) {}
})();`;


const fails = [];
const fail = (m) => fails.push(`FAIL: ${m}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const state = (page) => page.evaluate(async () => {
  const st = window.ForgeKeyStore;
  const P = window.ForgeV6Persistence;
  const bm = localStorage.getItem('forge.import.done');
  const sm = await st.get('forge.import.done');
  const parsed = P.parseMarker(bm);
  const v = parsed ? await P.verifyStore({ storage: localStorage, store: st, marker: parsed }) : null;
  return { rawHist: localStorage.getItem('forge.hist'), storeHist: await st.get('forge.hist'), bKeys: bm ? JSON.parse(bm).keys : null, sKeys: sm ? JSON.parse(sm).keys : null, v: v && v.reason, files: localStorage.getItem('forge.files') };
});

let browser; let srv;
try {
  srv = await serve(SERVE);
  browser = await chromium.launch({ headless: true, executablePath, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const context = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT } });
  const page = await context.newPage(); if (process.env.DBG) page.on('console', (m) => console.log('console:', m.text().slice(0, 200)));
  await page.addInitScript('window.__probeLang = "en";');
  await page.addInitScript(SEED);
  await page.goto(srv.origin + '/', { waitUntil: 'load' });
  await page.waitForFunction(() => window.ForgeKeyStore && window.ForgeKeyStore.available === true && window.ForgeV6Persistence && window.ForgeV6Persistence.runImport, null, { timeout: 15000 });
  const run = await page.evaluate(async () => { const P = window.ForgeV6Persistence; const plan = P.planImport({ storage: localStorage }); const r = await P.runImport({ storage: localStorage, store: window.ForgeKeyStore, plan }); return { ok: r.ok, reason: r.reason }; });
  if (!run.ok) fail(`the import did not run: ${JSON.stringify(run)}`);
  const s0 = await state(page);
  if (!s0.sKeys || !s0.sKeys.includes('forge.hist') || s0.storeHist === null) fail(`setup: the copy does not hold forge.hist (${JSON.stringify(s0)})`);
  // Work saved while the store was away: the browser marker is gone, the person deleted their history, and the project is still there.
  await page.evaluate(() => { localStorage.removeItem('forge.import.done'); localStorage.removeItem('forge.hist'); });
  await page.reload({ waitUntil: 'load' });
  await page.waitForFunction(() => window.ForgeKeyStore && window.ForgeKeyStore.available === true, null, { timeout: 15000 });
  await sleep(2500);
  const s1 = await state(page);
  const HIST = JSON.stringify([{ t: 1, what: 'old' }]);
  // A work key the browser lacks and the verified copy holds is a loss, not a deletion: it comes back into raw and the copy keeps it.
  if (s1.rawHist !== HIST) fail(`the history was not put back into raw at boot: ${JSON.stringify(s1.rawHist)}`);
  if (s1.storeHist !== HIST) fail(`the copy lost the history: ${JSON.stringify(s1.storeHist)}`);
  if (!s1.bKeys || !s1.bKeys.includes('forge.hist')) fail(`the browser marker lost the key: ${JSON.stringify(s1.bKeys)}`);
  if (!s1.sKeys || !s1.sKeys.includes('forge.hist')) fail(`the store marker lost the key: ${JSON.stringify(s1.sKeys)}`);
  if (s1.v !== 'verified') fail(`the copy does not verify: ${s1.v}`);
  // The project is wiped and restored: the history is there, because it was never removed.
  await page.evaluate(() => { for (const k of Object.keys(localStorage)) if (k !== 'forge.import.done' && k !== 'forge.ui.lang' && k !== 'forge.seen') localStorage.removeItem(k); });
  await page.reload({ waitUntil: 'load' });
  await sleep(3000);
  const s2 = await state(page);
  if (s2.files === null) fail('the project did not come back after the wipe');
  if (s2.rawHist !== HIST) fail(`the history did not come back with the restore: ${JSON.stringify(s2.rawHist)}`);
} catch (e) {
  fail(`probe threw: ${e && e.message}`);
} finally {
  if (browser) await browser.close();
  if (srv) srv.server.close();
}
for (const f of fails) console.log(f);
console.log(`ADOPT_DELETED: ${fails.length ? 'RED' : 'PASS'}`);
