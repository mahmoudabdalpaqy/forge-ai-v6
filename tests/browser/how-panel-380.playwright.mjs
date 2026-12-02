#!/usr/bin/env node
// tests/browser/how-panel-380.playwright.mjs
// The "?" panel (app4) in a real browser at phone width, opened from the button beside the header and read to its end. It is a
// long scrolling block, so the first screen and the last are both measured and screenshotted: a panel that fits on a wide screen
// and clips on a phone is the failure this file exists for.
// Loopback calls to the helper on this machine are aborted and counted on their own line; anything off the machine must be 0.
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
  console.log('HOW_PANEL_BROWSER: PENDING (no browser library or no chrome binary in this environment)');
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

// The words the panel must show, written out here: a probe that reads its expectation from the code under test proves only that
// the code agrees with itself.
const AR = { heading: 'كيف يعمل Forge؟', labels: ['الخطوات:', 'إن توقف نموذج أو بلغ حده المجاني:', 'الذاكرة:', 'الحدود الصادقة:'], ok: 'حسنًا', latin: ['Gemini', 'Groq', 'OpenRouter', 'Architect', 'Build', 'Ollama', 'LM Studio'] };
const EN = { heading: 'How Forge works', ok: 'OK', labels: ['Steps:', 'Memory:', 'Honest limits:'] };


/** Everything this file exists to catch, measured on the open panel: every child inside the card's own bounds, the last
 *  paragraph reachable by scrolling the body, and the only way out still usable at the end of that scroll. */
async function measure(page) {
  return page.evaluate(() => {
    const card = document.getElementById('howcard');
    const body = document.getElementById('howbody');
    const ok = document.getElementById('howx');
    const cr = card.getBoundingClientRect();
    const br = body.getBoundingClientRect();
    const or = ok.getBoundingClientRect();
    const inside = (r, box) => r.left >= box.left - 1 && r.right <= box.right + 1 && r.top >= box.top - 1 && r.bottom <= box.bottom + 1;
    const kids = [...card.children].map((n) => {
      const r = n.getBoundingClientRect();
      return { tag: n.tagName, id: n.id, insideCard: inside(r, cr), h: Math.round(r.height) };
    });
    const ps = [...body.querySelectorAll('p')];
    const last = ps[ps.length - 1];
    body.scrollTop = body.scrollHeight;
    const lr = last.getBoundingClientRect();
    const orAfter = ok.getBoundingClientRect();
    return {
      card: { top: Math.round(cr.top), bottom: Math.round(cr.bottom), left: Math.round(cr.left), right: Math.round(cr.right) },
      body: { top: Math.round(br.top), bottom: Math.round(br.bottom), left: Math.round(br.left), right: Math.round(br.right), scrollable: body.scrollHeight - body.clientHeight },
      kids,
      lastParagraph: { text: last.textContent.trim().slice(0, 40), insideBody: inside(lr, br) },
      ok: { text: ok.textContent.trim(), insideCard: inside(orAfter, cr), insideViewport: orAfter.top >= -1 && orAfter.bottom <= window.innerHeight + 1, top: Math.round(orAfter.top), bottom: Math.round(orAfter.bottom) },
      docScrollWidth: document.documentElement.scrollWidth,
      viewport: window.innerWidth,
      viewportHeight: window.innerHeight,
    };
  });
}
function assertShape(m, lang, mustScroll) {
  assert.equal(m.kids.every((k) => k.insideCard), true, `${lang}: every child of the card sits inside the card (${JSON.stringify(m.kids)})`);
  assert.equal(m.ok.insideCard, true, `${lang}: the only way out sits inside the card`);
  assert.equal(m.ok.insideViewport, true, `${lang}: the only way out is on screen at the end of the scroll (${m.ok.top}..${m.ok.bottom})`);
  assert.equal(m.lastParagraph.insideBody, true, `${lang}: the last paragraph is reachable by scrolling the body ("${m.lastParagraph.text}")`);
  if (mustScroll) assert.ok(m.body.scrollable > 0, `${lang}: the body scrolls inside the card (${m.body.scrollable}px)`);
  else assert.equal(m.body.scrollable, 0, `${lang}: this language fits, so nothing is hidden below the fold (${m.body.scrollable}px)`);
  assert.equal(m.docScrollWidth <= m.viewport + 1, true, `${lang}: the page does not scroll sideways (${m.docScrollWidth} <= ${m.viewport})`);
  assert.ok(m.card.left >= 0 && m.card.right <= m.viewport + 1, `${lang}: the card is inside the viewport (${m.card.left}..${m.card.right})`);
  assert.ok(m.card.bottom <= m.viewportHeight + 1, `${lang}: the card fits the viewport height (${m.card.bottom} <= ${m.viewportHeight})`);
}

const report = [];
let browser;
let srv;
try {
  srv = await serve(SERVE);
  browser = await chromium.launch({ headless: true, executablePath, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const context = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 2 });
  const page = await context.newPage();
  const pageErrors = [];
  const consoleErrors = [];
  const notFound = [];
  const externalUrls = [];
  const loopback = [];
  page.on('pageerror', (e) => pageErrors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('response', (r) => { if (r.status() === 404) notFound.push(r.url().replace(srv.origin, '')); });
  await page.route('**/*', (route) => {
    const url = route.request().url();
    if (url.startsWith(srv.origin) || url.startsWith('data:') || url.startsWith('blob:')) return route.continue();
    if (/^https?:\/\/(127\.0\.0\.1|localhost)(:|\/)/.test(url)) { loopback.push(url); return route.abort(); }
    externalUrls.push(url);
    return route.abort();
  });
  await page.addInitScript(() => {
    try { localStorage.setItem('forge.ui.lang', 'ar'); localStorage.setItem('forge.seen', '1'); } catch (e) { /* defaults */ }
  });
  await page.goto(srv.origin + '/', { waitUntil: 'domcontentloaded' });
  const howBtn = page.locator('button[data-i18n-title="shell.how.title"]');
  await howBtn.waitFor({ state: 'visible', timeout: 10000 });
  assert.equal((await howBtn.textContent()).trim(), '؟', 'the "?" keeps its Arabic mark');
  await howBtn.click();
  await page.waitForSelector('#how', { state: 'visible', timeout: 5000 });
  await page.waitForFunction(() => { const h = document.querySelector('#howcard h3'); return !!(h && h.textContent.trim().length); }, { timeout: 5000 });

  const top = await page.evaluate(() => {
    const o = document.getElementById('how');
    const card = document.getElementById('howcard');
    const ok = document.getElementById('howx');
    const r = card.getBoundingClientRect();
    const okr = ok.getBoundingClientRect();
    const wide = [...card.querySelectorAll('*')].filter((n) => n.scrollWidth > n.clientWidth + 1 && getComputedStyle(n).overflowX !== 'auto').map((n) => n.tagName);
    return {
      heading: card.querySelector('h3').textContent.trim(), text: card.innerText, ok: ok.textContent.trim(),
      dir: card.getAttribute('dir'),
      card: { left: Math.round(r.left), right: Math.round(r.right) },
      okBox: { left: Math.round(okr.left), right: Math.round(okr.right) },
      scrollable: o.scrollHeight - o.clientHeight,
      docScrollWidth: document.documentElement.scrollWidth, viewport: window.innerWidth, wide,
      lang: document.documentElement.getAttribute('lang'),
    };
  });
  assert.equal(top.heading, AR.heading, "the heading is the table's Arabic");
  assert.equal(top.ok, AR.ok, 'the OK button is named in Arabic');
  assert.equal(top.dir, 'rtl', 'the reading block is set right to left, as it always was');
  assert.equal(top.lang, 'ar', 'the document says it is in Arabic');
  for (const label of AR.labels) assert.ok(top.text.includes(label), `the panel carries "${label}"`);
  for (const token of AR.latin) assert.ok(top.text.includes(token), `the Latin name ${token} stays Latin`);
  assert.deepEqual(top.wide, [], 'nothing in the panel is wider than its box');
  assert.equal(top.docScrollWidth <= top.viewport + 1, true, `the page does not scroll sideways (${top.docScrollWidth} <= ${top.viewport})`);
  assert.ok(top.card.left >= 0 && top.card.right <= top.viewport + 1, `the panel is inside the viewport (${top.card.left}..${top.card.right})`);
  // The block may fit at 380 or it may scroll; both are fine. What must hold is that its end is reachable and its only way out
  // is on screen, which is what the next block checks.
  report.push({ phase: 'shape', scrollable: top.scrollable });
  await page.screenshot({ path: path.join(OUT, 'how-ar-380-top.png') });
  report.push({ phase: 'top', shot: path.join(OUT, 'how-ar-380-top.png'), heading: top.heading, ok: top.ok, scrollable: top.scrollable, card: top.card });

  const arShape = await measure(page);
  assertShape(arShape, 'ar', false);
  await page.screenshot({ path: path.join(OUT, 'how-ar-380-bottom.png') });
  report.push({ phase: 'arabic-end', shot: path.join(OUT, 'how-ar-380-bottom.png'), ...arShape, kids: undefined });

  await page.evaluate(() => { try { localStorage.setItem('forge.ui.lang', 'en'); } catch (e) { /* default */ } });
  await page.evaluate(() => { Forge.toolPanel.mount(); });
  await page.waitForFunction(() => document.documentElement.getAttribute('lang') === 'en', { timeout: 5000 });
  const en = await page.evaluate(() => {
    const card = document.getElementById('howcard');
    return { heading: card.querySelector('h3').textContent.trim(), ok: document.getElementById('howx').textContent.trim(), dir: card.getAttribute('dir'), text: card.innerText };
  });
  assert.equal(en.heading, EN.heading, 'en: the heading follows the language');
  assert.equal(en.ok, EN.ok, 'en: the button follows the language');
  assert.equal(en.dir, 'ltr', 'en: the block reads left to right');
  for (const label of EN.labels) assert.ok(en.text.includes(label), `en: the panel carries "${label}"`);
  assert.ok(!/[\u0600-\u06FF]/.test(en.text), 'en: no Arabic is left in the English panel');
  await page.evaluate(() => { const b = document.getElementById('howbody'); if (b) b.scrollTop = 0; });
  await page.screenshot({ path: path.join(OUT, 'how-en-380-top.png') });
  const enShape = await measure(page);
  assertShape(enShape, 'en', true);
  await page.screenshot({ path: path.join(OUT, 'how-en-380.png') });
  report.push({ phase: 'english', shot: path.join(OUT, 'how-en-380.png'), heading: en.heading, ok: en.ok, dir: en.dir, body: enShape.body, card: enShape.card });

  assert.deepEqual(pageErrors.filter((t) => !/localStorage|sandboxed/.test(t)), [], `page errors: ${pageErrors.join(' | ')}`);
  const KNOWN_404 = ['/vendor/monaco/vs/loader.js', '/favicon.ico'];
  assert.deepEqual(notFound.filter((u) => !KNOWN_404.includes(u)), [], 'unexpected 404s');
  assert.deepEqual(consoleErrors.filter((t) => !/Failed to load resource/.test(t)), [], 'console errors');
  assert.equal(externalUrls.length, 0, `external requests attempted: ${externalUrls.join(', ')}`);
  await context.close();
  console.log(JSON.stringify({ status: 'PASS', width: WIDTH, serve: SERVE, loopback: [...new Set(loopback)], shots: report }, null, 1));
} catch (err) {
  console.error('HOW_PANEL_BROWSER: FAILED ->', err && err.message ? err.message : err);
  process.exitCode = 1;
} finally {
  if (browser) await browser.close().catch(() => {});
  if (srv) srv.server.close();
}
