#!/usr/bin/env node
// Register inventory: every string a user can SEE at 380 that is still Latin, walked surface by surface in the real browser.
//
// Why a browser and not a grep: a grep finds literals, including the ones behind a closed panel, the ones a table already
// translates and the ones that are a tool id. The question this answers is what a person reading the phone actually meets, in
// Arabic, on each surface they can reach. So it loads the built page, seeds the states that need state (a conversation, an
// error, every overlay tab), and reads the visible text nodes.
//
// It classifies each Latin line three ways and says which is which, because the answer is only useful if the Latin that must
// STAY Latin is separated from the Latin that should be Fusha:
//   identifier - every Latin token is a proper noun (Forge, Brains, Factory, a product, a language), or carries a dot, a
//                slash, an underscore, a digit, or is a short all-caps token. These stay as they are.
//   prose      - at least one token is an ordinary English word. These are the ones a register pass has to take.
// A line can be both (a name plus an id); it is counted as prose then, because a person reads the words.
//
// The REVERSE direction is counted too, because it is the same defect mirrored and the Latin count cannot see it: in English
// mode, Arabic that is still on the screen. It happens when a string is painted by script from a copy of the language taken at
// load instead of from the table, so the surface is half-translated in the other direction. Counted per surface, with the lines
// named, so the next one is a number and not a surprise in a screenshot.
//
// Usage: node scripts/register-inventory.mjs [--out FILE] [--json]
// Exit 2 when there is no browser: a check that cannot run is reported, never folded into a pass.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const DIST = path.join(ROOT, 'dist');
const SERVE = fs.existsSync(path.join(DIST, 'index.html')) ? DIST : ROOT;
const WIDTH = 380;
const HEIGHT = 800;
const args = process.argv.slice(2);
const outFile = args.includes('--out') ? args[args.indexOf('--out') + 1] : '';
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf' };

let chromium = null;
let executablePath = null;
try {
  const pw = await import('playwright-core');
  chromium = pw.chromium;
  for (const p of ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']) if (fs.existsSync(p)) { executablePath = p; break; }
} catch { /* no browser library */ }
if (!chromium || !executablePath) {
  console.log('REGISTER_INVENTORY: PENDING (no browser library or no chrome binary in this environment)');
  process.exit(2);
}

/** Kept in Latin on purpose: the user's own names for his own ideas, and the products and languages a person reads as names. */
const PROPER = new Set(['Forge', 'Brains', 'Factory', 'Architect', 'Build', 'Discuss', 'Plan', 'Gemini', 'Groq', 'OpenRouter', 'Ollama', 'LM', 'Studio', 'Wandbox', 'Tailscale', 'Monaco', 'Python', 'JavaScript', 'TypeScript', 'HTML', 'CSS', 'SQL', 'Rust', 'Go', 'C', 'C++', 'C#', 'FastAPI', 'Cerebras', 'Mistral', 'GitHub', 'NVIDIA', 'NIM', 'Cloudflare', 'Workers', 'AI', 'SambaNova', 'OpenAI', 'Openverse', 'Crossref', 'Stack', 'Overflow', 'Hacker', 'News', 'npm', 'PyPI', 'Wikipedia', 'Open-Meteo', 'USD', 'API', 'JSON', 'URL', 'V5', 'V6', 'P3', 'P8', 'Ctrl', 'Shift', 'Alt', 'MIT', 'Apache', 'BSD', 'Spec', 'Godot', 'GDScript', 'CMake', 'clang', 'gcc', 'g++', 'dotnet', 'cargo', 'git', 'godot', 'ffmpeg', 'ripgrep', 'Base64', 'Markdown', 'Prettier', 'Node', 'Windows', 'Android', 'iOS', 'chrome', 'Chromium', 'helper', 'forge']);

/** A token that reads as an identifier, a path, a version or a short acronym: it is not an English word to translate. */
function identifierish(tok) {
  if (PROPER.has(tok)) return true;
  if (/[./_#@=:]/.test(tok)) return true;
  if (/\d/.test(tok)) return true;
  if (/^[A-Z]{2,5}$/.test(tok)) return true;
  return false;
}

/** Every visible Latin-script line under the given roots, with the element that owns it. */
function scanFn(rootSel) {
  function scanOne(root, out) {
    const it = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
    let n;
    while ((n = it.nextNode())) {
      const t = (n.nodeValue || '').replace(/\s+/g, ' ').trim();
      if (!t || !/[A-Za-z]/.test(t)) continue;
      const el = n.parentElement;
      if (!el) continue;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) continue;
      let where = el.id ? '#' + el.id : '';
      for (let p = el; p && !where; p = p.parentElement) {
        if (p.id) where = '#' + p.id;
        else if (p.dataset && p.dataset.t) where = 'nav:' + p.dataset.t;
        else if (p.className && typeof p.className === 'string' && /^(card|msg|chip|row|btn|panel)\b/.test(p.className)) where = '.' + p.className.split(' ')[0];
      }
      out.push({ text: t, tag: el.tagName.toLowerCase(), where });
    }
    for (const el of root.querySelectorAll('[placeholder],[title],[aria-label]')) {
      if (getComputedStyle(el).display === 'none') continue;
      for (const a of ['placeholder', 'title', 'aria-label']) {
        const v = el.getAttribute(a);
        if (v && /[A-Za-z]/.test(v)) out.push({ text: v.replace(/\s+/g, ' ').trim(), tag: el.tagName.toLowerCase(), attr: a, where: el.id ? '#' + el.id : '' });
      }
    }
  }
  const sels = Array.isArray(rootSel) ? rootSel : [rootSel];
  const roots = sels.flatMap((s) => (s === 'body' ? [document.body] : [...document.querySelectorAll(s)]));
  if (!roots.length) return [{ text: 'ROOT MISSING ' + sels.join(','), tag: 'x', where: '' }];
  const out = [];
  for (const root of roots) scanOne(root, out);
  return out;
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

const srv = await serve(SERVE);
const browser = await chromium.launch({ headless: true, executablePath, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const context = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT } });
const page = await context.newPage();
await page.route('**/*', (route) => {
  const url = route.request().url();
  if (url.startsWith(srv.origin) || url.startsWith('data:') || url.startsWith('blob:')) return route.continue();
  return route.abort();
});
await page.addInitScript(() => {
  try {
    localStorage.setItem('forge.ui.lang', 'ar');
    localStorage.setItem('forge.seen', '1');
    localStorage.setItem('forge.tools', 'on');
    localStorage.setItem('forge.agent', 'on');
  } catch { /* defaults */ }
});
await page.goto(srv.origin + '/', { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(900);

const surfaces = [];
async function capture(name, rootSel, fn) {
  try {
    if (fn) await fn();
    await page.waitForTimeout(350);
    const items = await page.evaluate(scanFn, rootSel);
    surfaces.push({ surface: name, items });
  } catch (e) {
    surfaces.push({ surface: name, error: String(e).slice(0, 200), items: [] });
  }
}

await capture('chat: header, nav, status line, composer', ['#app > header', '#stat', '#nav', '#bar']);
await capture('chat: empty state', '#log');
const seedErr = await page.evaluate(() => {
  try {
    hist.push({ role: 'user', content: 'اعمل لي صفحة هبوط لمقهى' });
    hist.push({ role: 'assistant', content: 'حسنًا، سأبني صفحة هبوط بسيطة.\n```file:index.html\n<!doctype html><h1>hi</h1>\n```\n```file:style.css\nbody{color:red}\n```' });
    redraw();
    return null;
  } catch (e) { return String(e); }
});
await capture('chat: message bubbles and file cards', '#log');
await page.evaluate(() => { const i = document.getElementById('inp'); i.value = 'اعمل لي لعبة'; i.dispatchEvent(new Event('input', { bubbles: true })); });
await capture('chat: error state (no provider configured)', '#log', async () => {
  await page.evaluate(() => document.getElementById('send').click());
  await page.waitForTimeout(1200);
});
for (const t of ['prev', 'code', 'brains', 'factory', 'skills', 'plan', 'set']) {
  await capture('tab: ' + t, '.tab.on', async () => { await page.evaluate((tt) => document.querySelector(`nav button[data-t=${tt}]`).click(), t); });
}
await page.evaluate(() => document.querySelector('nav button[data-t=chat]').click());
await capture('panel: how it works ("?")', '#howcard', async () => {
  await page.locator('button[data-i18n-title="shell.how.title"]').click();
  await page.waitForSelector('#how', { state: 'visible' });
});
await page.evaluate(() => { const x = document.getElementById('howx'); if (x) x.click(); });
for (const tab of ['connect', 'approvals', 'tools', 'team', 'changes', 'log', 'settings']) {
  await capture('overlay: ' + tab, '#toolspanel', async () => {
    await page.evaluate((t) => { if (window.Forge && Forge.toolsUI) Forge.toolsUI.open(t); }, tab);
    await page.waitForTimeout(300);
  });
}
// The three state banners. Revealed through the shell so this scan can read their register; what puts each of them up in the app
// is proven by its own probe (second-instance-boot, storage-too-small, flush-failed), not here.
await capture('banner: second instance, storage too small, flush failed', ['#second-instance', '#storage-too-small', '#flush-failed'], async () => {
  await page.evaluate(() => {
    const R = window.ForgeToolRuntime;
    R.showSecondInstance(document, true);
    R.showStorageTooSmall(document, true);
    R.showFlushFailed(document, true);
  });
});
await page.evaluate(() => {
  const R = window.ForgeToolRuntime;
  R.showSecondInstance(document, false);
  R.showStorageTooSmall(document, false);
  R.showFlushFailed(document, false);
});
await capture('overlay: settings with its details open', '#toolspanel', async () => {
  await page.evaluate(() => { document.querySelectorAll('#toolspanel details').forEach((d) => { d.open = true; }); });
});

// --- the reverse direction: Arabic in English mode ---------------------------------------------------------------
/** Every visible Arabic-script line under the given roots. */
function scanArabicFn(rootSel) {
  const arabic = /[\u0600-\u06FF]/;
  const sels = Array.isArray(rootSel) ? rootSel : [rootSel];
  const roots = sels.flatMap((s) => (s === 'body' ? [document.body] : [...document.querySelectorAll(s)]));
  const out = [];
  for (const root of roots) {
    if (!root) continue;
    const it = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
    let n;
    while ((n = it.nextNode())) {
      const t = (n.nodeValue || '').replace(/\s+/g, ' ').trim();
      if (!t || !arabic.test(t)) continue;
      const el = n.parentElement;
      if (!el) continue;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) continue;
      let where = el.id ? '#' + el.id : '';
      for (let p = el; p && !where; p = p.parentElement) {
        if (p.id) where = '#' + p.id;
        else if (p.dataset && p.dataset.t) where = 'nav:' + p.dataset.t;
      }
      out.push({ text: t.slice(0, 120), tag: el.tagName.toLowerCase(), where });
    }
  }
  return out;
}

const reverse = [];
const enContext = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT } });
const enPage = await enContext.newPage();
await enPage.route('**/*', (route) => {
  const url = route.request().url();
  if (url.startsWith(srv.origin) || url.startsWith('data:') || url.startsWith('blob:')) return route.continue();
  return route.abort();
});
await enPage.addInitScript(() => {
  try {
    localStorage.setItem('forge.ui.lang', 'en');
    localStorage.setItem('forge.seen', '1');
    localStorage.setItem('forge.tools', 'on');
    localStorage.setItem('forge.agent', 'on');
  } catch { /* defaults */ }
});
await enPage.goto(srv.origin + '/', { waitUntil: 'domcontentloaded' });
await enPage.waitForTimeout(900);
async function captureEn(name, rootSel) {
  try {
    await enPage.waitForTimeout(250);
    const items = await enPage.evaluate(scanArabicFn, rootSel);
    reverse.push({ surface: name, arabicLines: items.length, lines: items.map((i) => `${i.where || i.tag}: ${i.text}`).slice(0, 6) });
  } catch (e) {
    reverse.push({ surface: name, error: String(e).slice(0, 160), arabicLines: 0, lines: [] });
  }
}
await captureEn('en: header, nav, status line, composer', ['#app > header', '#stat', '#nav', '#bar']);
await captureEn('en: chat log', '#log');
for (const t of ['prev', 'code', 'brains', 'factory', 'skills', 'plan', 'set']) {
  await enPage.evaluate((tt) => document.querySelector(`nav button[data-t=${tt}]`).click(), t);
  await captureEn('en: tab ' + t, '.tab.on');
}
await enPage.evaluate(() => document.querySelector('nav button[data-t=chat]').click());
await captureEn('en: how it works', '#howcard').catch(() => {});
await enPage.evaluate(() => {
  const R = window.ForgeToolRuntime;
  R.showSecondInstance(document, true);
  R.showStorageTooSmall(document, true);
  R.showFlushFailed(document, true);
});
await captureEn('en: the three state banners', ['#second-instance', '#storage-too-small', '#flush-failed']);
await enContext.close();

const reverseTotal = reverse.reduce((n, r) => n + (r.arabicLines || 0), 0);

const report = surfaces.map((s) => {
  const latin = s.items.length;
  let prose = 0;
  let identifier = 0;
  const proseLines = [];
  for (const item of s.items) {
    const tokens = item.text.split(/[^A-Za-z0-9_+#./@:-]+/).filter((t) => t && /[A-Za-z]/.test(t));
    const ordinary = tokens.filter((t) => !identifierish(t));
    if (ordinary.length) { prose += 1; proseLines.push(item.text); } else identifier += 1;
  }
  return { surface: s.surface, latinLines: latin, prose, identifierOnly: identifier, error: s.error || null, proseLines };
});

const summary = { width: WIDTH, height: HEIGHT, lang: 'ar', seedError: seedErr, total: { latinLines: 0, prose: 0 }, surfaces: report, reverse: { lang: 'en', total: reverseTotal, surfaces: reverse } };
for (const r of report) { summary.total.latinLines += r.latinLines; summary.total.prose += r.prose; }

if (outFile) fs.writeFileSync(outFile, JSON.stringify(summary, null, 1));
if (args.includes('--json')) {
  console.log(JSON.stringify(summary, null, 1));
} else {
  console.log(`register inventory at ${WIDTH}x${HEIGHT} in Arabic: ${summary.total.latinLines} Latin lines, ${summary.total.prose} of them prose that should read in Fusha`);
  for (const r of report) console.log(`${String(r.prose).padStart(4)} / ${String(r.latinLines).padStart(4)}  ${r.surface}${r.error ? '  [ERROR ' + r.error + ']' : ''}`);
  console.log(`\nreverse direction, English mode: ${reverseTotal} Arabic lines still on screen`);
  for (const r of reverse) console.log(`${String(r.arabicLines || 0).padStart(4)}  ${r.surface}${r.error ? '  [ERROR ' + r.error + ']' : ''}${r.lines && r.lines.length ? '  ' + r.lines[0] : ''}`);
}
await browser.close();
srv.server.close();
