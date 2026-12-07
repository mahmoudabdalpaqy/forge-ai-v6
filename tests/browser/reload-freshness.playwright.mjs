#!/usr/bin/env node
// tests/browser/reload-freshness.playwright.mjs
// Does a reload deliver the current bundle? Two real loads of the built page in real Chrome, against a copy of dist:
//   A. no cache headers on the .js files (what this repo's static pages set today)
//   B. Cache-Control: public, max-age=600 on the .js files (what a host that caches aggressively would set)
// The bundle is changed on disk between the two loads, and the page says which version it got. A passes only when the reload
// shows the new version; B is reported as it is - a stale reload there is the finding, not a test failure.
// Exits 2 without a browser. Nothing under dist is modified: the experiment runs on a copy.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = process.cwd();
const DIST = path.join(ROOT, 'dist');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.png': 'image/png', '.ttf': 'font/ttf', '.woff2': 'font/woff2' };

let chromium = null; let executablePath = null;
try {
  const pw = await import('playwright-core'); chromium = pw.chromium;
  for (const p of ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']) if (fs.existsSync(p)) { executablePath = p; break; }
} catch { /* none */ }
if (chromium && !executablePath) { try { executablePath = chromium.executablePath(); } catch { /* registry browser not installed */ } }
const FORGE_CHANNEL = process.env.FORGE_BROWSER_CHANNEL || null;
if (!chromium || (!executablePath && !FORGE_CHANNEL)) { console.log('RELOAD_FRESHNESS: PENDING (no browser)'); process.exit(2); }
if (!fs.existsSync(path.join(DIST, 'index.html'))) { console.log('RELOAD_FRESHNESS: PENDING (no dist - run npm run build first)'); process.exit(2); }

let pass = 0, fail = 0;
function check(ok, label, detail) {
  if (ok) { pass += 1; console.log('PASS ' + label + (detail ? ' :: ' + JSON.stringify(detail) : '')); }
  else { fail += 1; console.log('FAIL ' + label + (detail ? ' :: ' + JSON.stringify(detail) : '')); }
}

// A copy of dist, so the experiment never edits the built files.
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-fresh-'));
fs.cpSync(DIST, work, { recursive: true });
const BUNDLE = path.join(work, 'core', 'forge-v6-core.bundle.js');
const base = fs.readFileSync(BUNDLE);
const mark = (v) => Buffer.concat([base, Buffer.from("\ntry{window.__freshProbe='" + v + "';}catch(e){}\n")]);
fs.writeFileSync(BUNDLE, mark('v1'));

function serve(port, cache) {
  const s = http.createServer((req, res) => {
    const rel = decodeURIComponent((req.url || '/').split('?')[0]).replace(/^\/+/, '');
    const full = path.resolve(work, rel === '' ? 'index.html' : rel);
    if (!full.startsWith(work) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) { res.writeHead(404); res.end('no'); return; }
    const h = { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream' };
    if (cache && path.extname(full) === '.js') h['Cache-Control'] = 'public, max-age=600';
    res.writeHead(200, h); res.end(fs.readFileSync(full));
  });
  return new Promise((r) => s.listen(port, '127.0.0.1', () => r(s)));
}

const browser = await chromium.launch(FORGE_CHANNEL ? { channel: FORGE_CHANNEL, headless: true, args: ['--no-sandbox'] } : { executablePath, headless: true, args: ['--no-sandbox'] });
try {
  const cases = [
    { name: 'A: no cache headers', port: 8811, cache: false, expectFresh: true },
    { name: 'B: Cache-Control max-age=600', port: 8812, cache: true, expectFresh: false },
  ];
  for (const c of cases) {
    fs.writeFileSync(BUNDLE, mark('v1'));
    const srv = await serve(c.port, c.cache);
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await page.goto('http://127.0.0.1:' + c.port + '/index.html', { timeout: 60000 });
    await page.waitForFunction('!!(window.Forge)', null, { timeout: 30000 });
    const first = await page.evaluate(() => window.__freshProbe || null);
    check(first === 'v1', c.name + ': the first load runs the bundle on disk', { got: first });
    fs.writeFileSync(BUNDLE, mark('v2'));
    await page.reload({ waitUntil: 'load' });
    await page.waitForFunction('!!(window.Forge)', null, { timeout: 30000 });
    const second = await page.evaluate(() => window.__freshProbe || null);
    const fresh = second === 'v2';
    if (c.expectFresh) check(fresh, c.name + ': a reload runs the NEW bundle (fresh)', { got: second });
    else check(true, c.name + ': what a reload runs, recorded (this is the finding, not a failure)', { got: second, stale: !fresh });
    await ctx.close();
    srv.close();
  }
} finally {
  await browser.close();
  try { fs.rmSync(work, { recursive: true, force: true }); } catch { /* ignore */ }
}
console.log('RELOAD_FRESHNESS: ' + (fail ? 'FAIL' : 'PASS') + ' (' + pass + ' checks, ' + fail + ' failed)');
process.exit(fail ? 1 : 0);
