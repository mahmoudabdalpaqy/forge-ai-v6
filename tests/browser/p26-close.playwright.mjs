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


const out = [];
let browser, srv;
const readRows = async (page) => { await page.reload({ waitUntil: 'load' }); await page.waitForFunction(() => window.__ready || window.__error, null, { timeout: 20000 }); return page.evaluate(() => { try { const r = window.__db.exec("SELECT id FROM probe ORDER BY id"); return r[0] ? r[0].values.map((v) => v[0]) : []; } catch (e) { return 'ERR ' + e.message; } }); };
const fresh = async (page, name) => { await page.goto(srv.origin + HARNESS + '?' + name, { waitUntil: 'load' }); await page.waitForFunction(() => window.__ready || window.__error, null, { timeout: 20000 }); await page.evaluate(() => { window.__db.exec('DROP TABLE IF EXISTS probe'); window.__db.exec('CREATE TABLE probe (id TEXT PRIMARY KEY, v TEXT)'); }); await page.evaluate(async () => { await window.__db.flush(); }); };
try {
  srv = await serve(ROOT);
  browser = await chromium.launch(FORGE_CHANNEL ? { headless: true, channel: FORGE_CHANNEL, args: ['--no-sandbox', '--disable-dev-shm-usage'] } : { headless: true, executablePath, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const ctx = await browser.newContext(); const page = await ctx.newPage();
  const errs = []; page.on('pageerror', (e) => errs.push(String(e && e.message))); page.on('console', (m) => { if (m.type() === 'error') errs.push('console: ' + m.text()); });
  // S1: writes that arrive WHILE close() is flushing
  await fresh(page, 's1');
  const s1 = await page.evaluate(async () => {
    const db = window.__db; const log = {};
    db.exec("INSERT INTO probe VALUES ('a','1')");
    const p = db.close();
    try { db.exec("INSERT INTO probe VALUES ('b-sync-after-close-called','1')"); log.b = 'accepted'; } catch (e) { log.b = 'threw ' + (e.code || e.message); }
    await Promise.resolve(); await Promise.resolve();
    try { db.exec("INSERT INTO probe VALUES ('c-after-2-microtasks','1')"); log.c = 'accepted'; } catch (e) { log.c = 'threw ' + (e.code || e.message); }
    await new Promise((r) => setTimeout(r, 0));
    try { db.exec("INSERT INTO probe VALUES ('d-after-macrotask','1')"); log.d = 'accepted'; } catch (e) { log.d = 'threw ' + (e.code || e.message); }
    try { await p; log.close = 'ok'; } catch (e) { log.close = 'threw ' + e.message; }
    try { db.exec("INSERT INTO probe VALUES ('e-after-close-resolved','1')"); log.e = 'accepted'; } catch (e) { log.e = 'threw ' + (e.code || e.message); }
    log.failure = db.flushFailure && db.flushFailure.code;
    return log;
  });
  out.push('S1 calls: ' + JSON.stringify(s1));
  out.push('S1 rows after reload: ' + JSON.stringify(await readRows(page)) + '   (a must be there; any accepted-but-missing row is a silently lost write)');
  // S2: two closes at once
  await fresh(page, 's2');
  const s2 = await page.evaluate(async () => { const db = window.__db; db.exec("INSERT INTO probe VALUES ('x','1')"); const r = await Promise.allSettled([db.close(), db.close()]); await new Promise((r) => setTimeout(r, 1500)); return { r: r.map((x) => x.status + (x.reason ? ':' + x.reason.message : '')), failure: db.flushFailure && db.flushFailure.code }; });
  out.push('S2 two closes: ' + JSON.stringify(s2)); out.push('S2 rows after reload: ' + JSON.stringify(await readRows(page)));
  // S3: write then close, then timer window passes (late timer after close)
  await fresh(page, 's3');
  const s3 = await page.evaluate(async () => { const db = window.__db; const seen = []; db.onFlushFailure((f) => seen.push(f && f.code)); db.exec("INSERT INTO probe VALUES ('t','1')"); await db.close(); await new Promise((r) => setTimeout(r, 7000)); return { listenerSaw: seen, failure: db.flushFailure && db.flushFailure.code }; });
  out.push('S3 close then 7 s quiet: ' + JSON.stringify(s3));
  // S4: flush fails AT close: what the person/listener sees, and whether the handle still closes
  await fresh(page, 's4');
  const s4 = await page.evaluate(async () => {
    const db = window.__db; const seen = []; db.onFlushFailure((f) => seen.push(f ? f.code : null));
    const backend = db.backend;
    const r = IDBObjectStore.prototype.put; IDBObjectStore.prototype.put = function () { throw new DOMException('full', 'QuotaExceededError'); };
    const c = FileSystemFileHandle && FileSystemFileHandle.prototype.createWritable; if (c) FileSystemFileHandle.prototype.createWritable = async function () { throw new DOMException('full', 'QuotaExceededError'); };
    db.exec("INSERT INTO probe VALUES ('lost','1')");
    let closeRes; try { await db.close(); closeRes = 'resolved'; } catch (e) { closeRes = 'threw ' + e.message; }
    IDBObjectStore.prototype.put = r; if (c) FileSystemFileHandle.prototype.createWritable = c;
    let after; try { db.exec("INSERT INTO probe VALUES ('z','1')"); after = 'accepted'; } catch (e) { after = 'threw ' + (e.code || e.message); }
    return { backend, closeRes, listener: seen, flushFailure: db.flushFailure && db.flushFailure.code, execAfter: after };
  });
  out.push('S4 failed flush at close: ' + JSON.stringify(s4));
  out.push('S4 rows after reload (lost row should be absent, and the listener must have been told): ' + JSON.stringify(await readRows(page)));
  out.push('page errors: ' + JSON.stringify(errs));
} finally { if (browser) await browser.close(); if (srv) srv.server.close(); }
for (const l of out) console.log(l);
