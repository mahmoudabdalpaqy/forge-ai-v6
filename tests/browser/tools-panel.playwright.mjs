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

const WORDS = {
  ar: { title: 'قائمة الأدوات', enabled: /أداة مفعّلة/, sent: 'ما أُرسل للنموذج', tier: 'مدمجة', label: 'قراءة صفحة ويب' },
  en: { title: 'Tool list', enabled: /enabled/, sent: 'What was sent to the model', tier: 'built in' },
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
    const notFound = [];
    page.on('pageerror', (e) => pageErrors.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
    page.on('response', (r) => { if (r.status() === 404) notFound.push(r.url().replace(srv.origin, '')); });
    await page.route('**/*', (route) => {
      const url = route.request().url();
      if (url.startsWith(srv.origin) || url.startsWith('data:') || url.startsWith('blob:')) return route.continue();
      external++;
      return route.abort();
    });
    // The language is the page's own setting, set before the app runs, exactly as a returning user would have it.
    await page.addInitScript((l) => { try { localStorage.setItem('forge.ui.lang', l); } catch (e) { /* a locked store just means the default */ } }, lang);
    await page.goto(srv.origin + '/', { waitUntil: 'domcontentloaded' });
    // The panel is drawn on load but its tab is not the open one: it is in the DOM, not yet on screen.
    await page.waitForSelector('#forge-tools-panel', { state: 'attached', timeout: 10000 });

    // A first visit opens the app's own how-it-works overlay; a user dismisses it, so the test does too.
    if (await page.locator('#how').isVisible()) {
      await page.click('#howx');
      await page.locator('#how').waitFor({ state: 'hidden', timeout: 5000 });
    }

    // The panel is reachable the way a user reaches it: the tab button the mount script added.
    const tabButton = page.locator('#nav button[data-t="tools"]');
    await assert.doesNotReject(async () => tabButton.waitFor({ state: 'visible', timeout: 5000 }), 'the Tools tab button is visible at phone width');
    assert.equal((await tabButton.textContent()).trim(), WORDS[lang].title, 'the tab is named from the string table');
    await tabButton.click();
    await page.waitForSelector('#forge-tools-panel', { state: 'visible', timeout: 5000 });
    await page.waitForSelector('#t-tools.tab.on', { timeout: 5000 });

    const shape = await page.evaluate(() => {
      const panel = document.getElementById('forge-tools-panel');
      const firstItem = panel.querySelector('li');
      const cs = getComputedStyle(panel);
      const ics = firstItem ? getComputedStyle(firstItem) : null;
      const nav = document.getElementById('nav');
      const btn = nav.querySelector('button[data-t="tools"]');
      const r = panel.getBoundingClientRect();
      return {
        dir: panel.getAttribute('dir'),
        lang: panel.getAttribute('lang'),
        installed: panel.getAttribute('data-forge-tools-installed'),
        direction: cs.direction,
        textAlign: cs.textAlign,
        rows: panel.querySelectorAll('li').length,
        itemBorderLeft: ics ? ics.borderLeftWidth : null,
        itemBorderRight: ics ? ics.borderRightWidth : null,
        panelWidth: Math.round(r.width),
        panelLeft: Math.round(r.left),
        panelRight: Math.round(r.right),
        docScrollWidth: document.documentElement.scrollWidth,
        viewport: window.innerWidth,
        navButtons: nav.querySelectorAll('button').length,
        navOverflow: nav.scrollWidth - nav.clientWidth,
        btnRect: (() => { const b = btn.getBoundingClientRect(); return { left: Math.round(b.left), right: Math.round(b.right), height: Math.round(b.height) }; })(),
      };
    });

    const text = await page.locator('#forge-tools-panel').innerText();
    assert.equal(shape.dir, lang === 'ar' ? 'rtl' : 'ltr', `${lang}: the panel carries its direction`);
    assert.equal(shape.direction, lang === 'ar' ? 'rtl' : 'ltr', `${lang}: the browser computes that direction`);
    assert.equal(shape.textAlign, 'start', `${lang}: text aligns to the start of the line`);
    assert.equal(shape.installed, '0', `${lang}: the flag is off, so nothing was installed`);
    assert.match(text, WORDS[lang].enabled, `${lang}: the count line is drawn`);
    assert.ok(text.includes(WORDS[lang].tier), `${lang}: the tier word is drawn`);
    assert.ok(shape.rows > 50, `${lang}: the tool rows are drawn (${shape.rows})`);
    // Register pass: the row a person reads is the Arabic label; the Latin id is on the row for anyone who needs it.
    assert.ok(text.includes(lang === 'ar' ? WORDS.ar.label : 'web.read'), `${lang}: the tool row carries its name`);
    const latinOnRow = await page.evaluate(() => {
      const span = document.querySelector('#forge-tools-panel li span[data-tool-id="web.read"]');
      return span ? { title: span.getAttribute('title'), text: span.textContent } : null;
    });
    assert.ok(latinOnRow, `${lang}: the row keeps the tool id as an attribute`);
    assert.equal(latinOnRow.title, 'web.read', `${lang}: the id is the row's title`);
    if (lang === 'ar') assert.equal(latinOnRow.text, WORDS.ar.label, 'ar: the visible name is the Arabic label');
    else assert.equal(latinOnRow.text, 'web.read', 'en: the visible name is the id');
    assert.equal(shape.docScrollWidth <= shape.viewport + 1, true, `${lang}: the page does not scroll sideways (${shape.docScrollWidth} <= ${shape.viewport})`);
    assert.equal(shape.panelLeft >= 0 && shape.panelRight <= shape.viewport + 1, true, `${lang}: the panel is inside the viewport (${shape.panelLeft}..${shape.panelRight})`);
    // The one rule set mirrors: the start border is on the right in Arabic and on the left in English.
    if (lang === 'ar') assert.equal(shape.itemBorderRight, '3px', 'ar: the accent border is on the start (right) edge');
    else assert.equal(shape.itemBorderLeft, '3px', 'en: the accent border is on the start (left) edge');

    const shot1 = path.join(OUT, `tools-panel-${lang}-380.png`);
    await page.screenshot({ path: shot1, fullPage: false });
    report.push({ lang, shot: shot1, ...shape, phase: 'list' });

    // With the flag on, the same panel states what was sent: the record the describer keeps, never a recomputation.
    await page.evaluate(() => {
      localStorage.setItem('forge.toolruntime.enforce', 'on');
      Forge.toolPanel.mount();
      Forge.toolRuntime.plan({ intent: 'read a web page and build the project', budgetTokens: 900, reservedTokens: 300 });
      Forge.toolPanel.mount();
    });
    const text2 = await page.locator('#forge-tools-panel').innerText();
    assert.ok(text2.includes(WORDS[lang].sent), `${lang}: the panel states what was sent`);
    const installed = await page.getAttribute('#forge-tools-panel', 'data-forge-tools-installed');
    assert.equal(installed, '1', `${lang}: with the flag on the runtime is installed`);
    // The sent/attempts sections sit below the tool list, so the second shot scrolls the panel to them: the screenshot has to
    // show the thing it claims to show.
    await page.evaluate(() => { const p = document.getElementById('forge-tools-panel'); const s = p.querySelector('section'); if (s) s.scrollIntoView({ block: 'start' }); });
    const shot2 = path.join(OUT, `tools-panel-${lang}-380-sent.png`);
    await page.screenshot({ path: shot2, fullPage: false });
    report.push({ lang, shot: shot2, phase: 'sent', installed });

    assert.equal(pageErrors.length, 0, `${lang}: page errors: ${pageErrors.join(' | ')}`);
    // A 404 the app itself documents as optional (Monaco falls back to a textarea) is not a page error; anything else is.
    const KNOWN_404 = ['/vendor/monaco/vs/loader.js', '/favicon.ico'];
    const unexpected404 = notFound.filter((u) => !KNOWN_404.includes(u));
    assert.deepEqual(unexpected404, [], `${lang}: unexpected 404s`);
    const consoleAfter404 = consoleErrors.filter((t) => !/Failed to load resource/.test(t));
    assert.deepEqual(consoleAfter404, [], `${lang}: console errors`);
    if (notFound.length) report.push({ lang, phase: '404s', urls: [...new Set(notFound)] });
    assert.equal(external, 0, `${lang}: external requests attempted: ${external}`);
    await context.close();
  }
  // The nav across widths: nine labels need about 632px of their own. Below that the row scrolls (never the page), above it
  // nothing squeezes - that is the whole point of the breakpoint the reviewer asked me to raise.
  const widths = [];
  for (const w of [380, 561, 600, 632, 700, 741, 800, 1200]) {
    const context = await browser.newContext({ viewport: { width: w, height: 800 } });
    const page = await context.newPage();
    await page.route('**/*', (r) => (r.request().url().startsWith(srv.origin) ? r.continue() : r.abort()));
    await page.addInitScript(() => { try { localStorage.setItem('forge.seen', '1'); } catch (e) { /* default */ } });
    await page.goto(srv.origin + '/', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#forge-tools-panel', { state: 'attached' });
    const m = await page.evaluate(() => {
      const n = document.getElementById('nav');
      return { overflow: n.scrollWidth - n.clientWidth, pageScroll: document.documentElement.scrollWidth, vw: window.innerWidth, tabs: n.querySelectorAll('button').length };
    });
    assert.equal(m.tabs, 9, `${w}px: nine tabs`);
    assert.equal(m.pageScroll <= m.vw + 1, true, `${w}px: the page does not scroll sideways (${m.pageScroll} <= ${m.vw})`);
    if (w >= 632) assert.equal(m.overflow, 0, `${w}px: the tab row fits without squeezing`);
    else assert.ok(m.overflow > 0, `${w}px: the tab row scrolls rather than squeezing`);
    widths.push({ width: w, ...m });
    await context.close();
  }
  console.log(JSON.stringify({ status: 'PASS', width: WIDTH, serve: SERVE, shots: report, navWidths: widths }, null, 1));
} catch (err) {
  console.error('TOOLS_PANEL_BROWSER: FAILED ->', err && err.message ? err.message : err);
  process.exitCode = 1;
} finally {
  if (browser) await browser.close().catch(() => {});
  if (srv) srv.server.close();
}
