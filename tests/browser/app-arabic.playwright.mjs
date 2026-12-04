#!/usr/bin/env node
// tests/browser/app-arabic.playwright.mjs
// The FULL app (index.html with the real style.css), Arabic UI, Arabic text in a project file. For the chat, Files and Settings tabs it
// asks the browser which platform fonts it really used for the Arabic text (CDP CSS.getPlatformFontsForNode) and writes a screenshot.
// What it can show: which font family drew the Arabic on THIS machine's image, and a picture of it. What it can NOT show: that it looks
// right on his machine, or Arabic joining (read the font names and the picture, not this script's verdict). Checks: the app's own stack is
// in effect (body font-family names an Arabic-capable face) and the Arabic runs were drawn by some font with a glyph count > 0.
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
if (chromium && !executablePath) { try { executablePath = chromium.executablePath(); } catch { /* none */ } }
const FORGE_CHANNEL = process.env.FORGE_BROWSER_CHANNEL || null;
if (!chromium || (!executablePath && !FORGE_CHANNEL)) { console.log('APP_ARABIC: PENDING (no browser)'); process.exit(2); }
const OUT = process.env.FORGE_SHOT_DIR || '/downloads';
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
const ENGINE = `${FORGE_CHANNEL || 'chromium'} ${browser.version()}`; console.log('BROWSER ' + ENGINE);
const context = await browser.newContext({ locale: 'ar-EG', viewport: { width: 1100, height: 700 } });
await context.addInitScript(() => { try { localStorage.setItem('forge.ui.lang', 'ar'); localStorage.setItem('forge.seen', '1'); } catch { /* none */ } });
const results = []; let failed = 0;
const check = (n, ok, d) => { results.push(`${ok ? 'PASS' : 'FAIL'} ${n}${d ? ' :: ' + d : ''}`); if (!ok) failed += 1; };
try {
  fs.mkdirSync(OUT, { recursive: true });
  const page = await context.newPage();
  await page.goto(origin + '/index.html', { timeout: 60000 });
  await page.waitForFunction('!!(window.Forge && Forge.state && Forge.state.getFiles)', null, { timeout: 30000 });
  await page.evaluate(() => {
    const f = Object.assign({}, Forge.state.getFiles() || {});
    f['index.html'] = '<!doctype html>\n<html lang="ar" dir="rtl">\n<body>\n<h1>مرحبًا بالعالم، هذه صفحة تجريبية</h1>\n<script>\n// تعليق بالعربية: يحسب مجموع الأسعار ثم يعرض النتيجة\nconst رسالة = "تم حفظ الخطوة في المكان الجديد";\nconsole.log(رسالة);\n</script>\n</body>\n</html>';
    if (typeof Forge.state.replaceFiles === 'function') Forge.state.replaceFiles(f);
    if (typeof window.renderFiles === 'function') window.renderFiles();
  });
  const cdp = await context.newCDPSession(page);
  await cdp.send('DOM.enable'); await cdp.send('CSS.enable');
  const AR = /[\u0600-\u06FF]/;
  const fontsFor = async (selector) => {
    const { root } = await cdp.send('DOM.getDocument', { depth: 0 });
    const q = await cdp.send('DOM.querySelectorAll', { nodeId: root.nodeId, selector });
    const used = new Map();
    for (const nodeId of q.nodeIds.slice(0, 60)) {
      try {
        const t = await cdp.send('DOM.getOuterHTML', { nodeId });
        if (!AR.test(t.outerHTML)) continue;
        const r = await cdp.send('CSS.getPlatformFontsForNode', { nodeId });
        for (const f of r.fonts) used.set(f.familyName, (used.get(f.familyName) || 0) + f.glyphCount);
      } catch { /* node gone */ }
    }
    return [...used.entries()].map(([n, g]) => `${n}:${g}`).join(', ');
  };
  const bodyFont = await page.evaluate(() => getComputedStyle(document.body).fontFamily);
  console.log('INFO body font-family (computed): ' + bodyFont);
  check('the real style.css is in effect: body names an Arabic-capable face', /Segoe UI|Tahoma|Noto (Sans|Naskh) Arabic|Geeza Pro/.test(bodyFont), bodyFont);
  for (const [tab, sel] of [['chat', 'body *'], ['code', '.monaco-editor .view-line, .monaco-editor .view-line span, #src'], ['set', 'body *']]) {
    await page.evaluate((t) => { const b = document.querySelector(`nav button[data-t=${t}]`); if (b) b.click(); }, tab);
    await new Promise((r) => setTimeout(r, 1500));
    const used = await fontsFor(sel);
    console.log(`INFO ${tab}: platform fonts that drew Arabic text: ${used || '(no Arabic text node found)'}`);
    await page.screenshot({ path: path.join(OUT, `app-${tab}-ar.png`) });
    check(`${tab}: the browser reports a font that drew Arabic text`, used.length > 0, used);
  }
  const file = await page.evaluate(() => Object.keys(Forge.state.getFiles() || {}).join(','));
  console.log('INFO project files: ' + file);
} catch (e) { check('probe ran to the end', false, String(e && e.stack || e).slice(0, 300)); }
await Promise.race([browser.close(), new Promise((r) => setTimeout(r, 5000))]); server.close();
for (const r of results) console.log(r);
console.log(`[${ENGINE}] APP_ARABIC: ${failed ? 'FAIL' : 'PASS'} (${results.length} checks)`);
process.exit(failed ? 1 : 0);
