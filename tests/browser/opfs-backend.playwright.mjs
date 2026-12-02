#!/usr/bin/env node
// tests/browser/opfs-backend.playwright.mjs
// OPFS beside IndexedDB: the app writes its database image to the Origin Private File System when the browser has one, keeps the
// IndexedDB path for when it does not, and says on the handle which one it is on. This probe proves the first half against the
// real app: the backend is opfs, a row survives a reload, and the chunk files are actually in the origin private directory.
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
  console.log('OPFS_BACKEND_BROWSER: PENDING (no browser library or no chrome binary in this environment)');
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

  const opened = await page.evaluate(() => ({
    error: window.ForgePersistenceError || null,
    backend: window.ForgePersistence ? window.ForgePersistence.backend : null,
    storage: window.ForgePersistence ? window.ForgePersistence.storage : null,
  }));
  if (opened.error) fail(`the app could not open the database: ${opened.error}`);
  if (opened.backend !== 'opfs') fail(`the app is on backend ${JSON.stringify(opened.backend)}; this browser has an Origin Private File System and the app must use it`);
  if (opened.storage !== 'ok') fail(`storage at open is ${JSON.stringify(opened.storage)}`);

  const wrote = await page.evaluate(async () => {
    const db = window.ForgePersistence;
    db.exec('CREATE TABLE IF NOT EXISTS probe (id TEXT PRIMARY KEY, v TEXT)');
    db.exec("INSERT INTO probe (id, v) VALUES ('opfs-row', 'written-to-opfs') ON CONFLICT(id) DO UPDATE SET v = excluded.v");
    await db.flush();
    return true;
  }).catch((e) => { fail(`the write failed: ${e && e.message}`); return false; });

  if (wrote) {
    await page.reload({ waitUntil: 'load' });
    await page.waitForFunction(() => !!window.ForgePersistence || !!window.ForgePersistenceError, null, { timeout: 30000 });
    const read = await page.evaluate(() => {
      const db = window.ForgePersistence;
      const out = db.exec("SELECT v FROM probe WHERE id = 'opfs-row'");
      const rows = out && out[0] ? out[0].values : [];
      return { backend: db.backend, value: rows[0] ? rows[0][0] : null };
    });
    if (read.value !== 'written-to-opfs') fail(`after the reload the row reads ${JSON.stringify(read.value)}`);
    else report.push(`row survived a reload on ${read.backend}`);
  }

  const files = await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle('forge-p8', { create: true });
    const names = [];
    for await (const [name] of dir.entries()) names.push(name);
    return names;
  });
  const chunks = files.filter((n) => n.startsWith('chunk-'));
  const manifests = files.filter((n) => n.endsWith('.manifest'));
  if (!chunks.length) fail(`no chunk files in the origin private directory: ${JSON.stringify(files)}`);
  if (!manifests.length) fail(`no manifest file in the origin private directory: ${JSON.stringify(files)}`);
  if (chunks.length && manifests.length) report.push(`${chunks.length} chunk file(s) and ${manifests.length} manifest(s) in forge-p8`);

  // Compaction against the real file system: a big image, then a small one twice, and the chunks only the older generation
  // named must be gone while the live image still reads back byte for byte.
  const sweep = await page.evaluate(async () => {
    const P = window.ForgeV6Persistence;
    const big = new Uint8Array(3 * 1024 * 1024); for (let i = 0; i < big.length; i += 1) big[i] = i % 251;
    const small = new Uint8Array(1024 * 1024); for (let i = 0; i < small.length; i += 1) small[i] = i % 251;
    const first = await P.writeImage('sweep', big);
    const second = await P.writeImage('sweep', small);
    const third = await P.writeImage('sweep', small);
    const back = await P.readImage('sweep');
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle('forge-p8', { create: true });
    const names = [];
    for await (const [n] of dir.entries()) names.push(n);
    return { first, second, third, same: back.length === small.length && back.every((v, i) => v === small[i]), chunks: names.filter((n) => n.startsWith('chunk-')).length };
  });
  if (sweep.first.swept !== 0) fail(`the first sweep deleted ${sweep.first.swept} chunks`);
  if (sweep.second.swept !== 0) fail(`the second sweep deleted ${sweep.second.swept} chunks while the previous manifest still named them`);
  if (sweep.third.swept !== 2) fail(`the third sweep deleted ${sweep.third.swept} chunks; expected the 2 the older generation alone named`);
  if (!sweep.same) fail('the image did not read back after compaction');
  report.push(`compaction: ${sweep.third.swept} chunks swept, image intact, ${sweep.chunks} chunk files left`);
  // An unreadable manifest must stop the sweep, on this backend too (the node test covers the IndexedDB path). A manifest that
  // cannot be parsed names nothing, and treating that as "every chunk is unreachable" deletes the image.
  const guarded = await page.evaluate(async () => {
    const P = window.ForgeV6Persistence;
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle('forge-p8', { create: true });
    const img = new Uint8Array(1024 * 1024); for (let i = 0; i < img.length; i += 1) img[i] = i % 251;
    await P.writeImage('guard', img);
    const prev = await dir.getFileHandle('guard.manifest.prev', { create: true });
    const w = await prev.createWritable();
    await w.write(new TextEncoder().encode('this is not a manifest'));
    await w.close();
    const before = [];
    for await (const [n] of dir.entries()) if (n.startsWith('chunk-')) before.push(n);
    const again = await P.writeImage('guard', img);
    const back = await P.readImage('guard');
    return { swept: again.swept, intact: back.length === img.length, before: before.length };
  }).catch((e) => ({ error: String(e && e.message) }));
  if (guarded.error) fail(`the corrupt-manifest check threw: ${guarded.error}`);
  else if (guarded.swept !== 0) fail(`the sweep deleted ${guarded.swept} chunks while a manifest was unreadable`);
  else if (!guarded.intact) fail('the image did not read back after a sweep was refused');
  else report.push('an unreadable manifest stops the sweep on OPFS too, and the image still reads back');
  if (errors.length) fail(`page errors: ${errors.join(' | ')}`);
} finally {
  if (browser) await browser.close();
  if (srv) srv.server.close();
}

for (const line of report) console.log(line);
if (report.some((l) => l.startsWith('FAIL'))) { console.log('OPFS_BACKEND: RED'); process.exit(1); }
console.log('OPFS_BACKEND: PASS');
