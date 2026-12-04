#!/usr/bin/env node
// tests/browser/quota-cap-380.playwright.mjs
// The slice-2 close-out gate: a real project at the 24 MiB cap, written THROUGH THE APP, flushed, reloaded, and read back byte for
// byte, with the quota reported from this run rather than from an empty origin.
//
// Why this is a gate and not a footnote: the chunked shape was chosen on a measurement of an empty origin (64 MB single put, 512 MB
// chunked). That says what the browser allows. It does not say what a project at the cap costs, or whether it survives a reload.
// This probe answers both, with numbers, on the origin the user actually gets.
// Exits 2 when no browser is available.
import { pathToFileURL } from 'node:url';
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
if (chromium && !executablePath) { try { executablePath = chromium.executablePath(); } catch { /* none */ } }
const FORGE_CHANNEL = process.env.FORGE_BROWSER_CHANNEL || null;
if (!chromium || (!executablePath && !FORGE_CHANNEL)) {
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


// Two origins, two named rows. This is the correction the reviewer forced: serving dist over http://127.0.0.1 gives the page an
// Origin Private File System, while file:// does not, so the app chooses a different backend and the numbers differ. An earlier
// version of this probe served over http and reported the result as a file:// measurement; that claim is retracted.
const report = [];
const fail = (m) => report.push(`FAIL: ${m}`);

const WRITE = async ({ cap, rowMiB }) => {
  const db = window.ForgePersistence;
  const bytes = (i, n) => { const b = new Uint8Array(n); for (let k = 0; k < n; k += 1) b[k] = (k * 31 + i * 17) % 251; return b; };
  const checksum = (b) => { let h = 2166136261; for (let k = 0; k < b.length; k += 1) { h ^= b[k]; h = Math.imul(h, 16777619) >>> 0; } return h; };
  const before = await navigator.storage.estimate();
  db.exec('CREATE TABLE IF NOT EXISTS artifact (id INTEGER PRIMARY KEY, bytes BLOB)');
  const t0 = performance.now();
  for (let i = 0; i < cap / rowMiB; i += 1) { const b = bytes(i, rowMiB * 1024 * 1024); db.exec('INSERT OR REPLACE INTO artifact (id, bytes) VALUES (?, ?)', [i, b]); }
  const writeMs = performance.now() - t0;
  const t1 = performance.now();
  let flushError = null;
  try { await Promise.all([db.flush(), db.flush()]); } catch (e) { flushError = (e && e.code) || String(e); }
  const flushMs = performance.now() - t1;
  const after = await navigator.storage.estimate();
  return { backend: db.backend, writeMs: Math.round(writeMs), flushMs: Math.round(flushMs), flushError, before, after };
};

const READ = async ({ cap, rowMiB }) => {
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
  return { backend: db.backend, rows: rows.length, total, mismatched, expectedRows: cap / rowMiB };
};

const DISK = async () => {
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
};

async function runOrigin(context, url, label) {
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e && e.message)));
  try {
    await page.goto(url, { waitUntil: 'load' });
    await page.waitForFunction(() => !!window.ForgePersistence || !!window.ForgePersistenceError, null, { timeout: 30000 });
    const opened = await page.evaluate(() => ({ error: window.ForgePersistenceError || null, backend: window.ForgePersistence && window.ForgePersistence.backend, storage: window.ForgePersistence && window.ForgePersistence.storage }));
    if (opened.error) { fail(`${label}: the app could not open: ${opened.error}`); return; }
    report.push(`${label}: backend ${opened.backend}, storage ${opened.storage}`);
    if (label === 'file://' && opened.backend !== 'idb') fail(`file://: the backend is ${opened.backend}; this probe expects the IndexedDB path there`);
    if (label === 'http' && opened.backend !== 'opfs') fail(`http: the backend is ${opened.backend}; this probe expects OPFS there`);

    const wrote = await page.evaluate(WRITE, { cap: CAP_MIB, rowMiB: ROW_MIB });
    if (wrote.flushError) fail(`${label}: the flush failed at the cap with ${wrote.flushError}`);
    const usedDelta = (wrote.after.usage || 0) - (wrote.before.usage || 0);
    report.push(`${label}: ${CAP_MIB} MiB written in ${wrote.writeMs} ms, flush ${wrote.flushMs} ms`);
    report.push(`${label}: quota advertised ${(wrote.after.quota / (1024 * 1024)).toFixed(0)} MiB, estimate grew ${(usedDelta / (1024 * 1024)).toFixed(1)} MiB${wrote.backend === 'idb' ? ' (the estimate is not usable for IndexedDB - it does not track the image)' : ''}`);

    if (wrote.backend === 'opfs') {
      const disk = await page.evaluate(DISK).catch(() => null);
      if (!disk) fail(`${label}: the origin private directory could not be listed`);
      else {
        report.push(`${label}: on disk ${disk.chunks} chunk files, ${(disk.chunkBytes / (1024 * 1024)).toFixed(1)} MiB of chunks, ${disk.manifests} manifest(s)`);
        if (disk.chunkBytes < CAP_MIB * 1024 * 1024) fail(`${label}: the chunks hold ${disk.chunkBytes} bytes, less than the ${CAP_MIB} MiB project`);
      }
    }

    await page.reload({ waitUntil: 'load' });
    await page.waitForFunction(() => !!window.ForgePersistence || !!window.ForgePersistenceError, null, { timeout: 30000 });
    await page.waitForTimeout(1000);
    const read = await page.evaluate(READ, { cap: CAP_MIB, rowMiB: ROW_MIB });
    if (read.error) { fail(`${label}: the reload could not read the project: ${read.error}`); return; }
    report.push(`${label}: after reload ${read.rows}/${read.expectedRows} rows, ${(read.total / (1024 * 1024)).toFixed(1)} MiB read back`);
    if (read.rows !== read.expectedRows) fail(`${label}: ${read.rows} rows came back, expected ${read.expectedRows}`);
    if (read.total !== CAP_MIB * 1024 * 1024) fail(`${label}: ${read.total} bytes came back, expected ${CAP_MIB * 1024 * 1024}`);
    if (read.mismatched) fail(`${label}: ${read.mismatched} row(s) did not match their checksum`);
    else if (read.rows === read.expectedRows) report.push(`${label}: every row matches byte for byte after the reload`);
    if (errors.length) fail(`${label}: page errors: ${errors.join(' | ')}`);
  } finally {
    await page.close();
  }
}

let browser;
let srv;
try {
  srv = await serve(SERVE);
  browser = await chromium.launch(FORGE_CHANNEL ? { channel: FORGE_CHANNEL, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] } : { headless: true, executablePath, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const context = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT } });
  await runOrigin(context, srv.origin + '/index.html', 'http');
  // The origin a user gets when they open the file from disk. Same code, different backend, and the numbers are its own.
  await runOrigin(context, pathToFileURL(path.join(SERVE, 'index.html')).href, 'file://');
} finally {
  if (browser) await browser.close();
  if (srv) srv.server.close();
}

for (const line of report) console.log(line);
if (report.some((l) => l.startsWith('FAIL'))) { console.log('QUOTA_CAP: RED'); process.exit(1); }
console.log('QUOTA_CAP: PASS');
