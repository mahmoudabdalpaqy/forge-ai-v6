#!/usr/bin/env node
// tests/browser/recovery-faults.playwright.mjs
// P8 slice 8: the fault matrix over the engine's own fault set (ADR-P8-06/ADR-P8-08 section 4), in a real browser. Four faults,
// each in its own fresh profile so nothing carries over:
//   1. the base64 wasm asset cannot be loaded            -> the open refuses with a NAMED error, not a silent empty store
//   2. the asset loads but the engine cannot start on it -> the open refuses with a NAMED error
//   3. OPFS is absent                                     -> a supported answer: the store opens on IndexedDB and a write survives a reload
//   4. OPFS throws when asked for a directory             -> the same: a supported answer, IndexedDB, the write survives a reload
// The named codes are the point: an open that fails must say why in a word the app can act on, never fail as a bare TypeError or,
// worse, hand back a working-looking store with nothing in it. Exits 2 without a browser.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = process.cwd();
const HARNESS = '/tests/browser/harness/recovery-faults.html';
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.wasm': 'application/wasm', '.json': 'application/json', '.css': 'text/css' };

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
  console.log('RECOVERY_FAULTS_BROWSER: PENDING (no browser library or no chrome binary in this environment)');
  process.exit(2);
}
const LAUNCH = { headless: true, ...(FORGE_CHANNEL ? { channel: FORGE_CHANNEL } : { executablePath }), args: ['--no-sandbox', '--disable-dev-shm-usage'] };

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
const ok = (m) => report.push(`ok: ${m}`);

async function withPage({ init, route } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-faults-'));
  const ctx = await chromium.launchPersistentContext(dir, { ...LAUNCH });
  if (init) await ctx.addInitScript(init);
  const page = ctx.pages()[0] || await ctx.newPage();
  if (route) await page.route('**/sql-wasm-b64.js', route);
  return { ctx, page, dir };
}
async function open(page, origin) {
  await page.goto(origin + HARNESS, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__ready || window.__error, null, { timeout: 30000 });
  return page.evaluate(() => ({ ready: window.__ready, error: window.__error }));
}

let srv;
const open_ctxs = [];
try {
  srv = await serve(ROOT);

  // 1. the base64 asset cannot be loaded
  {
    const { ctx, page } = await withPage({ route: (r) => r.abort() });
    open_ctxs.push(ctx);
    const got = await open(page, srv.origin);
    if (!got.error) fail(`with the wasm asset blocked the open returned a handle (${JSON.stringify(got.ready)}) instead of refusing`);
    else if (got.error.code !== 'engine-not-loaded') fail(`with the wasm asset blocked the open refused with ${JSON.stringify(got.error.code)}, not the named engine-not-loaded`);
    else ok(`wasm asset blocked: refused with engine-not-loaded (${got.error.message.slice(0, 60)})`);
  }

  // 2. the asset loads but is not a wasm engine
  {
    const { ctx, page } = await withPage({ route: (r) => r.fulfill({ status: 200, contentType: 'application/javascript', body: "window.__forgeSqliteWasmBase64 = 'AAAA';" }) });
    open_ctxs.push(ctx);
    const got = await open(page, srv.origin);
    if (!got.error) fail(`with a broken wasm payload the open returned a handle (${JSON.stringify(got.ready)}) instead of refusing`);
    else if (got.error.code !== 'engine-not-loaded') fail(`with a broken wasm payload the open refused with ${JSON.stringify(got.error.code)} and the message ${JSON.stringify(got.error.message.slice(0, 80))}, not the named engine-not-loaded`);
    else ok(`broken wasm payload: refused with engine-not-loaded`);
  }

  // 3. OPFS absent, 4. OPFS throwing: both are supported answers on the IndexedDB backend, and the write must survive a reload
  const cases = [
    ['OPFS absent', () => { try { Object.defineProperty(navigator, 'storage', { value: undefined, configurable: true }); } catch { /* already absent */ } }],
    ['OPFS throws', () => { try { Object.defineProperty(navigator.storage, 'getDirectory', { value: () => { throw new Error('opfs is down'); }, configurable: true }); } catch { /* nothing to override */ } }],
  ];
  for (const [name, init] of cases) {
    const { ctx, page } = await withPage({ init });
    open_ctxs.push(ctx);
    const got = await open(page, srv.origin);
    if (got.error) fail(`${name}: the open refused (${JSON.stringify(got.error)}) instead of using IndexedDB`);
    else {
      if (got.ready.mode !== 'read-write') fail(`${name}: opened ${got.ready.mode}, not read-write`);
      if (got.ready.backend !== 'idb') fail(`${name}: opened on backend ${JSON.stringify(got.ready.backend)}, not idb`);
      const wrote = await page.evaluate(() => window.__write('fault-' + Date.now()));
      if (wrote) fail(`${name}: the write failed: ${JSON.stringify(wrote)}`);
      else {
        await page.reload({ waitUntil: 'load' });
        await page.waitForFunction(() => window.__ready || window.__error, null, { timeout: 30000 });
        const back = await page.evaluate(() => window.__read());
        if (typeof back !== 'string' || !back.startsWith('fault-')) fail(`${name}: after a reload the row reads ${JSON.stringify(back)}`);
        else ok(`${name}: opened read-write on idb and the write survived a reload`);
      }
    }
  }
} finally {
  for (const c of open_ctxs) { try { await c.close(); } catch { /* already closed */ } }
  if (srv) srv.server.close();
}

for (const line of report) console.log(line);
if (report.some((l) => l.startsWith('FAIL'))) { console.log('RECOVERY_FAULTS: RED'); process.exit(1); }
console.log('RECOVERY_FAULTS: PASS');
