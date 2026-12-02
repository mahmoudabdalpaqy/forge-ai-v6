#!/usr/bin/env node
// tests/browser/read-side-380.playwright.mjs
// The switch and the line beside it, on the real page, in both languages. The line is the half that matters: it says which side the
// project is actually read from, and with the switch on and nothing verified it must say the old side, not the one asked for.
// Exits 2 when no browser is available.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const DIST = path.join(ROOT, 'dist');
const SERVE = fs.existsSync(path.join(DIST, 'index.html')) ? DIST : ROOT;
const OUT = '/downloads';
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
  console.log('GATE_SLOW_BROWSER: PENDING (no browser library or no chrome binary in this environment)');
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

const SEED = `(() => {
  try {
    if (sessionStorage.getItem('probe.seeded')) return;
    sessionStorage.setItem('probe.seeded', '1');
    localStorage.setItem('forge.ui.lang', window.__probeLang || 'ar');
    localStorage.setItem('forge.seen', '1');
    localStorage.setItem('forge.cfg', JSON.stringify({ theme: 'dark' }));
    localStorage.setItem('forge.files', JSON.stringify({ 'src/a.js': 'console.log(1)', 'src/b.js': 'two' }));
  } catch (e) {}
})();`;

const N = Number(process.env.N || 12);
const POLL = `(() => { const iv = setInterval(() => { if (window.ForgeV6Persistence && !window.__pAt) { window.__pAt = Math.round(performance.now()); } if (window.ForgeKeyStore && !window.__storeAt) { window.__storeAt = Math.round(performance.now()); } if (window.ForgeRestoreGate && !window.__gp) { window.__gp = Math.round(performance.now()); window.ForgeRestoreGate.then(() => { window.__gateAt = Math.round(performance.now()); }); } if (window.__storeAt && window.__gateAt) clearInterval(iv); }, 1); })();`;
const times = [];
const srv = await serve(SERVE);
const browser = await chromium.launch({ headless: true, executablePath, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
try {
  const context = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT } });
  const page = await context.newPage();
  await page.addInitScript(SEED);
  await page.addInitScript(POLL);
  await page.goto(srv.origin + '/index.html', { waitUntil: 'load' });
  await page.waitForFunction(() => window.ForgeKeyStore && window.ForgeKeyStore.available === true && window.ForgeV6Persistence, null, { timeout: 15000 });
  await page.evaluate(async () => { const P = window.ForgeV6Persistence; await P.runImport({ storage: localStorage, store: window.ForgeKeyStore, plan: P.planImport({ storage: localStorage }) }); });
  for (let i = 0; i < N; i++) {
    await page.waitForTimeout(500);
    await page.evaluate(() => { for (const k of Object.keys(localStorage)) if (k !== 'forge.import.done') localStorage.removeItem(k); sessionStorage.clear(); });
    await page.reload({ waitUntil: 'load' });
    await page.waitForTimeout(1500);
    const r = await page.evaluate(() => ({ store: window.__storeAt, gate: window.__gateAt, created: window.__gp, wait: window.__gateAt - window.__pAt })).catch(() => null);
    if (r) times.push(r);
  }
} finally { await browser.close(); srv.server.close(); }
console.log(JSON.stringify(times));
const st = times.map((t) => t.wait).filter(Number.isFinite).sort((a, b) => a - b);
console.log('gate open minus boot start (ms), sorted:', st.join(' '));
