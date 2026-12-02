#!/usr/bin/env node
// tests/browser/import-entry-380.playwright.mjs
// The import's entry point as a person meets it: a control in the Files tab, in the page's language, that opens a preview of what an
// older project would bring across - drawn from the same plan the run will use - and says in the same breath that the transfer
// itself is not enabled yet. Nothing in the browser's storage changes when it is used.
// Exits 2 when no browser is available.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { bannerFailures } from './banner-checks.mjs';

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
  console.log('IMPORT_ENTRY_BROWSER: PENDING (no browser library or no chrome binary in this environment)');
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

const SEED = `(() => {
  try {
    localStorage.setItem('forge.ui.lang', window.__probeLang || 'ar');
    localStorage.setItem('forge.seen', '1');
    localStorage.setItem('forge.cfg', JSON.stringify({ theme: 'dark' }));
    localStorage.setItem('forge.files', JSON.stringify({ 'src/a.js': 'console.log(1)' }));
    localStorage.setItem('forge.broken.one', '{not json');
  } catch (e) {}
})();`;

const report = [];
const fail = (m) => report.push(`FAIL: ${m}`);

async function readPanel(page) {
  return page.evaluate(() => {
    const entry = document.getElementById('import-entry');
    const panel = document.getElementById('import-panel');
    const body = document.getElementById('import-body');
    const close = document.getElementById('import-close');
    const rect = entry ? entry.getBoundingClientRect() : null;
    return {
      entryPresent: !!entry,
      entryText: entry ? entry.textContent.trim() : null,
      entryInFilesTab: !!(entry && entry.closest('#t-code')),
      panelOpen: !!(panel && panel.style.display !== 'none'),
      panelDir: panel ? panel.getAttribute('dir') : null,
      lines: body ? Array.from(body.children).map((c) => c.textContent.trim()) : [],
      titleText: (document.getElementById('import-title') || {}).textContent ? document.getElementById('import-title').textContent.trim() : null,
      closeText: close ? close.textContent.trim() : null,
      tickChecked: !!(document.getElementById('import-backup') || {}).checked,
      tickDisabled: !!(document.getElementById('import-backup') || {}).disabled,
      tickText: (() => { const t = document.querySelector('label.import-tick span'); return t ? t.textContent.trim() : null; })(),
      startDisabled: !!(document.getElementById('import-start') || {}).disabled,
      startText: (document.getElementById('import-start') || {}).textContent ? document.getElementById('import-start').textContent.trim() : null,
      exportText: (document.getElementById('import-export') || {}).textContent ? document.getElementById('import-export').textContent.trim() : null,
      status: (document.getElementById('import-status') || {}).textContent ? document.getElementById('import-status').textContent.trim() : null,
      marker: localStorage.getItem('forge.import.done'),
      storage: (() => { const o = {}; for (let i = 0; i < localStorage.length; i += 1) { const k = localStorage.key(i); if (k !== 'forge.files') o[k] = localStorage.getItem(k); } return JSON.stringify(o); })(),
      bodyText: panel ? panel.innerText : '',
      scrollX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      cfg: localStorage.getItem('forge.cfg'),
    };
  });
}

let browser;
let srv;
try {
  srv = await serve(SERVE);
  browser = await chromium.launch({ headless: true, executablePath, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  // The seeded project carries 5 items and leaves 13 behind, so the counts below are the ones a person actually sees: 5 takes the
  // Arabic plural (عناصر), 13 the singular accusative (عنصرًا), and 0 takes no numeral at all.
  for (const [lang, expect] of [
    ['ar', { entry: 'استيراد مشروع من نسخة أقدم', title: 'ما الذي سيُستورد من المشروع الأقدم', only: 'معاينة فقط',
      tick: 'معي نسخة من المشروع', needBackup: 'احفظ نسخة من المشروع أولًا، ثم يمكنك التحقق من الاستيراد.', backupTaken: 'حُفظت النسخة على جهازك. يمكنك الآن التحقق من الاستيراد.', ready: 'جاهز للتحقق، ولا يتغيّر شيء في مشروعك.',
      done: 'تم الاستيراد. سيفتح مشروعك من النسخة الجديدة في المرة القادمة.', stale: 'تغيّر المشروع منذ المعاينة. خُذ معاينة جديدة.', counts: ['سيُستورد 5 عناصر', 'لن يبقى أي عنصر خارج الاستيراد', '13 عنصرًا غير موجود في هذا المتصفح'] }],
    ['en', { entry: 'Preview a project from an older version', title: 'What will move from the older project', only: 'preview only',
      tick: 'I have a copy of my project', needBackup: 'Save a copy of the project first, then you can check the import.', backupTaken: 'The copy is saved on your device. You can check the import now.', ready: 'Ready to check, and nothing in your project changes.',
      done: 'The import is done. Your project will open from the new copy next time.', stale: 'The project changed since the preview. Take a new preview.', counts: ['5 items will move', 'No items will be left out', '13 items are not in this browser'] }],
  ]) {
    const context = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 2 });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e && e.message)));
    await page.addInitScript(`window.__probeLang = ${JSON.stringify(lang)};`);
    await page.addInitScript(SEED);
    await page.goto(srv.origin + '/index.html', { waitUntil: 'load' });
    await page.waitForFunction(() => !!document.getElementById('import-entry'), null, { timeout: 30000 }).catch(() => {});
    await page.waitForTimeout(200);
    const before = await readPanel(page);
    if (!before.entryPresent) { fail(`${lang}: there is no import control in the page`); await context.close(); continue; }
    if (!before.entryInFilesTab) fail(`${lang}: the control is not in the Files tab`);
    if (before.entryText !== expect.entry) fail(`${lang}: the control reads ${JSON.stringify(before.entryText)}, expected ${JSON.stringify(expect.entry)}`);
    if (before.panelOpen) fail(`${lang}: the panel is open before anyone asked for it`);
    await page.evaluate(() => { const b = document.getElementById('import-entry'); if (b) b.click(); });
    await page.waitForTimeout(250);
    const after = await readPanel(page);
    if (!after.panelOpen) fail(`${lang}: the control was pressed and no preview appeared`);
    if (after.panelDir !== (lang === 'ar' ? 'rtl' : 'ltr')) fail(`${lang}: the panel direction is ${JSON.stringify(after.panelDir)}`);
    const all = after.lines.join(' | ');
    if (after.titleText !== expect.title) fail(`${lang}: the panel title reads ${JSON.stringify(after.titleText)}, expected ${JSON.stringify(expect.title)}`);
    // Number agreement and one word for the concept: the three count lines are compared whole, not by a fragment, so a form that
    // only fits a different count, or a second word for the same idea, fails here.
    for (let i = 0; i < expect.counts.length; i += 1) {
      if (after.lines[i] !== expect.counts[i]) fail(`${lang}: preview line ${i + 1} reads ${JSON.stringify(after.lines[i])}, expected ${JSON.stringify(expect.counts[i])}`);
    }
    if (!all.includes(expect.only)) fail(`${lang}: the preview does not say the transfer is not enabled: ${JSON.stringify(all)}`);
    if (lang === 'en') {
      for (const [what, text] of [['control', after.entryText], ['title', after.titleText], ['close', after.closeText]]) {
        if (!text || text[0] !== text[0].toUpperCase()) fail(`en: the ${what} starts lowercase: ${JSON.stringify(text)}`);
      }
    }
    if (after.scrollX > 0) fail(`${lang}: the page scrolls sideways by ${after.scrollX}px`);
    // The way back comes before the button that could need it: a tick that has to be set, and the export control beside it.
    if (!after.exportText) fail(`${lang}: there is no export control beside the backup tick`);
    if (after.tickText !== expect.tick) fail(`${lang}: the backup tick reads ${JSON.stringify(after.tickText)}, expected ${JSON.stringify(expect.tick)}`);
    if (!after.startText) fail(`${lang}: there is no start control in the panel`);
    if (after.tickChecked) fail(`${lang}: the backup tick is already set before anyone set it`);
    if (!after.tickDisabled) fail(`${lang}: the tick can be set by hand, before any copy exists`);
    if (!after.startDisabled) fail(`${lang}: the start control can be pressed before a copy has been confirmed`);
    if (after.status !== expect.needBackup) fail(`${lang}: with no backup confirmed the panel says ${JSON.stringify(after.status)}, expected ${JSON.stringify(expect.needBackup)}`);
    // The backup must cover what the plan carries, so the file is read back and the carried keys are looked for in it.
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 8000 }).catch(() => null),
      page.evaluate(() => { const b = document.getElementById('import-export'); if (b) b.click(); }),
    ]);
    if (!download) fail(`${lang}: the backup control produced no file`);
    else {
      const file = await download.path().catch(() => null);
      const text = file ? fs.readFileSync(file, 'utf8') : '';
      let parsed = null;
      try { parsed = JSON.parse(text); } catch { fail(`${lang}: the backup file is not JSON`); }
      if (parsed) {
        const backed = Object.keys(parsed.keys || {});
        for (const key of ['forge.cfg', 'forge.files']) if (!backed.includes(key)) fail(`${lang}: the backup does not contain ${key}, which the plan carries`);
        if (!parsed.checksums || !parsed.checksums['forge.files']) fail(`${lang}: the backup carries no checksums, so it cannot be compared with a plan`);
      }
    }
    const ticked = await readPanel(page);
    if (ticked.startDisabled) fail(`${lang}: the start control stays disabled after the copy is confirmed`);
    if (ticked.status !== expect.backupTaken) fail(`${lang}: after the backup the panel says ${JSON.stringify(ticked.status)}, expected ${JSON.stringify(expect.backupTaken)}`);
    const beforePress = ticked.storage;
    await page.evaluate(() => { const b = document.getElementById('import-start'); if (b) b.click(); });
    await page.waitForFunction(() => { const s = document.getElementById('import-status'); return s && s.textContent.trim() && s.textContent.trim() !== 'جارٍ الاستيراد...' && s.textContent.trim() !== 'Importing...'; }, null, { timeout: 15000 }).catch(() => {});
    const checked = await readPanel(page);
    if (checked.status !== expect.done) fail(`${lang}: pressing the check says ${JSON.stringify(checked.status)}, expected ${JSON.stringify(expect.done)}`);
    if (!checked.marker) fail(`${lang}: the import finished and left no marker, so nothing would ever read from the store`);
    // The raw side is untouched apart from the marker the run writes: nothing is deleted by an import.
    const withoutMarker = (json) => { try { const o = JSON.parse(json); delete o['forge.import.done']; return JSON.stringify(o); } catch { return json; } };
    if (withoutMarker(checked.storage) !== withoutMarker(beforePress)) fail(`${lang}: the import changed the raw side beyond its marker`);
    // The branch a person sees when everything is in order, kept as its own shot: the refusal shot below shows the same card with a
    // red line, and one picture of the two states is what a reader needs to tell a working check from a failing one.
    if (!process.env.FORGE_NO_SHOTS) await page.screenshot({ path: path.join(OUT, `import-entry-ready-${lang}-380.png`) });
    // The source changes under the preview: the check must refuse rather than report a plan that is no longer true.
    await page.evaluate(() => { localStorage.setItem('forge.files', JSON.stringify({ 'src/b.js': 'console.log(2)' })); });
    // A refusal after an import needs a fresh confirmation, so the tick and the control are opened again for this press.
    await page.evaluate(() => { const t = document.getElementById('import-backup'); if (t) { t.disabled = false; t.checked = true; t.dispatchEvent(new Event('change')); } });
    await page.evaluate(() => { const b = document.getElementById('import-start'); if (b) b.click(); });
    await page.waitForTimeout(400);
    const stale = await readPanel(page);
    if (stale.status !== expect.stale) fail(`${lang}: after the source changed the panel says ${JSON.stringify(stale.status)}, expected ${JSON.stringify(expect.stale)}`);
    // The screen has to agree with the state it is in: after a refusal the confirmation is gone and the control is closed again.
    if (stale.tickChecked || !stale.tickDisabled) fail(`${lang}: after a refusal the old copy still counts as a backup`);
    if (!stale.startDisabled) fail(`${lang}: after a refusal the check can be pressed against the plan that was just refused`);
    if (withoutMarker(stale.storage) !== withoutMarker(checked.storage)) fail(`${lang}: refusing a stale plan still wrote to storage`);
    if (after.cfg !== stale.cfg) fail(`${lang}: the stale check changed the project in storage`);
    if (after.cfg !== before.cfg) fail(`${lang}: opening the preview changed the project in storage`);
    for (const f of bannerFailures({ present: true, visible: after.panelOpen, text: after.lines[0] || '', hint: after.lines[after.lines.length - 1] || '', box: await page.evaluate(() => { const c = document.getElementById('import-card'); if (!c) return null; const r = c.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right }; }), children: await page.evaluate(() => Array.from(document.querySelectorAll('#import-body .import-row')).map((c) => { const r = c.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right }; })), scrollX: after.scrollX }, { id: 'import-preview', lang, width: WIDTH, expectedText: after.lines[0] || '', forbid: ['planImport', 'forge.import.commit', 'undefined'] })) fail(f);
    report.push(`${lang}: control "${after.entryText}" in the Files tab, preview opened, ${after.lines.length} lines, nothing written to storage`);
    if (!process.env.FORGE_NO_SHOTS) {
      await page.screenshot({ path: path.join(OUT, `import-entry-${lang}-380.png`) });
      report.push(`shot: ${OUT}/import-entry-${lang}-380.png`);
      report.push(`shot: ${OUT}/import-entry-ready-${lang}-380.png`);
    }
    if (errors.length) fail(`${lang}: page errors: ${errors.join(' | ')}`);
    await context.close();
  }
} finally {
  if (browser) await browser.close();
  if (srv) srv.server.close();
}

for (const line of report) console.log(line);
if (report.some((l) => l.startsWith('FAIL'))) { console.log('IMPORT_ENTRY: RED'); process.exit(1); }
console.log('IMPORT_ENTRY: PASS');
