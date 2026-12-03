#!/usr/bin/env node
// tests/browser/signature.playwright.mjs
// Step 1: the takeover signature moves on every write path of the store, on the REAL snapshot adapter (IndexedDB, real Chrome).
// Step 2: a snapshot row and the 'steps:first-after-move' marker land in ONE transaction of the REAL key store, and a transaction
// aborted after its first write leaves neither. Exits 2 without a browser.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
const ROOT = process.cwd();
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8' };
let chromium = null; let executablePath = null;
try { const pw = await import('playwright-core'); chromium = pw.chromium; for (const p of ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']) if (fs.existsSync(p)) { executablePath = p; break; } } catch { /* none */ }
if (chromium && !executablePath) { try { executablePath = chromium.executablePath(); } catch { /* registry browser not installed */ } }
const FORGE_CHANNEL = process.env.FORGE_BROWSER_CHANNEL || null;
if (!chromium || (!executablePath && !FORGE_CHANNEL)) { console.log('SIGNATURE: PENDING (no browser)'); process.exit(2); }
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
  await page.goto(origin + '/tests/browser/harness/signature.html'); await page.waitForFunction('window.__ready === true');
  const stamp = Date.now();
  const rows = await page.evaluate((n) => window.__run(n), `sig-${stamp}`);
  check('scenario ran on the real adapter', Array.isArray(rows) && rows.length === 6, JSON.stringify(rows).slice(0, 80));
  for (const r of rows) check(`signature moves on: ${r.name}`, r.moved === true);
  const ev = rows.find((r) => r.name.startsWith('eviction'));
  check('eviction row: counts equal (a count-only signature would miss it)', ev && ev.countsEqual === true);
  const ok = await page.evaluate((n) => window.__atomic(n, false), `kv-ok-${stamp}`);
  check('marker + snapshot row in one key-store transaction: both land', ok.outcome === 'landed' && ok.row && ok.marker && ok.marker.value === 'post-1', JSON.stringify(ok));
  const bad = await page.evaluate((n) => window.__atomic(n, true), `kv-bad-${stamp}`);
  check('transaction aborted after its first write: neither row landed', bad.outcome.startsWith('refused') && bad.row === null && bad.marker === null, JSON.stringify(bad));
} catch (e) { check('probe ran', false, String(e && e.stack || e).slice(0, 300)); }
await browser.close(); server.close();
console.log(results.join('\n')); console.log(failed ? `SIGNATURE: FAIL (${failed})` : 'SIGNATURE: PASS'); process.exit(failed ? 1 : 0);
