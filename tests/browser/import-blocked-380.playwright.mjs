#!/usr/bin/env node
// tests/browser/import-blocked-380.playwright.mjs
// The import gate as the app produces it: a store an import left in a state it could not undo is named on open, in the language
// on screen, with the way back (export, then their backup) in the words. Nothing in the page calls the shell: boot runs the gate
// before anything reads the store, and the boot's own call is what puts the banner up.
//
// The state planted here is the one the layer reports as rollback-unavailable: an unreadable commit record beside an unreadable
// staging envelope. That phrase must never appear in the page.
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
  console.log('IMPORT_BLOCKED_BROWSER: PENDING (no browser library or no chrome binary in this environment)');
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

const MIXED = JSON.stringify({ theme: 'dark', provider: 'local' });
const SEED = `(() => {
  try {
    localStorage.setItem('forge.cfg', ${JSON.stringify(MIXED)});
    localStorage.setItem('forge.import.staging.imp-z.forge.cfg', 'torn');
    localStorage.setItem('forge.import.commit', 'not json');
  } catch (e) { /* reported by the probe below */ }
})();`;

const AR = 'لم يكتمل استيراد المشروع';
const EN = 'the project import did not finish';
const report = [];
const fail = (m) => report.push(`FAIL: ${m}`);

async function readState(page) {
  return page.evaluate(() => {
    const n = document.getElementById('import-blocked');
    const line = n ? n.querySelector('[data-i18n="shell.importBlocked"]') : null;
    const hint = n ? n.querySelector('[data-i18n="shell.importBlocked.hint"]') : null;
    const rect = n ? n.getBoundingClientRect() : null;
    const children = n ? Array.from(n.children).map((c) => { const r = c.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right }; }) : [];
    return {
      present: !!n,
      visible: n ? !n.hasAttribute('hidden') : null,
      text: line ? line.textContent.trim() : null,
      hint: hint ? hint.textContent.trim() : null,
      box: rect ? { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right } : null,
      children,
      scrollX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      mixed: localStorage.getItem('forge.cfg'),
      commit: localStorage.getItem('forge.import.commit'),
      body: document.body.innerText,
    };
  });
}

function check(state, expected, lang, words) {
  if (!state.present) { fail(`${lang}: there is no import-blocked node in the page`); return; }
  if (!state.visible) { fail(`${lang}: the store is blocked and nothing is on screen`); return; }
  if (state.text !== expected) fail(`${lang}: the banner reads ${JSON.stringify(state.text)}; expected ${JSON.stringify(expected)}`);
  if (!state.hint || !words.every((w) => state.hint.includes(w))) fail(`${lang}: the hint does not name the way back: ${JSON.stringify(state.hint)}`);
  if (/rollback-unavailable/i.test(state.body)) fail(`${lang}: the layer's own words are on the screen`);
  const b = state.box;
  if (!b || b.bottom - b.top < 40) fail(`${lang}: the banner has no real height`);
  if (b && (b.left < 0 || b.right > WIDTH + 0.5)) fail(`${lang}: the banner leaves the ${WIDTH}px viewport`);
  for (const c of state.children) {
    if (b && (c.top < b.top - 0.5 || c.bottom > b.bottom + 0.5)) fail(`${lang}: a line runs out of the banner`);
    if (c.right > WIDTH + 0.5 || c.left < -0.5) fail(`${lang}: a line leaves the viewport`);
  }
  if (state.children.length >= 2 && state.children[0].bottom > state.children[1].top + 0.5) fail(`${lang}: the two lines run together instead of reading as two`);
  if (state.scrollX > 0) fail(`${lang}: the page scrolls sideways by ${state.scrollX}px`);
  if (state.mixed !== MIXED) fail(`${lang}: the gate wrote over the store: forge.cfg is now ${JSON.stringify(state.mixed)}`);
  if (state.commit !== 'not json') fail(`${lang}: the gate dropped the evidence it could not act on`);
  report.push(`${lang}: visible, text and hint match, contained, no sideways scroll (${Math.round(b ? b.bottom - b.top : 0)}px), and the store was not written`);
}

let browser;
let srv;
try {
  srv = await serve(SERVE);
  browser = await chromium.launch({ headless: true, executablePath, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const context = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 2 });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e && e.message)));
  await page.addInitScript(SEED);
  await page.goto(srv.origin + '/index.html', { waitUntil: 'load' });
  await page.waitForFunction(() => !!window.ForgePersistence || !!window.ForgePersistenceError, null, { timeout: 30000 });
  await page.evaluate(() => {
    const btns = Array.from(document.querySelectorAll('button'));
    const ok = btns.find((x) => (x.textContent || '').trim() === 'حسنًا') || btns.find((x) => (x.textContent || '').trim() === 'OK');
    if (ok) ok.click();
  });
  await page.waitForTimeout(200);
  check(await readState(page), AR, 'ar', ['صدّر', 'احتياطية']);
  if (!process.env.FORGE_NO_SHOTS) {
    await page.screenshot({ path: path.join(OUT, 'import-blocked-ar-380.png') });
    report.push(`shot: ${OUT}/import-blocked-ar-380.png`);
  }

  await page.evaluate(() => { try { localStorage.setItem('forge.ui.lang', 'en'); } catch (e) { /* reported */ } });
  await page.reload({ waitUntil: 'load' });
  await page.waitForFunction(() => !!window.ForgePersistence || !!window.ForgePersistenceError, null, { timeout: 30000 });
  await page.waitForTimeout(200);
  check(await readState(page), EN, 'en', ['export', 'backup']);
  if (!process.env.FORGE_NO_SHOTS) {
    await page.screenshot({ path: path.join(OUT, 'import-blocked-en-380.png') });
    report.push(`shot: ${OUT}/import-blocked-en-380.png`);
  }
  if (errors.length) fail(`page errors: ${errors.join(' | ')}`);
} finally {
  if (browser) await browser.close();
  if (srv) srv.server.close();
}

for (const line of report) console.log(line);
if (report.some((l) => l.startsWith('FAIL'))) { console.log('IMPORT_BLOCKED: RED'); process.exit(1); }
console.log('IMPORT_BLOCKED: PASS');
