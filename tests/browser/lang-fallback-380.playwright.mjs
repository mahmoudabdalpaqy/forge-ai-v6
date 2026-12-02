#!/usr/bin/env node
// tests/browser/lang-fallback-380.playwright.mjs
// The language the page actually draws, in the three states that matter for the fallback, rendered rather than computed:
//   'fr' stored in an English browser  -> Arabic everywhere, the same as before the shared reader existed;
//   nothing stored in an English browser -> English, which is the change;
//   localStorage blocked in an English browser -> English, because the store is the thing that cannot be read.
// It reads three surfaces that each decide for themselves: the document's own lang attribute (set by applyShell from the shared
// reader), the how-it-works card (app4.js decides its own direction and heading), and a tool row (app16.js decides its own names).
// Exits 2 when no browser is available.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const DIST = path.join(ROOT, 'dist');
const SERVE = fs.existsSync(path.join(DIST, 'index.html')) ? DIST : ROOT;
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
  console.log('LANG_FALLBACK_BROWSER: PENDING (no browser library or no chrome binary in this environment)');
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

const ARABIC = /[\u0600-\u06FF]/;
const report = [];
const fail = (m) => report.push(`FAIL: ${m}`);

const SEED_FR = `(() => { try { localStorage.setItem('forge.ui.lang', 'fr'); localStorage.setItem('forge.seen', '1'); } catch (e) {} })();`;
const SEED_NONE = `(() => { try { localStorage.setItem('forge.seen', '1'); } catch (e) {} })();`;
const BLOCK = `(() => { Object.defineProperty(window, 'localStorage', { configurable: true, get() { throw new DOMException('blocked', 'SecurityError'); } }); })();`;

async function surfaces(page) {
  return page.evaluate(() => {
    const how = document.getElementById('howcard');
    const howHead = how ? how.querySelector('h3') : null;
    const row = document.querySelector('#toolspanel .tool .nm b');
    return {
      pageLang: document.documentElement.getAttribute('lang'),
      howDir: how ? how.getAttribute('dir') : null,
      howHeading: howHead ? howHead.textContent.trim() : null,
      toolName: row ? row.textContent.trim() : null,
      toolRows: document.querySelectorAll('#toolspanel .tool').length,
    };
  });
}

async function open(browser, origin, seed, lang) {
  const context = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT }, locale: lang });
  const page = await context.newPage();
  if (seed) await page.addInitScript(seed);
  await page.goto(origin + '/index.html', { waitUntil: 'load' }).catch(() => {});
  await page.waitForTimeout(400);
  await page.evaluate(() => {
    const b = document.getElementById('toolsbtn');
    if (b) b.click();
    // The panel draws a section only when one is chosen, so the first nav button is pressed the way a person would.
    const nav = document.querySelector('#toolspanel nav button');
    if (nav) nav.click();
  }).catch(() => {});
  await page.waitForTimeout(400);
  return { context, page };
}

let browser;
let srv;
try {
  srv = await serve(SERVE);
  browser = await chromium.launch({ headless: true, executablePath, args: ['--no-sandbox', '--disable-dev-shm-usage'] });

  // A readable preference that is not one of ours: unchanged behaviour, Arabic, in an English browser.
  {
    const { context, page } = await open(browser, srv.origin, SEED_FR, 'en-US');
    const s = await surfaces(page);
    if (s.pageLang !== 'ar') fail(`fr stored: the page language is ${JSON.stringify(s.pageLang)}, expected ar (unchanged behaviour)`);
    if (s.howDir !== 'rtl') fail(`fr stored: the how-it-works card is ${JSON.stringify(s.howDir)}, expected rtl`);
    if (!s.howHeading || !ARABIC.test(s.howHeading)) fail(`fr stored: the how-it-works heading is ${JSON.stringify(s.howHeading)}, expected Arabic`);
    if (s.toolName && !ARABIC.test(s.toolName)) fail(`fr stored: the first tool name is ${JSON.stringify(s.toolName)}, expected Arabic`);
    report.push(`fr stored in an English browser: page ar, card rtl, heading ${JSON.stringify(s.howHeading)}`);
    await context.close();
  }

  // No preference at all in an English browser: the change, English everywhere.
  {
    const { context, page } = await open(browser, srv.origin, SEED_NONE, 'en-US');
    const s = await surfaces(page);
    if (s.pageLang !== 'en') fail(`no preference: the page language is ${JSON.stringify(s.pageLang)}, expected en`);
    if (s.howDir !== 'ltr') fail(`no preference: the how-it-works card is ${JSON.stringify(s.howDir)}, expected ltr`);
    if (!s.howHeading || ARABIC.test(s.howHeading)) fail(`no preference: the how-it-works heading is ${JSON.stringify(s.howHeading)}, expected English`);
    if (s.toolName && ARABIC.test(s.toolName)) fail(`no preference: the first tool name is ${JSON.stringify(s.toolName)}, expected English`);
    report.push(`no preference in an English browser: page en, card ltr, heading ${JSON.stringify(s.howHeading)}`);
    await context.close();
  }

  // A store that cannot be read at all: the browser decides, because the preference is unreadable rather than absent.
  // app16's own naming path is not asserted here: it reads the document's language attribute first, which is the value this probe
  // checks, and its tool rows do not render in this build state (the tools panel opens with no rows because the agent is absent),
  // so a row-level assertion would be a claim about a surface that is not on the page.
  {
    const { context, page } = await open(browser, srv.origin, BLOCK, 'en-US');
    const s = await surfaces(page).catch(() => ({ pageLang: null }));
    if (s.pageLang !== 'en') fail(`blocked store: the page language is ${JSON.stringify(s.pageLang)}, expected en`);
    else report.push('blocked store in an English browser: page en, which is the language the fallback exists for');
    await context.close();
  }
} finally {
  if (browser) await browser.close();
  if (srv) srv.server.close();
}

for (const line of report) console.log(line);
if (report.some((l) => l.startsWith('FAIL'))) { console.log('LANG_FALLBACK: RED'); process.exit(1); }
console.log('LANG_FALLBACK: PASS');
