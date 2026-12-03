#!/usr/bin/env node
// tests/browser/db-close.playwright.mjs
// A write made and then close() with no flush call and no timer fired: is the row there after a reload? (close() must flush.)
// Slice 2's first durability probe: a row written through the real handle is still there after an immediate reload.
//
// What makes it worth running in a browser rather than as a unit test: the row only survives if the flush exported the committed
// image AND wrote it to the device before the reload. A unit test with a fake storage proves the export, not the survival.
//
// It asserts three things, in this order:
//   1. the first load opens read-write and the table exists after the write;
//   2. after an immediate reload the row is still readable, with the value it was written with;
//   3. the flush is what did it: `scripts/mutations/p8-flush.mjs` mutates the flush out and this probe must fail.
// Exits 2 when no browser is available.

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const HARNESS = '/tests/browser/harness/db-reload.html';
const WIDTH = 380;
const HEIGHT = 800;
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.wasm': 'application/wasm' };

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
  console.log('DB_CLOSE_BROWSER: PENDING (no browser library or no chrome binary in this environment)');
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

const report = [];
const fail = (m) => report.push(`FAIL: ${m}`);
const VALUE = 'written-before-reload';

let browser;
let srv;
try {
  srv = await serve(ROOT);
  browser = await chromium.launch(FORGE_CHANNEL ? { channel: FORGE_CHANNEL, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] } : { executablePath, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const context = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e && e.message)));

  await page.goto(srv.origin + HARNESS, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__ready || window.__error, null, { timeout: 20000 });
  const first = await page.evaluate(() => ({ ready: window.__ready, error: window.__error }));
  if (first.error) fail(`the first load could not open the database: ${first.error}`);
  else {
    if (first.ready.mode !== 'read-write') fail(`the first load opened ${first.ready.mode}, not read-write`);
    const wrote = await page.evaluate((v) => {
      try {
        window.__db.exec('CREATE TABLE IF NOT EXISTS probe (id TEXT PRIMARY KEY, v TEXT NOT NULL)');
        window.__db.exec(`INSERT INTO probe (id, v) VALUES ('row-1', '${v}')`);
        return null;
      } catch (e) { return String(e && e.message); }
    }, VALUE);
    if (wrote) fail(`the write failed: ${wrote}`);
    // The handle's own flush, awaited: the probe is about the flush landing, not about a timer firing.
    const flushed = await page.evaluate(async () => { try { await window.__db.close(); return null; } catch (e) { return String(e && e.message); } });
    if (flushed) fail(`close failed: ${flushed}`);
    else report.push('wrote row-1 and closed the handle without calling flush');

    // Immediate reload: no waiting, no close handler, nothing that could stand in for the flush.
    await page.reload({ waitUntil: 'load' });
    await page.waitForFunction(() => window.__ready || window.__error, null, { timeout: 20000 });
    const after = await page.evaluate(() => {
      try {
        const r = window.__db.exec("SELECT v FROM probe WHERE id = 'row-1'");
        return { error: null, rows: r[0] ? r[0].values : [] };
      } catch (e) { return { error: String(e && e.message), rows: [] }; }
    });
    if (after.error) fail(`after the reload the read failed: ${after.error}`);
    else if (!after.rows.length) fail('after the reload row-1 is gone: the write was in memory and close() did not flush');
    else if (after.rows[0][0] !== VALUE) fail(`after the reload row-1 reads ${JSON.stringify(after.rows[0][0])}, not ${JSON.stringify(VALUE)}`);
    else report.push(`after the reload row-1 reads ${JSON.stringify(after.rows[0][0])}`);
  }
  if (errors.length) fail(`page errors: ${errors.join(' | ')}`);
} finally {
  if (browser) await browser.close();
  if (srv) srv.server.close();
}

for (const line of report) console.log(line);
if (report.some((l) => l.startsWith('FAIL'))) { console.log('DB_CLOSE: RED'); process.exit(1); }
console.log('DB_CLOSE: PASS');
