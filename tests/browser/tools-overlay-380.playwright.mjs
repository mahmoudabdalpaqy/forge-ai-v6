#!/usr/bin/env node
// tests/browser/tools-overlay-380.playwright.mjs
// The Tools overlay (app16) in a real browser at phone width: the Tools button, the "?" beside it, and each of the seven tabs
// opened in Arabic at 380px. An overlay that fits on a wide screen and clips on a phone is the failure this file exists for,
// so every tab is opened and measured, and each one gets a screenshot in /downloads.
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
  console.log('TOOLS_OVERLAY_BROWSER: PENDING (no browser library or no chrome binary in this environment)');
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

// The Arabic the table holds, written out here on purpose: a probe that reads its expectation from the code under test can only
// prove the code agrees with itself.
const TABS = [
  ['connect', 'الحاسوب', 'مساعد الحاسوب'],
  ['approvals', 'الموافقات', 'الموافقات'],
  ['tools', 'الأدوات', 'الأدوات'],
  ['team', 'الفريق', 'فريق المتخصصين'],
  ['changes', 'الملفات المعدّلة', 'الملفات المعدّلة على حاسوبك'],
  ['log', 'السجل', 'سجل المساعد'],
  ['settings', 'الإعدادات', 'حلقة الأدوات والسلامة'],
];
const CHROME = { title: 'أدوات Forge', close: 'إغلاق', button: 'الأدوات', how: 'كيف يعمل' };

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
  let external = 0;
  const externalUrls = [];
  const loopback = [];
  page.on('pageerror', (e) => pageErrors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('response', (r) => { if (r.status() === 404) notFound.push(r.url().replace(srv.origin, '')); });
  await page.route('**/*', (route) => {
    const url = route.request().url();
    if (url.startsWith(srv.origin) || url.startsWith('data:') || url.startsWith('blob:')) return route.continue();
    // The pairing screen asks the helper on this machine for its info. Loopback never leaves the machine, so it is not an
    // external request; it is aborted here so the screen draws its "could not read" card, and counted on its own line.
    if (/^https?:\/\/(127\.0\.0\.1|localhost)(:|\/)/.test(url)) { loopback.push(url); return route.abort(); }
    external++;
    externalUrls.push(url);
    return route.abort();
  });
  await page.addInitScript(() => {
    try {
      localStorage.setItem('forge.ui.lang', 'ar');
      localStorage.setItem('forge.seen', '1'); // a returning user: the how-it-works overlay is already dismissed
      localStorage.setItem('forge.agent', 'on'); // the tool loop is on, so app16 draws its button
    } catch (e) { /* a locked store just means the defaults */ }
  });
  await page.goto(srv.origin + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#toolsbtn', { state: 'attached', timeout: 10000 });

  // 1) the two buttons the overlay hangs from, in the shell's own words.
  const btnText = (await page.locator('#toolsbtn').textContent()).trim();
  assert.equal(btnText, CHROME.button, 'the Tools button is named from the table');
  const howTitle = await page.getAttribute('button[data-i18n-title="shell.how.title"]', 'title');
  assert.equal(howTitle, CHROME.how, 'the "?" beside it carries its title from the table');
  const howBox = await page.evaluate(() => {
    const b = document.querySelector('button[data-i18n-title="shell.how.title"]');
    if (!b) return null;
    const r = b.getBoundingClientRect();
    return { text: b.textContent, left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height), vw: window.innerWidth };
  });
  assert.ok(howBox, 'the "?" button is on the page');
  assert.equal(howBox.text, '؟', 'the "?" keeps its Arabic mark');
  assert.ok(howBox.left >= 0 && howBox.right <= howBox.vw + 1, `the "?" is inside the viewport (${howBox.left}..${howBox.right})`);
  await page.screenshot({ path: path.join(OUT, 'tools-btn-ar-380.png') });
  report.push({ phase: 'buttons', shot: path.join(OUT, 'tools-btn-ar-380.png'), btnText, howTitle, howBox });

  // 2) each of the seven tabs, opened the way a user opens it: its own button in the overlay's nav.
  for (const [id, navLabel, heading] of TABS) {
    if (id === 'connect') await page.click('#toolsbtn');
    await page.waitForSelector('#toolspanel.open', { state: 'visible', timeout: 5000 });
    await page.click(`#toolspanel nav button:nth-child(${TABS.findIndex((t) => t[0] === id) + 1})`);
    await page.waitForFunction((h) => {
      const p = document.getElementById('toolspanel');
      const h3 = p && p.querySelector('main h3');
      return !!(h3 && h3.textContent.trim() === h);
    }, heading, { timeout: 5000 });

    const m = await page.evaluate(() => {
      const p = document.getElementById('toolspanel');
      const nav = p.querySelector('nav');
      const main = p.querySelector('main');
      const inner = p.querySelector('.tp-in');
      const pr = p.getBoundingClientRect();
      const navBtns = [...nav.querySelectorAll('button')].map((b) => {
        const r = b.getBoundingClientRect();
        return { text: b.textContent.trim(), left: Math.round(r.left), right: Math.round(r.right), w: Math.round(r.width) };
      });
      // Anything inside the open screen that is wider than the space it was given is the clipping this test looks for.
      const wide = [...main.querySelectorAll('*')].filter((n) => n.scrollWidth > n.clientWidth + 1 && getComputedStyle(n).overflowX !== 'auto' && getComputedStyle(n).overflowX !== 'scroll').map((n) => (n.tagName + '.' + (n.className || '')).slice(0, 40));
      return {
        title: p.querySelector('h2').textContent.trim(),
        close: [...p.querySelectorAll('button')].map((b) => b.textContent.trim()).includes('إغلاق'),
        heading: main.querySelector('h3').textContent.trim(),
        navLabels: navBtns.map((b) => b.text),
        navInside: navBtns.every((b) => b.left >= -1 && b.right <= window.innerWidth + 1),
        navScrolls: nav.scrollWidth - nav.clientWidth,
        mainOverflow: main.scrollWidth - main.clientWidth,
        innerOverflow: inner ? inner.scrollWidth - inner.clientWidth : 0,
        wide: wide.slice(0, 6),
        panel: { left: Math.round(pr.left), right: Math.round(pr.right), w: Math.round(pr.width) },
        docScrollWidth: document.documentElement.scrollWidth,
        viewport: window.innerWidth,
        dir: getComputedStyle(p).direction,
        swOn: [...p.querySelectorAll('.sw')].map((b) => b.textContent.trim()),
        lang: document.documentElement.getAttribute('lang'),
      };
    });

    assert.equal(m.title, CHROME.title, `${id}: the overlay is titled from the table`);
    assert.equal(m.close, true, `${id}: the close button is there and named`);
    assert.equal(m.heading, heading, `${id}: the tab's own heading is drawn in Arabic`);
    assert.deepEqual(m.navLabels, TABS.map((t) => t[1]), `${id}: the seven tabs are named in Arabic`);
    assert.equal(m.navInside, true, `${id}: every tab label is whole inside the viewport, none half off the edge`);
    assert.equal(m.navScrolls, 0, `${id}: the tab row wraps instead of scrolling sideways (${m.navScrolls}px)`);
    assert.equal(m.dir, 'ltr', `${id}: the layout direction is not flipped by the strings pass`);
    assert.equal(m.panel.left, 0, `${id}: the overlay starts at the left edge`);
    assert.ok(m.panel.right <= m.viewport + 1, `${id}: the overlay is inside the viewport (${m.panel.right} <= ${m.viewport})`);
    assert.equal(m.docScrollWidth <= m.viewport + 1, true, `${id}: the page does not scroll sideways (${m.docScrollWidth} <= ${m.viewport})`);
    assert.equal(m.mainOverflow <= 1, true, `${id}: the open screen does not overflow sideways (${m.mainOverflow}px)`);
    assert.deepEqual(m.wide, [], `${id}: nothing in the screen is wider than its box`);
    assert.equal(m.lang, 'ar', `${id}: the document says it is in Arabic`);
    if (id === 'settings') assert.ok(m.swOn.every((t) => t === 'مفعّل' || t === 'مغلق'), `${id}: the switches say their state in Arabic (${m.swOn.join(',')})`);

    const shot = path.join(OUT, `tools-overlay-${id}-ar-380.png`);
    await page.screenshot({ path: shot, fullPage: false });
    report.push({ phase: 'tab', tab: id, shot, ...m });
  }

  // 2b) the tool list's names. labels.js has held an Arabic label for every id since the first register pass and the tools panel
  // draws it; the overlay drew the registry's English title instead, so the same tool read Arabic in one panel and English in the
  // other. This measures the rows the user actually sees: the label in Arabic, the id still Latin beside it, and the list still
  // reachable to its last row with the way out on screen.
  await page.click('#toolspanel nav button:nth-child(3)');
  await page.waitForFunction(() => { const h = document.querySelector('#toolspanel main h3'); return !!(h && h.textContent.trim() === 'الأدوات'); }, { timeout: 5000 });
  // Written out here, not read from labels.js: a probe that takes its expectation from the code under test proves only that the
  // code agrees with itself. One per kind of label: a command passthrough, a Latin run inside Arabic, a plain name, a file tool.
  const ROWS = {
    'cargo.build': 'بناء Rust',
    'git.status': 'حالة Git',
    'weather.now': 'حالة الطقس',
    'fs.write': 'كتابة ملف',
    'npm.test': 'اختبارات npm',
    'github.repo': 'معلومات مستودع GitHub',
    'project.write': 'project.write',
  };
  const list = await page.evaluate(() => {
    const main = document.querySelector('#toolspanel main');
    for (const d of main.querySelectorAll('details')) d.open = true;
    const strip = (t) => String(t).replace(/[\u2066\u2069]/g, '').trim();
    const rows = [...main.querySelectorAll('.tool')].map((r) => {
      const b = r.querySelector('.nm b');
      const idSpan = r.querySelector('.nm span.s');
      return { name: strip(b ? b.textContent : ''), id: strip(idSpan ? idSpan.textContent : '').split(/\s+/)[0], title: r.getAttribute('title') || '' };
    });
    const scroller = (el) => { for (let p = el; p; p = p.parentElement) if (p.scrollHeight > p.clientHeight + 1) return p; return null; };
    const mr = main.getBoundingClientRect();
    const inside = [...main.querySelectorAll('.tool')].every((r) => { const b = r.getBoundingClientRect(); return b.left >= mr.left - 1 && b.right <= mr.right + 1; });
    const els = [...main.querySelectorAll('.tool')];
    const lastEl = els[els.length - 1];
    const sc = scroller(lastEl);
    if (sc) sc.scrollTop = sc.scrollHeight;
    const lb = lastEl.getBoundingClientRect();
    const sb = sc ? sc.getBoundingClientRect() : mr;
    const closeBtn = [...document.querySelectorAll('#toolspanel button')].find((b) => b.textContent.trim() === 'إغلاق');
    const cb = closeBtn ? closeBtn.getBoundingClientRect() : null;
    const nb = document.querySelector('#toolspanel nav').getBoundingClientRect();
    // Bidi order, not just presence: a label whose Latin run leads would be a reversed phrase, and reading the DOM order is the
    // only way to tell the two apart. The first group heading is measured the same way (its name, then the Arabic count).
    const groups = [...main.querySelectorAll('summary b')].slice(0, 1).map((g) => strip(g.textContent));
    return {
      count: rows.length,
      rows,
      inside,
      last: { name: strip(lastEl.querySelector('.nm b').textContent), insideScroller: lb.top >= sb.top - 1 && lb.bottom <= sb.bottom + 1, top: Math.round(lb.top), bottom: Math.round(lb.bottom) },
      scroller: sc ? { scrollable: sc.scrollHeight - sc.clientHeight, top: Math.round(sb.top), bottom: Math.round(sb.bottom) } : null,
      close: cb ? { top: Math.round(cb.top), bottom: Math.round(cb.bottom), onScreen: cb.top >= -1 && cb.bottom <= window.innerHeight + 1 } : null,
      navOnScreen: nb.top >= -1 && nb.bottom <= window.innerHeight + 1,
      docScrollWidth: document.documentElement.scrollWidth,
      viewport: window.innerWidth,
      groups,
    };
  });
  assert.equal(list.count, 83, `the tool list draws every tool (${list.count})`);
  for (const [id, expected] of Object.entries(ROWS)) {
    const row = list.rows.find((r) => r.id === id);
    assert.ok(row, `the list has a row for ${id}`);
    assert.equal(row.name, expected, `${id} is named from the Arabic table ("${row.name}")`);
  }
  for (const row of list.rows) {
    if (row.id === 'project.write') { assert.equal(row.name, 'project.write', 'project.write stays Latin by decision'); continue; }
    assert.match(row.name, /[\u0600-\u06FF]/, `every other tool is named in Arabic ("${row.id}" reads "${row.name}")`);
    assert.ok(row.id && /[a-z]/.test(row.id), `the Latin id stays on the row beside the name (${row.id})`);
    assert.ok(row.title.length > 0, `the row still carries its description as a tooltip (${row.id})`);
  }
  // Order, stated as its own failure: the Arabic phrase leads and the Latin token sits at its end, in DOM order, for every row
  // that has both. (The seven exact expectations above already fail on a reversal; this one says why when it does.)
  for (const row of list.rows) {
    if (!/[\u0600-\u06FF]/.test(row.name)) continue;
    assert.match(row.name, /^[\u0600-\u06FF]/, `the Arabic phrase leads and the Latin token follows ("${row.id}" reads "${row.name}")`);
  }
  assert.match(list.groups[0] || '', /^[A-Za-z]/, `a group heading starts with its own name, not with the Arabic beside it ("${list.groups[0]}")`);
  assert.equal(list.inside, true, 'every tool row is inside the list own box');
  assert.equal(list.last.insideScroller, true, `the last tool row is reachable by scrolling (${list.last.name}, ${list.last.top}..${list.last.bottom})`);
  assert.ok(list.close && list.close.onScreen, `the way out is on screen at the end of the list (${list.close ? list.close.top + '..' + list.close.bottom : 'no close button'})`);
  assert.equal(list.navOnScreen, true, 'the seven tabs are still on screen at the end of the list');
  assert.equal(list.docScrollWidth <= list.viewport + 1, true, `the page does not scroll sideways (${list.docScrollWidth} <= ${list.viewport})`);
  await page.evaluate(() => { const m = document.querySelector('#toolspanel main'); if (m) m.scrollTop = 0; });
  await page.screenshot({ path: path.join(OUT, 'tools-list-ar-380.png') });
  report.push({ phase: 'tool-list-arabic', shot: path.join(OUT, 'tools-list-ar-380.png'), count: list.count, scroller: list.scroller, last: list.last, close: list.close, sample: Object.fromEntries(Object.keys(ROWS).map((id) => [id, (list.rows.find((r) => r.id === id) || {}).name])) });

  // 3) the same overlay in English: one path, so the two languages cannot drift apart.
  await page.evaluate(() => { try { localStorage.setItem('forge.ui.lang', 'en'); } catch (e) { /* default */ } });
  await page.evaluate(() => { Forge.toolPanel.mount(); });
  await page.waitForFunction(() => document.documentElement.getAttribute('lang') === 'en', { timeout: 5000 });
  const en = await page.evaluate(() => {
    const strip = (t) => String(t).replace(/[\u2066\u2069]/g, '').trim();
    const rows = [...document.querySelectorAll('#toolspanel main .tool')].map((r) => {
      const idSpan = r.querySelector('.nm span.s');
      return { name: strip(r.querySelector('.nm b').textContent), id: strip(idSpan ? idSpan.textContent : '').split(/\s+/)[0] };
    });
    return {
      title: document.querySelector('#toolspanel h2').textContent.trim(),
      button: document.getElementById('toolsbtn').firstChild.nodeValue.trim(),
      nav: [...document.querySelectorAll('#toolspanel nav button')].map((b) => b.textContent.trim()),
      heading: document.querySelector('#toolspanel main h3').textContent.trim(),
      how: document.querySelector('button[data-i18n-title="shell.how.title"]').getAttribute('title'),
      rows,
    };
  });
  assert.equal(en.title, 'Forge tools', 'en: the overlay is titled from the table');
  assert.equal(en.button, 'Tools', 'en: the button is named again in English');
  assert.deepEqual(en.nav, ['Computer', 'Approvals', 'Tools', 'Team', 'Files changed', 'Log', 'Settings'], 'en: the seven tabs are named in English');
  assert.equal(en.how, 'How it works', 'en: the "?" title follows the language');
  // The names follow the language too: the registry's own title in English, and no Arabic left in a row.
  assert.equal(en.rows.length, 83, `en: the tool list still draws every tool (${en.rows.length})`);
  assert.equal((en.rows.find((r) => r.id === 'cargo.build') || {}).name, 'cargo build', 'en: the tool is named by its registry title');
  assert.equal((en.rows.find((r) => r.id === 'github.repo') || {}).name, 'GitHub repo info', 'en: a multi-word title reads as the registry writes it');
  assert.deepEqual(en.rows.filter((r) => /[\u0600-\u06FF]/.test(r.name)).map((r) => r.name), [], 'en: no Arabic is left in the tool list');
  await page.screenshot({ path: path.join(OUT, 'tools-overlay-settings-en-380.png') });
  report.push({ phase: 'english', shot: path.join(OUT, 'tools-overlay-settings-en-380.png'), ...en });

  assert.equal(pageErrors.length, 0, `page errors: ${pageErrors.join(' | ')}`);
  const KNOWN_404 = ['/vendor/monaco/vs/loader.js', '/favicon.ico'];
  const unexpected404 = notFound.filter((u) => !KNOWN_404.includes(u));
  assert.deepEqual(unexpected404, [], 'unexpected 404s');
  assert.deepEqual(consoleErrors.filter((t) => !/Failed to load resource/.test(t)), [], 'console errors');
  assert.equal(external, 0, `external requests attempted: ${external}: ${externalUrls.join(', ')}`);
  await context.close();
  console.log(JSON.stringify({ status: 'PASS', width: WIDTH, serve: SERVE, loopback: [...new Set(loopback)], shots: report }, null, 1));
} catch (err) {
  console.error('TOOLS_OVERLAY_BROWSER: FAILED ->', err && err.message ? err.message : err);
  process.exitCode = 1;
} finally {
  if (browser) await browser.close().catch(() => {});
  if (srv) srv.server.close();
}
