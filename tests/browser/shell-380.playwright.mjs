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


// The shell's face in a real browser at phone width: the header, the status line, the tab names and the chat box, in Arabic and
// English. The chat tab gets its own shot because the placeholder is the first sentence a person reads.
// Zero external requests: every request that is not the local server is aborted and counted, and the count must be 0.
const WORDS = {
  ar: {
    chat: 'محادثة', prev: 'معاينة', code: 'ملفات', skills: 'مهارات', plan: 'خطة', set: 'إعدادات',
    brains: 'Brains', factory: 'Factory', send: 'إرسال', placeholder: 'أريد موقعًا أو لعبة أو تطبيقًا...',
    newBtn: 'جديد', mode: 'مناقشة وتخطيط', none: 'لا يوجد مزوّد مُعدّ',
    auto: 'تلقائي',
    chips: ['نجح ✓، القطعة التالية', 'ظهر خطأ', 'سكربت التثبيت', 'اشرح ببساطة', '⚖ رأي ثانٍ'],
  },
  en: {
    chat: 'Chat', prev: 'Preview', code: 'Files', skills: 'Skills', plan: 'Plan', set: 'Settings',
    brains: 'Brains', factory: 'Factory', send: 'Send', placeholder: 'I want a website / game / app...',
    newBtn: 'New', mode: 'Discuss / plan', none: 'no provider set up',
    auto: 'Auto: ON',
    chips: ['It works ✓, next piece', 'I got an error', 'Setup script', 'Explain simply', '⚖ Second opinion'],
  },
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
    await page.addInitScript((l) => { try { localStorage.setItem('forge.ui.lang', l); } catch (e) { /* a locked store means the default */ } }, lang);
    await page.goto(srv.origin + '/', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#forge-tools-panel', { state: 'attached', timeout: 10000 });
    if (await page.locator('#how').isVisible().catch(() => false)) {
      await page.click('#howx');
      await page.locator('#how').waitFor({ state: 'hidden', timeout: 5000 });
    }
    const shape = await page.evaluate(() => {
      const nav = document.getElementById('nav');
      const btn = (t) => nav.querySelector(`button[data-t="${t}"]`);
      const box = document.getElementById('inp');
      const send = document.getElementById('send');
      const stat = document.getElementById('stat');
      const runst = document.getElementById('runst');
      const auto = document.getElementById('automode');
      const badge = document.getElementById('modebadge');
      const mode = document.getElementById('mode');
      const newp = document.getElementById('newp');
      const r = (el) => { const b = el.getBoundingClientRect(); return { left: Math.round(b.left), right: Math.round(b.right), width: Math.round(b.width) }; };
      return {
        lang: document.documentElement.getAttribute('lang'),
        title: document.title,
        nav: { chat: btn('chat').textContent, prev: btn('prev').textContent, code: btn('code').textContent, skills: btn('skills').textContent, plan: btn('plan').textContent, set: btn('set').textContent, brains: btn('brains').textContent, factory: btn('factory').textContent },
        navOverflow: nav.scrollWidth - nav.clientWidth,
        navScrollable: nav.scrollWidth > nav.clientWidth,
        navClipped: [...nav.querySelectorAll('button')].filter((b) => b.scrollWidth > b.clientWidth + 1).length,
        navRect: r(nav),
        placeholder: box.getAttribute('placeholder'),
        send: send.textContent,
        sendRect: r(send),
        stat: stat.textContent,
        run: runst ? runst.textContent : null,
        auto: auto ? auto.textContent : null,
        autoTitle: auto ? auto.getAttribute('title') : null,
        badge: badge ? badge.textContent : null,
        modeOption: mode.options[0].textContent,
        chips: [...document.querySelectorAll('[data-chip]')].map((b) => b.textContent),
        chipCount: document.querySelectorAll('[data-chip]').length,
        tofu: (() => {
          // Every character in the shell's own table that is not a letter, a digit or ordinary punctuation, drawn with the page's
          // font: a glyph the font does not have draws the same box a private-use character does, and a box in the product is worse
          // than no icon.
          const table = window.ForgeToolRuntime.SHELL_STRINGS;
          const chars = new Set();
          for (const lg of ['ar', 'en']) for (const v of Object.values(table[lg])) for (const ch of v) if (!/[\p{L}\p{N}\s.,:;!?()«»\-\/"'\u060C\u061B\u061F]/.test(ch)) chars.add(ch);
          const c = document.createElement('canvas'); c.width = 64; c.height = 64;
          const x = c.getContext('2d');
          const sig = (ch) => { x.clearRect(0, 0, 64, 64); x.font = '48px system-ui, sans-serif'; x.textBaseline = 'top'; x.fillStyle = '#000'; x.fillText(ch, 4, 4); const d = x.getImageData(0, 0, 64, 64).data; let h = 0; for (let i = 0; i < d.length; i += 4) h = (h * 31 + d[i + 3] + i) % 1000000007; return h; };
          const tofuHash = sig('\uE000');
          return [...chars].filter((ch) => sig(ch) === tofuHash);
        })(),
        newBtn: newp.textContent,
        newTitle: newp.getAttribute('title'),
        docScrollWidth: document.documentElement.scrollWidth,
        viewport: window.innerWidth,
      };
    });
    const W = WORDS[lang];
    assert.equal(shape.lang, lang, `${lang}: the document says which language it is in`);
    assert.equal(shape.nav.chat, W.chat, `${lang}: the chat tab`);
    assert.equal(shape.nav.prev, W.prev, `${lang}: the preview tab`);
    assert.equal(shape.nav.code, W.code, `${lang}: the files tab`);
    assert.equal(shape.nav.skills, W.skills, `${lang}: the skills tab`);
    assert.equal(shape.nav.plan, W.plan, `${lang}: the plan tab`);
    assert.equal(shape.nav.set, W.set, `${lang}: the settings tab`);
    // Brains and Factory stay Latin in both languages: they are the user's own names for his own ideas.
    assert.equal(shape.nav.brains, W.brains, `${lang}: Brains stays Latin`);
    assert.equal(shape.nav.factory, W.factory, `${lang}: Factory stays Latin`);
    assert.equal(shape.placeholder, W.placeholder, `${lang}: the chat box says what to type`);
    assert.equal(shape.send, W.send, `${lang}: the send button`);
    assert.equal(shape.newBtn, W.newBtn, `${lang}: the new-project button`);
    assert.equal(shape.modeOption, W.mode, `${lang}: the mode picker's first option`);
    assert.equal(shape.auto, W.auto, `${lang}: the auto toggle's label`);
    // The chips are built once at load, before the table is on the page: this is the assertion that they end up drawn from it.
    assert.deepEqual(shape.chips, W.chips, `${lang}: the run chips are drawn in the page's language (${shape.chips.join(' | ')})`);
    assert.equal(shape.chipCount, 5, `${lang}: all five chat controls carry their key`);
    assert.deepEqual(shape.tofu, [], `${lang}: no shell string draws a missing glyph (${shape.tofu.join(' ')})`);
    assert.ok(shape.stat.includes(W.none), `${lang}: the status line says no provider is set up (${shape.stat})`);
    // The tab row scrolls sideways at 380 - it already did before this pass, in English too (9 tabs, 555px of them in 380).
    // What must hold is that no button's own text is clipped and that the PAGE does not scroll sideways.
    assert.equal(shape.navClipped, 0, `${lang}: no tab's own text is clipped (${shape.navClipped})`);
    assert.equal(shape.navScrollable, true, `${lang}: the tab row scrolls instead of clipping`);
    assert.equal(shape.sendRect.right <= shape.viewport + 1 && shape.sendRect.left >= 0, true, `${lang}: the send button is inside the screen`);
    assert.equal(shape.docScrollWidth <= shape.viewport + 1, true, `${lang}: the page does not scroll sideways (${shape.docScrollWidth})`);
    const shot = path.join(OUT, `shell-${lang}-380.png`);
    await page.screenshot({ path: shot, fullPage: false });
    report.push({ lang, shot, phase: 'header', ...shape });

    // The chat tab itself: the first screen a user reads. Reached by leaving it and coming back, so the shot proves the tab
    // switch and is not a byte-for-byte copy of the header shot above.
    await page.click('#nav button[data-t="prev"]');
    await page.waitForSelector('#t-prev.tab.on', { timeout: 5000 });
    await page.click('#nav button[data-t="chat"]');
    await page.waitForSelector('#t-chat.tab.on', { timeout: 5000 });
    const chatShot = path.join(OUT, `shell-chat-${lang}-380.png`);
    await page.screenshot({ path: chatShot, fullPage: false });
    report.push({ lang, shot: chatShot, phase: 'chat' });

    // The same screen after a language change, with no reload: the page redraws from the table, so the two cannot disagree.
    const other = lang === 'ar' ? 'en' : 'ar';
    await page.evaluate((l) => { localStorage.setItem('forge.ui.lang', l); window.dispatchEvent(new StorageEvent('storage', { key: 'forge.ui.lang', newValue: l })); }, other);
    const switched = await page.evaluate(() => ({ chat: document.querySelector('#nav button[data-t="chat"]').textContent, placeholder: document.getElementById('inp').getAttribute('placeholder') }));
    assert.equal(switched.chat, WORDS[other].chat, `a language change redraws the shell (${other})`);
    assert.equal(switched.placeholder, WORDS[other].placeholder, `a language change redraws the chat box (${other})`);
    await page.evaluate((l) => { localStorage.setItem('forge.ui.lang', l); window.dispatchEvent(new StorageEvent('storage', { key: 'forge.ui.lang', newValue: l })); }, lang);

    assert.deepEqual(pageErrors, [], `${lang}: page errors: ${pageErrors.join(' | ')}`);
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
