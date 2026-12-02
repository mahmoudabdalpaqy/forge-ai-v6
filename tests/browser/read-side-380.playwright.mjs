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
  console.log('READ_SIDE_BROWSER: PENDING (no browser library or no chrome binary in this environment)');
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

const SEED = (switchValue, marker) => `(() => {
  try {
    localStorage.setItem('forge.ui.lang', window.__probeLang || 'ar');
    localStorage.setItem('forge.seen', '1');
    localStorage.setItem('forge.cfg', JSON.stringify({ theme: 'dark' }));
    localStorage.setItem('forge.files', JSON.stringify({ 'src/a.js': 'console.log(1)' }));
    ${switchValue ? `localStorage.setItem('forge.v6.readSide', ${JSON.stringify(switchValue)});` : ''}
    ${marker ? `localStorage.setItem('forge.import.done', ${JSON.stringify(JSON.stringify(marker))});` : ''}
  } catch (e) {}
})();`;

const report = [];
const fail = (m) => report.push(`FAIL: ${m}`);

async function readSettings(page) {
  return page.evaluate(() => {
    const box = document.getElementById('read-side');
    const toggle = document.getElementById('read-side-switch');
    const line = document.getElementById('read-side-line');
    const title = box ? box.querySelector('.read-side-title') : null;
    return {
      present: !!box,
      inSettingsTab: !!(box && box.closest('#t-set')),
      title: title ? title.textContent.trim() : null,
      checked: toggle ? !!toggle.checked : null,
      line: line ? line.textContent.trim() : null,
      side: (window.ForgeReadSide || {}).side || null,
      reason: (window.ForgeReadSide || {}).reason || null,
      visible: (() => { const r = box ? box.getBoundingClientRect() : null; return !!(r && r.height > 0 && r.width > 0); })(),
      scrollX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  });
}

const CASES = [
  { lang: 'ar', switchValue: null, marker: null, title: 'من أين يُقرأ مشروعك', line: 'مشروعك يُقرأ من النسخة القديمة.', reason: 'switch-off', checked: false, shot: 'read-side' },
  { lang: 'en', switchValue: null, marker: null, title: 'Where your project is read from', line: 'Your project is read from the old copy.', reason: 'switch-off', checked: false, shot: 'read-side' },
  { lang: 'ar', switchValue: 'new', marker: null, title: 'من أين يُقرأ مشروعك', line: 'مشروعك يُقرأ من النسخة القديمة.', reason: 'no-marker', checked: true, shot: 'read-side-on' },
  { lang: 'en', switchValue: 'new', marker: null, title: 'Where your project is read from', line: 'Your project is read from the old copy.', reason: 'no-marker', checked: true, shot: 'read-side-on' },
];

let browser;
let srv;
try {
  srv = await serve(SERVE);
  browser = await chromium.launch({ headless: true, executablePath, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  for (const c of CASES) {
    const context = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 2 });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e && e.message)));
    await page.addInitScript(`window.__probeLang = ${JSON.stringify(c.lang)};`);
    await page.addInitScript(SEED(c.switchValue, c.marker));
    await page.goto(srv.origin + '/index.html', { waitUntil: 'load' });
    await page.waitForFunction(() => !!document.getElementById('setbox'), null, { timeout: 8000 }).catch(() => {});
    // Settings is a tab, not the screen the app opens on: without this the block exists in the DOM and nobody ever sees it, which is
    // exactly what a screenshot of the chat screen proved.
    await page.evaluate(() => { const b = document.querySelector('#nav button[data-t="set"]'); if (b) b.click(); });
    await page.waitForTimeout(400);
    const seen = await readSettings(page);
    // It ships with the materialise, not before: with nothing able to change where the project is read from, the switch contradicts
    // its own line, and a person reads that as broken. Until then the block must not be on the screen at all.
    if (seen.present) fail(`${c.lang}: the read-side block is on the screen before the switch can change anything`);
    report.push(`${c.lang}: no read-side block before the switch can act`);
    if (errors.length) fail(`${c.lang}: page errors: ${errors.join(' | ')}`);
    await context.close();
    continue;
    if (!seen.inSettingsTab) fail(`${c.lang}: the block is not in the Settings tab`);
    if (!seen.visible) fail(`${c.lang}: the block is in the page but not on the screen when Settings is open`);
    if (seen.title !== c.title) fail(`${c.lang}: the title reads ${JSON.stringify(seen.title)}, expected ${JSON.stringify(c.title)}`);
    if (seen.line !== c.line) fail(`${c.lang}: the line reads ${JSON.stringify(seen.line)}, expected ${JSON.stringify(c.line)}`);
    if (seen.checked !== c.checked) fail(`${c.lang}: the switch reads ${JSON.stringify(seen.checked)}, expected ${JSON.stringify(c.checked)}`);
    if (seen.side !== 'localStorage') fail(`${c.lang}: the decision came out as ${JSON.stringify(seen.side)} with reason ${JSON.stringify(seen.reason)}`);
    if (seen.reason !== c.reason) fail(`${c.lang}: the reason reads ${JSON.stringify(seen.reason)}, expected ${JSON.stringify(c.reason)}`);
    if (seen.scrollX > 0) fail(`${c.lang}: the page scrolls sideways by ${seen.scrollX}px`);
    // The block sits below the provider list on a long Settings page, so the shot is taken with it in the viewport: a picture of the
    // top of the page proves nothing about a line nobody scrolled to.
    await page.evaluate(() => { const b = document.getElementById('read-side'); if (b) { b.scrollIntoView({ block: 'center' }); window.scrollBy(0, 140); } });
    await page.waitForTimeout(200);
    const inView = await page.evaluate(() => {
      const b = document.getElementById('read-side');
      if (!b) return false;
      const r = b.getBoundingClientRect();
      return r.top >= 0 && r.bottom <= window.innerHeight + 1;
    });
    if (!inView) fail(`${c.lang}: the block cannot be brought into the viewport`);
    if (!process.env.FORGE_NO_SHOTS) await page.screenshot({ path: path.join(OUT, `${c.shot}-${c.lang}-380.png`) });
    report.push(`${c.lang}: switch ${c.checked ? 'on' : 'off'} -> ${JSON.stringify(seen.line)} (${seen.reason})`);
    if (errors.length) fail(`${c.lang}: page errors: ${errors.join(' | ')}`);
    await context.close();
  }
} finally {
  if (browser) await browser.close();
  if (srv) srv.server.close();
}

for (const line of report) console.log(line);
if (report.some((l) => l.startsWith('FAIL'))) { console.log('READ_SIDE: RED'); process.exit(1); }
console.log('READ_SIDE: PASS');
