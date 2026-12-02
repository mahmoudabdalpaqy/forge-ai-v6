#!/usr/bin/env node
// tests/browser/quota-cap-380.playwright.mjs
// The slice-2 close-out gate: a real project at the 24 MiB cap, written THROUGH THE APP, flushed, reloaded, and read back byte for
// byte, with the quota reported from this run rather than from an empty origin.
//
// Why this is a gate and not a footnote: the chunked shape was chosen on a measurement of an empty origin (64 MB single put, 512 MB
// chunked). That says what the browser allows. It does not say what a project at the cap costs, or whether it survives a reload.
// This probe answers both, with numbers, on the origin the user actually gets.
// Exits 2 when no browser is available.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const DIST = path.join(ROOT, 'dist');
const SERVE = fs.existsSync(path.join(DIST, 'index.html')) ? DIST : ROOT;
const WIDTH = 380;
const HEIGHT = 800;
const CAP_MIB = 24;
const ROW_MIB = 1;
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.wasm': 'application/wasm' };

let chromium = null;
let executablePath = null;
try {
  const pw = await import('playwright-core');
  chromium = pw.chromium;
  for (const p of ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']) if (fs.existsSync(p)) { executablePath = p; break; }
} catch { /* no browser library */ }
if (!chromium || !executablePath) {
  console.log('QUOTA_CAP_BROWSER: PENDING (no browser library or no chrome binary in this environment)');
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
  const opened = await page.evaluate(() => ({ error: window.ForgePersistenceError || null, backend: window.ForgePersistence && window.ForgePersistence.backend, storage: window.ForgePersistence && window.ForgePersistence.storage }));
  if (opened.error) fail(`the app could not open: ${opened.error}`);
  report.push(`open: backend ${opened.backend}, storage ${opened.storage}`);

  // The write: 24 rows of 1 MiB of deterministic bytes, through the handle the app itself uses.
  const wrote = await page.evaluate(async ({ cap, rowMiB }) => {
    const db = window.ForgePersistence;
    const bytes = (i, n) => { const b = new Uint8Array(n); for (let k = 0; k < n; k += 1) b[k] = (k * 31 + i * 17) % 251; return b; };
    const checksum = (b) => { let h = 2166136261; for (let k = 0; k < b.length; k += 1) { h ^= b[k]; h = Math.imul(h, 16777619) >>> 0; } return h; };
    const before = await navigator.storage.estimate();
    db.exec('CREATE TABLE IF NOT EXISTS artifact (id INTEGER PRIMARY KEY, bytes BLOB)');
    const t0 = performance.now();
    const expected = [];
    for (let i = 0; i < cap / rowMiB; i += 1) { const b = bytes(i, rowMiB * 1024 * 1024); expected.push(checksum(b)); db.exec('INSERT OR REPLACE INTO artifact (id, bytes) VALUES (?, ?)', [i, b]); }
    const writeMs = performance.now() - t0;
    const t1 = performance.now();
    let flushError = null;
    // Two flushes asked for at once: with one-at-a-time serialization the second joins the first; without it, two writers race
    // over the same chunk files and the loser's chunks vanish while the winner's manifest still names them.
    try { await Promise.all([db.flush(), db.flush()]); } catch (e) { flushError = (e && e.code) || String(e); }
    const flushMs = performance.now() - t1;
    const after = await navigator.storage.estimate();
    return { writeMs: Math.round(writeMs), flushMs: Math.round(flushMs), expected, flushError, before, after };
  }, { cap: CAP_MIB, rowMiB: ROW_MIB });

  if (wrote.flushError) fail(`the flush failed at the cap with ${wrote.flushError}`);
  const usedDelta = (wrote.after.usage || 0) - (wrote.before.usage || 0);
  report.push(`write: ${CAP_MIB} MiB in ${wrote.writeMs} ms, flush ${wrote.flushMs} ms`);
  report.push(`quota: advertised ${(wrote.after.quota / (1024 * 1024)).toFixed(0)} MiB, usage grew ${(usedDelta / (1024 * 1024)).toFixed(1)} MiB for a ${CAP_MIB} MiB project`);

  // What the chunked write actually put on the device, and whether it deduped: 24 MiB of distinct bytes should be ~24 chunks.
  const disk = await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle('forge-p8', { create: true });
    const names = [];
    for await (const [n] of dir.entries()) names.push(n);
    let chunkBytes = 0;
    for (const n of names.filter((x) => x.startsWith('chunk-'))) {
      const fh = await dir.getFileHandle(n);
      chunkBytes += (await fh.getFile()).size;
    }
    return { chunks: names.filter((n) => n.startsWith('chunk-')).length, manifests: names.filter((n) => n.endsWith('.manifest')).length, chunkBytes };
  }).catch(() => null);
  if (!disk) fail('the origin private directory could not be listed');
  else {
    report.push(`on disk: ${disk.chunks} chunk files, ${(disk.chunkBytes / (1024 * 1024)).toFixed(1)} MiB of chunks, ${disk.manifests} manifest(s)`);
    if (disk.chunkBytes < CAP_MIB * 1024 * 1024) fail(`the chunks hold ${disk.chunkBytes} bytes, less than the ${CAP_MIB} MiB project: something was not written`);
  }

  // The read back: after a reload, every row must match its checksum byte for byte.
  await page.reload({ waitUntil: 'load' });
  await page.waitForFunction(() => !!window.ForgePersistence || !!window.ForgePersistenceError, null, { timeout: 30000 });
  await page.waitForTimeout(1000);
  const read = await page.evaluate(async ({ cap, rowMiB }) => {
    const db = window.ForgePersistence;
    if (!db) return { error: window.ForgePersistenceError || 'no handle' };
    const bytes = (i, n) => { const b = new Uint8Array(n); for (let k = 0; k < n; k += 1) b[k] = (k * 31 + i * 17) % 251; return b; };
    const checksum = (b) => { let h = 2166136261; for (let k = 0; k < b.length; k += 1) { h ^= b[k]; h = Math.imul(h, 16777619) >>> 0; } return h; };
    const out = db.exec('SELECT id, bytes FROM artifact ORDER BY id');
    const rows = out && out[0] ? out[0].values : [];
    let mismatched = 0;
    let total = 0;
    for (const [id, value] of rows) {
      const b = value instanceof Uint8Array ? value : new Uint8Array(value);
      total += b.length;
      if (b.length !== rowMiB * 1024 * 1024 || checksum(b) !== checksum(bytes(Number(id), rowMiB * 1024 * 1024))) mismatched += 1;
    }
    return { rows: rows.length, total, mismatched, expectedRows: cap / rowMiB };
  }, { cap: CAP_MIB, rowMiB: ROW_MIB });

  if (read.error) fail(`the reload could not read the project: ${read.error}`);
  else {
    report.push(`after reload: ${read.rows}/${read.expectedRows} rows, ${(read.total / (1024 * 1024)).toFixed(1)} MiB read back`);
    if (read.rows !== read.expectedRows) fail(`${read.rows} rows came back, expected ${read.expectedRows}`);
    if (read.total !== CAP_MIB * 1024 * 1024) fail(`${read.total} bytes came back, expected ${CAP_MIB * 1024 * 1024}`);
    if (read.mismatched) fail(`${read.mismatched} row(s) did not match their checksum`);
    else if (read.rows === read.expectedRows) report.push('every row matches byte for byte after the reload');
  }
  if (errors.length) fail(`page errors: ${errors.join(' | ')}`);
} finally {
  if (browser) await browser.close();
  if (srv) srv.server.close();
}

for (const line of report) console.log(line);
if (report.some((l) => l.startsWith('FAIL'))) { console.log('QUOTA_CAP: RED'); process.exit(1); }
console.log('QUOTA_CAP: PASS');
