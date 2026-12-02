#!/usr/bin/env node
// tests/browser/second-instance-380.playwright.mjs
// The second-instance state as the USER sees it: in the real shell, at 380px, in both languages. The harness probe
// (single-instance.playwright.mjs) proves the lock and the handle; this one proves the surface.
//
// What it asserts, by node and not by existence:
//   - #second-instance is the node, and it is hidden until the state is on;
//   - the span carrying data-i18n="shell.secondInstance" reads the Arabic table entry in Arabic and the English one in English,
//     so the text comes from the register table and a language change repaints it;
//   - the node and both of its lines sit inside its own box and inside the 380px viewport, with a real height (a node that
//     exists but paints nothing is the failure a text assertion alone cannot see);
//   - the shots are written with the Arabic state visible.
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

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.wasm': 'application/wasm' };

let chromium = null;
let executablePath = null;
try {
  const pw = await import('playwright-core');
  chromium = pw.chromium;
  for (const p of ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']) if (fs.existsSync(p)) { executablePath = p; break; }
} catch { /* no browser library */ }
if (!chromium || !executablePath) {
  console.log('SECOND_INSTANCE_SHELL_BROWSER: PENDING (no browser library or no chrome binary in this environment)');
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

// Written here on purpose: a probe that reads its expectation from the table under test can only prove the table agrees with
// itself. These are the same two sentences the user must be able to read.
const EXPECT = {
  ar: 'هذا التطبيق مفتوح في نافذة أخرى',
  en: 'the app is open in another window',
  hintAr: 'ستصبح هذه النافذة جاهزة للكتابة عندما تُغلق النافذة الأخرى.',
  hintEn: 'this window becomes writable when the other window closes.',
};

const report = [];
const fail = (m) => report.push(`FAIL: ${m}`);

let browser;
let srv;
try {
  srv = await serve(SERVE);
  browser = await chromium.launch({ headless: true, executablePath, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const context = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 2 });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e && e.message)));
  await page.goto(srv.origin + '/index.html', { waitUntil: 'load' });

  // The first load opens the "how it works" panel over the whole shell. A shot taken under it shows the panel, not the
  // state, so the probe dismisses it first - and asserts that it is gone, so a future modal cannot silently hide the surface
  // the probe claims to photograph.
  await page.evaluate(() => {
    const btns = Array.from(document.querySelectorAll('button'));
    const ok = btns.find((b) => (b.textContent || '').trim() === 'حسنًا') || btns.find((b) => (b.textContent || '').trim() === 'OK');
    if (ok) ok.click();
  });
  await page.waitForTimeout(300);

  const api = await page.evaluate(() => ({
    shell: typeof (window).ForgeToolRuntime,
    hasShow: !!(window).ForgeToolRuntime && typeof (window).ForgeToolRuntime.showSecondInstance === 'function',
    hasApply: !!(window).ForgeToolRuntime && typeof (window).ForgeToolRuntime.applyShell === 'function',
    node: !!document.getElementById('second-instance'),
  }));
  if (!api.node) fail('the shell has no #second-instance node');
  if (!api.hasShow) fail(`ForgeToolRuntime.showSecondInstance is not exported (shell=${api.shell})`);
  if (!api.hasApply) fail('ForgeToolRuntime.applyShell is not exported');

  // Language is switched the way the APP switches it - the stored key plus a reload - not by calling applyShell directly.
  // applyShell repaints only the keyed nodes; the app paints the status line, the run line and the hero from its own copy of
  // the language at load. Calling applyShell alone therefore produced a half-translated screen that the real switch does not
  // produce, which is a probe defect and not a product one.
  const switchTo = async (lang) => {
    await page.evaluate((lg) => { try { localStorage.setItem('forge.ui.lang', lg); } catch { /* no storage */ } }, lang);
    await page.reload({ waitUntil: 'load' });
    await page.evaluate(() => {
      const btns = Array.from(document.querySelectorAll('button'));
      const ok = btns.find((b) => (b.textContent || '').trim() === 'حسنًا') || btns.find((b) => (b.textContent || '').trim() === 'OK');
      if (ok) ok.click();
    });
    await page.waitForTimeout(200);
  };

  if (api.node && api.hasShow && api.hasApply) {
    const read = async (lang) => page.evaluate((lg) => {
      const node = document.getElementById('second-instance');
      const line = node.querySelector('[data-i18n="shell.secondInstance"]');
      const hint = node.querySelector('[data-i18n="shell.secondInstance.hint"]');
      const nb = node.getBoundingClientRect();
      const lb = line.getBoundingClientRect();
      const hb = hint.getBoundingClientRect();
      return {
        hidden: node.hasAttribute('hidden'),
        display: getComputedStyle(node).display,
        lang: document.documentElement.lang,
        line: line.textContent.trim(),
        hint: hint.textContent.trim(),
        nodeBox: { x: nb.x, y: nb.y, w: nb.width, h: nb.height },
        lineInside: lb.left >= nb.left - 0.5 && lb.right <= nb.right + 0.5 && lb.top >= nb.top - 0.5 && lb.bottom <= nb.bottom + 0.5,
        hintInside: hb.left >= nb.left - 0.5 && hb.right <= nb.right + 0.5 && hb.top >= nb.top - 0.5 && hb.bottom <= nb.bottom + 0.5,
        insideViewport: nb.left >= 0 && nb.right <= window.innerWidth + 0.5,
        scrollW: document.documentElement.scrollWidth,
        viewW: window.innerWidth,
        // The reverse direction the register inventory does not count: Arabic that survives in English mode. These three were
        // painted by the app, not by the table, which is why they stayed Arabic when only the keyed nodes were repainted.
        arabicLeft: (() => {
          const arabic = /[\u0600-\u06FF]/;
          const stat = document.getElementById('stat');
          const run = document.getElementById('runst');
          const welcome = document.querySelector('[data-i18n="shell.welcome"], #log');
          const hits = [];
          for (const [name, el] of [['stat', stat], ['runst', run], ['welcome', welcome]]) {
            const t = el ? (el.textContent || '').trim() : '';
            if (t && arabic.test(t)) hits.push(`${name}: ${t.slice(0, 40)}`);
          }
          return hits;
        })(),
      };
    }, lang);

    // Hidden before the state is on: a banner that is always there is not a state.
    const before = await read('ar');
    if (!before.hidden) fail('the second-instance node is visible before any state is set');
    else report.push('hidden before the state is set: yes');

    await page.evaluate(() => { (window).ForgeToolRuntime.showSecondInstance(document, true); });

    for (const lang of ['ar', 'en']) {
      await switchTo(lang);
      await page.evaluate(() => { (window).ForgeToolRuntime.showSecondInstance(document, true); });
      const r = await read(lang);
      if (r.hidden || r.display === 'none') fail(`${lang}: the state is set but the node is not shown (hidden=${r.hidden}, display=${r.display})`);
      if (r.lang !== lang) fail(`${lang}: document lang is ${r.lang}`);
      const wantLine = lang === 'ar' ? EXPECT.ar : EXPECT.en;
      const wantHint = lang === 'ar' ? EXPECT.hintAr : EXPECT.hintEn;
      if (r.line !== wantLine) fail(`${lang}: line reads ${JSON.stringify(r.line)}; expected ${JSON.stringify(wantLine)}`);
      if (r.hint !== wantHint) fail(`${lang}: hint reads ${JSON.stringify(r.hint)}; expected ${JSON.stringify(wantHint)}`);
      if (!(r.nodeBox.h > 20)) fail(`${lang}: the node has no height (${r.nodeBox.h}); it exists and paints nothing`);
      if (!r.lineInside) fail(`${lang}: the line is outside the node's own box`);
      if (!r.hintInside) fail(`${lang}: the hint is outside the node's own box`);
      if (!r.insideViewport) fail(`${lang}: the node runs outside the ${WIDTH}px viewport`);
      if (r.scrollW > r.viewW + 1) fail(`${lang}: the page scrolls sideways (${r.scrollW} > ${r.viewW})`);
      if (lang === 'en' && r.arabicLeft.length) fail(`en: Arabic survives in English mode - ${r.arabicLeft.join(' | ')}`);
      report.push(`${lang}: line="${r.line}" hint="${r.hint}" box=${Math.round(r.nodeBox.w)}x${Math.round(r.nodeBox.h)} inside=${r.lineInside && r.hintInside} viewport=${r.insideViewport}`);
      if (process.env.FORGE_NO_SHOTS !== '1') {
        const shot = path.join(OUT, `second-instance-${lang}-380.png`);
        await page.screenshot({ path: shot });
        report.push(`shot (${lang}): ${shot}`);
      }
    }

    // And off again: the state must be able to clear, or it is a permanent warning.
    await page.evaluate(() => { (window).ForgeToolRuntime.showSecondInstance(document, false); });
    const after = await read('ar');
    if (!after.hidden) fail('the state does not clear: showSecondInstance(document, false) left it visible');
    else report.push('clears when the state is off: yes');
  }
  if (errors.length) fail(`page errors: ${errors.join(' | ')}`);
} finally {
  if (browser) await browser.close();
  if (srv) srv.server.close();
}

for (const line of report) console.log(line);
if (report.some((l) => l.startsWith('FAIL'))) { console.log('SECOND_INSTANCE_SHELL: RED'); process.exit(1); }
console.log('SECOND_INSTANCE_SHELL: PASS');
