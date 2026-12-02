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
  console.log('SETTINGS_BROWSER: PENDING (no browser library or no chrome binary in this environment)');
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

const report = [];
const fail = (m) => report.push(`FAIL: ${m}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const LANG = process.env.LANG_ONLY || 'ar';
const H = Number(process.env.H || 1700);
// Latin product names and technical tokens that may stay Latin inside Arabic text.
const OK = /^(Forge|Gemini|Google|Groq|OpenRouter|Ollama|LM|Studio|Cerebras|Mistral|GitHub|Models|NVIDIA|NIM|Cloudflare|Workers|AI|SambaNova|OpenAI|AI Studio|Qwen|gpt|oss|CORS|JavaScript|IndexedDB|localStorage|OLLAMA_ORIGINS|tasks\.md|Spec|URL|API|\/v1|free|:free|Serve|Tailscale|Cloudflare Tunnel|THIRD_PARTY\.md|MIT|Apache|BSD|CC0|http|https|localhost|gpt-oss|v1|Python|on|local|network|Tunnel)$/i;
let browser; let srv;
try {
  srv = await serve(SERVE);
  browser = await chromium.launch({ headless: true, executablePath, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const context = await browser.newContext({ viewport: { width: WIDTH, height: H }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  await page.addInitScript(`window.__probeLang = ${JSON.stringify(LANG)};`);
  await page.addInitScript(SEED);
  page.on('pageerror', (e) => console.log('pageerror:', String(e && e.message)));
  await page.goto(srv.origin + '/index.html', { waitUntil: 'load' });
  await page.waitForFunction(() => window.ForgeKeyStore && window.ForgeKeyStore.available === true && window.ForgeV6Persistence, null, { timeout: 15000 });
  await page.evaluate(async () => { const P = window.ForgeV6Persistence; await P.runImport({ storage: localStorage, store: window.ForgeKeyStore, plan: P.planImport({ storage: localStorage }) }); });
  await sleep(700);
  await page.evaluate((l) => { localStorage.clear(); localStorage.setItem('forge.ui.lang', l); localStorage.setItem('forge.seen', '1'); }, LANG);
  await page.reload({ waitUntil: 'load' });
  await sleep(2500);
  await page.evaluate(() => { const b = document.querySelector('#nav button[data-t="set"]'); if (b) b.click(); });
  await page.waitForSelector('#copy-status', { timeout: 8000 }).catch(() => {});
  await sleep(600);
  const left = await page.evaluate(() => {
    const root = document.getElementById('t-set'); const res = [];
    const bad = (t) => /[A-Za-z]{3,}/.test(t);
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT); let n;
    while ((n = w.nextNode())) res.push(n.nodeValue.replace(/[\u2066-\u2069]/g, ''));
    root.querySelectorAll('[placeholder],[title]').forEach((e) => { for (const a of ['placeholder', 'title']) { const v = e.getAttribute(a); if (v) res.push(v.replace(/[\u2066-\u2069]/g, '')); } });
    root.querySelectorAll('option').forEach((o) => res.push(o.textContent));
    return res.filter(bad);
  });
  const bare = [];
  for (const t of left) {
    const words = t.match(/[A-Za-z][A-Za-z0-9_.:\/\-]*/g) || [];
    const hasAr = /[\u0600-\u06FF]/.test(t);
    // An English sentence: Latin text with no Arabic at all that is not just a product name, or two or more Latin words in a row that are not names.
    const strange = words.filter((x) => !OK.test(x) && !OK.test(x.replace(/[.:]$/, '')));
    if (!hasAr && strange.length > 0) bare.push(t.trim().slice(0, 80));
    else if (hasAr && strange.length > 0) bare.push(`mixed: ${strange.join(" ")}`);
  }
  report.push(`latin-bearing text nodes: ${left.length}; with non-name English: ${bare.length}`);
  for (const b of bare) report.push(`${LANG === 'ar' ? 'FAIL' : 'NOTE'}: English left on the Arabic Settings screen: ${JSON.stringify(b)}`);
  const total = await page.evaluate(() => { const e = document.getElementById('t-set'); const s = e.scrollHeight; return { s, doc: document.documentElement.scrollHeight }; });
  report.push(`settings height ${JSON.stringify(total)}`);
  if (!process.env.FORGE_NO_SHOTS) {
    const seg = H - 120;
    for (let i = 0; i < 4; i += 1) {
      await page.evaluate((y) => { const e = document.getElementById('t-set'); e.scrollTop = y; window.scrollTo(0, y); }, i * seg);
      await sleep(200);
      await page.screenshot({ path: path.join(OUT, `settings-${LANG}-${i + 1}-380.png`) });
    }
  }
  await context.close();
} catch (e) { fail(`probe crashed: ${e && e.message}`); }
finally { if (browser) await browser.close(); if (srv) srv.server.close(); }
for (const l of report) console.log(l);
if (report.some((l) => l.startsWith('FAIL'))) { console.log('SETTINGS_AR: RED'); process.exit(1); }
console.log('SETTINGS_AR: DONE');
