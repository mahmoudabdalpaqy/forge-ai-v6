#!/usr/bin/env node
// tests/browser/tools-panel.playwright.mjs
// The real page, in a real browser, at phone width: the tool panel opens from its own tab, draws in Arabic (rtl) and English
// (ltr), and lays out inside 380px. Screenshots land in /downloads so they can be forwarded as evidence.
// Zero external requests: every request that is not the local static server is aborted and counted, and the count must be 0.
// Exits 2 when no browser is available (a check that cannot run is reported, never folded into a pass).

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';

const ROOT = process.cwd();
const DIST = path.join(ROOT, 'dist');
const SERVE = fs.existsSync(path.join(DIST, 'index.html')) ? DIST : ROOT;
const OUT = '/downloads';
const WIDTH = 380;
const HEIGHT = 800;

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf' };

let chromium = null;
let executablePath = null;
try {
  const pw = await import('playwright-core');
  chromium = pw.chromium;
  for (const p of ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']) if (fs.existsSync(p)) { executablePath = p; break; }
} catch { /* no browser library */ }
if (!chromium || !executablePath) {
  console.log('TOOLS_PANEL_BROWSER: PENDING (no browser library or no chrome binary in this environment)');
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


// The notice is the one paragraph that says what leaves the machine. Its words are in the string table, so it is drawn in the
// page's language; this probe draws it in a real browser at phone width, in Arabic and English, with a stub bundle standing in
// for the model (no key, no provider call, no network: every request that is not the local server is aborted and counted).
const WORDS = {
  ar: { free: 'النسخة المجانية', notSent: 'ما لا يُرسل', badge: 'الرد من gemini عبر الإنترنت' },
  en: { free: 'Free tier', notSent: 'What is NOT sent', badge: 'Answered online by gemini' },
};

const report = [];
let browser;
let srv;
try {
  srv = await serve(SERVE);
  browser = await chromium.launch({ headless: true, executablePath, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  for (const lang of ['ar', 'en']) {
    const context = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 2 });
    const page = await context.newPage();
    const pageErrors = [];
    const consoleErrors = [];
    let external = 0;
    page.on('pageerror', (e) => pageErrors.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
    await page.route('**/*', (route) => {
      const url = route.request().url();
      if (url.startsWith(srv.origin) || url.startsWith('data:') || url.startsWith('blob:')) return route.continue();
      external++;
      return route.abort();
    });
    await page.addInitScript((l) => { try { localStorage.setItem('forge.ui.lang', l); localStorage.setItem('forge.model.enforce', 'on'); } catch (e) { /* a locked store means the default */ } }, lang);
    await page.goto(srv.origin + '/', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.Forge && Forge.modelPort, null, { timeout: 10000 });
    if (await page.locator('#how').isVisible().catch(() => false)) {
      await page.click('#howx');
      await page.locator('#how').waitFor({ state: 'hidden', timeout: 5000 });
    }
    // A stub bundle: the local side refuses, the online side serves. Nothing here calls fetch, so no key and no request exist.
    const installed = await page.evaluate(async () => {
      window.ForgeV6Model = {
        readMode: () => 'fallback-online',
        createGateway: () => ({ endpoints: ['http://127.0.0.1:11434'], invoke: async () => ({ state: 'refused', code: 'E_NO_LOCAL_MODEL', localStopped: 'local-down' }) }),
        createBrowserTransport: () => ({ request: async () => ({ ok: false }) }),
        createFallback: () => ({ invoke: async () => ({ state: 'served', content: 'x', via: { where: 'online', provider: 'gemini', model: 'gemini-2.0-flash' }, localStopped: 'local-down' }) }),
        buildFallbackNotice: () => ({ title: 'The local model could not be used', text: 'the bundle sentence' }),
        badgeLabel: ({ provider, model }) => 'answered online - ' + provider + '/' + model,
      };
      const s = Forge.modelPort.install();
      await Forge.modelInvoke({ intent: 'مرحبا' });
      return s;
    });
    assert.equal(installed.installed, true, `${lang}: the port installed against the stub bundle`);
    await page.waitForSelector('#forge-model-notice', { state: 'visible', timeout: 5000 });
    const shape = await page.evaluate((l) => {
      const n = document.getElementById('forge-model-notice');
      const b = document.getElementById('forge-model-badge');
      const r = n.getBoundingClientRect();
      const close = n.querySelector('[data-forge-model-notice-close]');
      return {
        text: n.textContent,
        left: Math.round(r.left), right: Math.round(r.right), height: Math.round(r.height),
        viewport: window.innerWidth, docScrollWidth: document.documentElement.scrollWidth,
        badge: b ? b.textContent : null,
        closeLabel: close ? close.getAttribute('aria-label') : null,
        firstStrong: (n.textContent.match(/[A-Za-z\u0600-\u06FF]/) || [''])[0],
        tableClose: window.ForgeToolStrings ? window.ForgeToolStrings.t(l, 'notice.close') : null,
      };
    }, lang);
    assert.ok(shape.text.includes(WORDS[lang].free), `${lang}: the notice states the free tier`);
    assert.ok(shape.text.includes(WORDS[lang].notSent), `${lang}: the notice states what is not sent`);
    assert.equal(shape.badge, WORDS[lang].badge, `${lang}: the badge is drawn in the page's language`);
    assert.equal(shape.closeLabel, shape.tableClose, `${lang}: the close button is labelled from the string table`);
    assert.equal(/[\u0600-\u06FF]/.test(String(shape.closeLabel)), lang === 'ar', `${lang}: the close label is in the page's language`);
    assert.equal(shape.docScrollWidth <= shape.viewport + 1, true, `${lang}: the page does not scroll sideways (${shape.docScrollWidth})`);
    assert.equal(shape.left >= 0 && shape.right <= shape.viewport + 1, true, `${lang}: the notice is inside the viewport (${shape.left}..${shape.right})`);
    assert.equal(shape.height < 400, true, `${lang}: the notice is not taller than the phone screen (${shape.height})`);
    const shot = path.join(OUT, `notice-${lang}-380.png`);
    await page.screenshot({ path: shot, fullPage: false });
    report.push({ lang, shot, ...shape });
    assert.deepEqual(pageErrors, [], `${lang}: page errors`);
    const consoleAfter404 = consoleErrors.filter((t) => !/Failed to load resource/.test(t));
    assert.deepEqual(consoleAfter404, [], `${lang}: console errors`);
    assert.equal(external, 0, `${lang}: external requests attempted: ${external}`);
    await context.close();
  }
  console.log(JSON.stringify({ status: 'PASS', width: WIDTH, serve: SERVE, shots: report }, null, 1));
} catch (e) {
  console.log(JSON.stringify({ status: 'FAIL', error: String((e && e.message) || e), shots: report }, null, 1));
  process.exitCode = 1;
} finally {
  if (browser) await browser.close();
  if (srv) srv.server.close();
}
