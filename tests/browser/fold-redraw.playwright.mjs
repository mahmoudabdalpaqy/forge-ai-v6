#!/usr/bin/env node
// tests/browser/fold-redraw.playwright.mjs
// The redraw flake, made deterministic. Mechanism (core/forge-tools-ui.js + packages/tool-runtime/panel.js): every Tools-panel
// redraw calls renderPanel, which replaceChildren()s the panel element - destroying #forge-fold-host - and mountFoldHost then
// appends a FRESH EMPTY host whose sentence only appears after the async launcher.view() resolves. So every redraw blanks the
// Steps panel for one storage round-trip; on a cold run that window is long enough to see (launcher-real flaked 1/4).
// This probe slows launcher.view() by 400ms (a slow read, not a change to the code under test), clicks the CURRENT preset
// button - the page's own redraw path - and inspects the host in the same task: the host must be the SAME element and must
// never be empty. Exits 2 without a browser.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.wasm': 'application/wasm', '.json': 'application/json', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.ttf': 'font/ttf', '.woff2': 'font/woff2' };
let chromium = null; let executablePath = null;
try {
  const pw = await import('playwright-core'); chromium = pw.chromium;
  for (const p of ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']) if (fs.existsSync(p)) { executablePath = p; break; }
} catch { /* none */ }
if (chromium && !executablePath) { try { executablePath = chromium.executablePath(); } catch { /* registry browser not installed */ } }
const FORGE_CHANNEL = process.env.FORGE_BROWSER_CHANNEL || null;
if (!chromium || (!executablePath && !FORGE_CHANNEL)) { console.log('FOLD_REDRAW: PENDING (no browser)'); process.exit(2); }

const server = http.createServer((req, res) => {
  const rel = decodeURIComponent((req.url || '/').split('?')[0]).replace(/^\/+/, '');
  const full = path.resolve(ROOT, rel === '' ? 'index.html' : rel);
  if (!full.startsWith(ROOT) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) { res.writeHead(404); res.end('no'); return; }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream' });
  fs.createReadStream(full).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch(FORGE_CHANNEL ? { channel: FORGE_CHANNEL, headless: true, args: ['--no-sandbox'] } : { executablePath, headless: true, args: ['--no-sandbox'] });
const context = await browser.newContext({ locale: 'ar-EG', viewport: { width: 1280, height: 800 } });
await context.addInitScript(() => { try { localStorage.setItem('forge.ui.lang', 'ar'); } catch { /* no storage */ } });
const results = []; let failed = 0;
const check = (name, ok, detail) => { results.push(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`); if (!ok) failed += 1; };

try {
  const page = await context.newPage();
  await page.goto(origin + '/index.html');
  await page.waitForFunction('!!window.ForgeStepsLauncher', null, { timeout: 30000 });
  await page.waitForFunction(() => {
    const host = document.getElementById('forge-fold-host');
    return !!(host && host.getAttribute('data-state') && host.getAttribute('data-state') !== 'none' && host.querySelector('.fold-sentence'));
  }, null, { timeout: 30000 });

  const res = await page.evaluate(async () => {
    const L = window.ForgeStepsLauncher;
    const host0 = document.getElementById('forge-fold-host');
    const kids0 = host0.childElementCount;
    const view0 = L.view.bind(L);
    L.view = () => new Promise((resolve) => setTimeout(() => { view0().then(resolve, resolve); }, 400));
    const btn = document.querySelector('button[data-preset][data-current]') || document.querySelector('button[data-preset]');
    if (!btn) return { noPreset: true };
    btn.click();
    const host1 = document.getElementById('forge-fold-host');
    return {
      kids0,
      same: host1 === host0,
      kids1: host1 ? host1.childElementCount : -1,
      state1: host1 ? host1.getAttribute('data-state') : null,
      sentence1: host1 && host1.querySelector('.fold-sentence') ? 'kept' : 'gone',
    };
  });
  check('the page draws a preset button (the redraw path this probe uses)', res.noPreset !== true, JSON.stringify(res));

  const look = await page.evaluate(() => {
    const panel = document.getElementById('forge-tools-panel');
    const host = document.getElementById('forge-fold-host');
    const s = host.querySelector('.fold-sentence');
    const cs = getComputedStyle(s);
    const hs = getComputedStyle(host);
    const rgb = (x) => { const m = x.match(/\d+/g); return m ? m.slice(0, 3).map(Number) : null; };
    const lum = (c) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
    const fg = rgb(cs.color); let bg = rgb(hs.backgroundColor); let el2 = host;
    while ((!bg || hs.backgroundColor === 'rgba(0, 0, 0, 0)' || (bg[3] === 0)) && el2.parentElement) { el2 = el2.parentElement; const c = getComputedStyle(el2).backgroundColor; const m = c.match(/\d+/g); if (m && m[3] !== '0') { bg = m.slice(0, 3).map(Number); break; } }
    const L1 = lum(fg) + 0.05; const L2 = lum(bg || [15, 17, 21]) + 0.05;
    return {
      first: panel && panel.firstElementChild === host,
      y: host.getBoundingClientRect().top,
      fg, bg, contrast: Math.round((Math.max(L1, L2) / Math.min(L1, L2)) * 100) / 100,
      fontSize: cs.fontSize,
    };
  });
  check('findable: the Steps panel is the FIRST thing in the Tools tab, not the bottom of a long page', look.first === true, `first=${look.first} y=${Math.round(look.y)}`);
  check('legible: the sentence contrast against its background is at least 4.5:1', look.contrast >= 4.5, `fg=${JSON.stringify(look.fg)} bg=${JSON.stringify(look.bg)} contrast=${look.contrast} size=${look.fontSize}`);
  check('a redraw keeps the SAME host element', res.same === true, `same=${res.same}`);
  check('the host is never blank during a redraw: the sentence stays while the view is re-read', res.kids1 > 0 && res.sentence1 === 'kept', `children ${res.kids0} -> ${res.kids1}, sentence ${res.sentence1}`);

  await page.waitForFunction(() => {
    const host = document.getElementById('forge-fold-host');
    return !!(host && host.getAttribute('data-state') && host.getAttribute('data-state') !== 'none' && host.querySelector('.fold-sentence'));
  }, null, { timeout: 30000 });
  const settled = await page.evaluate(() => {
    const host = document.getElementById('forge-fold-host');
    return { count: document.querySelectorAll('#forge-fold-host').length, sentence: host.querySelector('.fold-sentence').textContent.length > 0 };
  });
  check('after the redraw settles: exactly one fold host, with its sentence', settled.count === 1 && settled.sentence === true, JSON.stringify(settled));
} catch (e) {
  check('run without a thrown error', false, String(e && e.message).slice(0, 200));
}

console.log(results.join('\n'));
console.log(`FOLD_REDRAW: ${failed === 0 ? 'PASS' : 'FAIL'} (${results.length} checks)`);
await browser.close();
server.close();
process.exit(failed === 0 ? 0 : 1);
