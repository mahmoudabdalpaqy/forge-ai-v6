#!/usr/bin/env node
// tests/browser/flush-chain-380.playwright.mjs
// A flush requested WHILE another is in flight must capture the writes made during it. This is the reviewer's probe, formalised:
// a 16 MiB row, flush(), a write 30 ms later while the first flush is still writing, flush() again, then a reload - and row 2 has
// to be there.
//
// Why it matters: the layer serialises flushes by CHAINING, so the second request runs after the first rather than joining it.
// The rejected alternative, `if (flushing) return flushing`, returns the first flush's promise to the second caller, which settles
// happily while row 2 was never written - silent loss with two fulfilled promises. The mutation table runs this probe against that
// exact line.
// Exits 2 when no browser is available.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const DIST = path.join(ROOT, 'dist');
const SERVE = fs.existsSync(path.join(DIST, 'index.html')) ? DIST : ROOT;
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
  console.log('FLUSH_CHAIN_BROWSER: PENDING (no browser library or no chrome binary in this environment)');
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

let browser;
let srv;
try {
  srv = await serve(SERVE);
  browser = await chromium.launch({ headless: true, executablePath, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const context = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e && e.message)));
  await page.goto(srv.origin + '/index.html', { waitUntil: 'load' });
  await page.waitForFunction(() => !!window.ForgePersistence || !!window.ForgePersistenceError, null, { timeout: 30000 });

  const pair = await page.evaluate(async () => {
    const db = window.ForgePersistence;
    if (!db) return { error: window.ForgePersistenceError };
    db.exec('CREATE TABLE IF NOT EXISTS t (id INTEGER PRIMARY KEY, v BLOB)');
    const big = new Uint8Array(16 * 1024 * 1024);
    for (let i = 0; i < big.length; i += 1) big[i] = i % 251;
    db.exec('INSERT OR REPLACE INTO t (id, v) VALUES (1, ?)', [big]);
    const t0 = performance.now();
    const p1 = db.flush();
    await new Promise((r) => setTimeout(r, 30));      // the first flush has exported and is writing
    db.exec('INSERT OR REPLACE INTO t (id, v) VALUES (2, ?)', [new Uint8Array([9, 9, 9])]);
    const p2 = db.flush();
    const settled = await Promise.allSettled([p1, p2]);
    return { backend: db.backend, ms: Math.round(performance.now() - t0), settled: settled.map((s) => s.status) };
  });
  if (pair.error) fail(`the app could not open: ${pair.error}`);
  else {
    if (pair.settled.some((s) => s !== 'fulfilled')) fail(`a flush did not settle: ${JSON.stringify(pair.settled)}`);
    report.push(`two flushes ${pair.ms} ms apart settled ${pair.settled.join(' / ')} on ${pair.backend}`);
  }

  await page.reload({ waitUntil: 'load' });
  await page.waitForFunction(() => !!window.ForgePersistence || !!window.ForgePersistenceError, null, { timeout: 30000 });
  const after = await page.evaluate(() => {
    const db = window.ForgePersistence;
    if (!db) return { error: window.ForgePersistenceError || 'no handle' };
    const out = db.exec('SELECT id FROM t ORDER BY id');
    return { ids: out && out[0] ? out[0].values.map((r) => r[0]) : [] };
  });
  if (after.error) fail(`the reload could not read: ${after.error}`);
  else if (!after.ids.includes(2)) fail(`row 2 is not there after the reload (rows: ${JSON.stringify(after.ids)}): a flush requested during another returned without capturing the write`);
  else report.push(`row 2 survived the reload (rows: ${JSON.stringify(after.ids)})`);
  if (errors.length) fail(`page errors: ${errors.join(' | ')}`);
} finally {
  if (browser) await browser.close();
  if (srv) srv.server.close();
}

for (const line of report) console.log(line);
if (report.some((l) => l.startsWith('FAIL'))) { console.log('FLUSH_CHAIN: RED'); process.exit(1); }
console.log('FLUSH_CHAIN: PASS');
