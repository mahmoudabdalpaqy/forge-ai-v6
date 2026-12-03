#!/usr/bin/env node
// tests/browser/kv-adapter.playwright.mjs
// Kill test (d) on the REAL key store (IndexedDB forge.kv, real Chrome): the step adapter captures a step while the Nth put is made to
// THROW (a process dying mid-apply) or to ABORT its transaction (quota, refused commit), for every put of the capture. After each, a new
// connection checks: the marker exists iff a snapshot row exists, every row has its blobs, the marker carries a readable at, and the next
// capture keeps orders unique. A failed BLOB put is by design a not-captured entry (the capture goes on), so puts 1 and 2 land a row.
// Exits 2 without a browser.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
const ROOT = process.cwd();
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8' };
let chromium = null; let executablePath = null;
try { const pw = await import('playwright-core'); chromium = pw.chromium; for (const p of ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']) if (fs.existsSync(p)) { executablePath = p; break; } } catch { /* none */ }
if (chromium && !executablePath) { try { executablePath = chromium.executablePath(); } catch { /* registry browser not installed */ } }
const FORGE_CHANNEL = process.env.FORGE_BROWSER_CHANNEL || null;
if (!chromium || (!executablePath && !FORGE_CHANNEL)) { console.log('KV-ADAPTER: PENDING (no browser)'); process.exit(2); }
const server = http.createServer((req, res) => {
  const rel = decodeURIComponent((req.url || '/').split('?')[0]).replace(/^\/+/, ''); const full = path.resolve(ROOT, rel);
  if (!full.startsWith(ROOT) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) { res.writeHead(404); res.end('no'); return; }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream' }); fs.createReadStream(full).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch(FORGE_CHANNEL ? { channel: FORGE_CHANNEL, headless: true, args: ['--no-sandbox'] } : { executablePath, headless: true, args: ['--no-sandbox'] });
const results = []; let failed = 0;
const check = (n, ok, d) => { results.push(`${ok ? 'PASS' : 'FAIL'} ${n}${d ? ' :: ' + d : ''}`); if (!ok) failed += 1; };
try {
  const page = await (await browser.newContext()).newPage();
  page.on('pageerror', (e) => results.push('pageerror ' + e.message));
  await page.goto(origin + '/tests/browser/harness/kv-adapter.html'); await page.waitForFunction('window.__ready === true');
  const stamp = Date.now();
  const base = await page.evaluate((n) => window.__capture(n, null, 0), `kva-ok-${stamp}`);
  check('uninjected capture on real IndexedDB: row, marker with a readable at, blobs, unique orders', base.outcome === 'landed' && base.rows === 1 && base.marker && base.markerAt === 1234567 && base.blobsOk && base.uniqueOrders, JSON.stringify(base));
  check('a capture of two new files makes at least 4 puts (2 blobs, row, marker)', base.total >= 4, 'puts ' + base.total);
  for (const m of ['throw', 'abort']) {
    for (let n = 1; n <= base.total; n += 1) {
      const r = await page.evaluate(([nm, mm, nn]) => window.__capture(nm, mm, nn), [`kva-${m}-${n}-${stamp}`, m, n]);
      check(`${m} at put ${n}: marker exists iff a row exists, every row has its blobs, next capture keeps unique orders`, r.marker === (r.rows > 0) && r.blobsOk && r.uniqueOrders && (r.rows === 0 || r.markerAt === 1234567), JSON.stringify(r));
      if (n >= 3 && n <= 4) check(`${m} at put ${n} (the row/marker transaction): neither landed`, r.rows === 0 && r.marker === false && r.outcome.startsWith('failed'), JSON.stringify(r));
    }
  }
} catch (e) { check('probe ran', false, String(e && e.stack || e).slice(0, 300)); }
await browser.close(); server.close();
console.log(results.join('\n')); console.log(failed ? `KV-ADAPTER: FAIL (${failed})` : 'KV-ADAPTER: PASS'); process.exit(failed ? 1 : 0);
