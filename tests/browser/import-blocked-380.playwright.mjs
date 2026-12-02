#!/usr/bin/env node
// tests/browser/import-blocked-380.playwright.mjs
// The import gate as the app produces it: a store an import left in a state it could not undo is named on open, in the language
// on screen, with the way back (export, then their backup) in the words. Nothing in the page calls the shell: boot runs the gate
// before anything reads the store, and the boot's own call is what puts the banner up.
//
// The state planted here is the one the layer reports as rollback-unavailable: an unreadable commit record beside an unreadable
// staging envelope. That phrase must never appear in the page.
// Exits 2 when no browser is available.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { bannerFailures, bannerLine } from './banner-checks.mjs';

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
  console.log('IMPORT_BLOCKED_BROWSER: PENDING (no browser library or no chrome binary in this environment)');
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

const MIXED = JSON.stringify({ theme: 'dark', provider: 'local' });
const SEED = `(() => {
  try {
    localStorage.setItem('forge.cfg', ${JSON.stringify(MIXED)});
    localStorage.setItem('forge.import.staging.imp-z.forge.cfg', 'torn');
    localStorage.setItem('forge.import.commit', 'not json');
  } catch (e) { /* reported by the probe below */ }
})();`;

const AR = 'لم يكتمل استيراد المشروع';
const EN = 'the project import did not finish';
// The second condition: the commit record is readable and a staged copy is damaged, so the copy stopped part way. Same banner,
// different sentence, because to a user it is the same situation with a different fact in it.
const STAGED_SEED = `(() => {
  try {
    localStorage.setItem('forge.cfg', ${JSON.stringify(MIXED)});
    localStorage.setItem('forge.import.staging.imp-s.forge.cfg', 'torn');
    localStorage.setItem('forge.import.commit', JSON.stringify({ id: 'imp-s', at: 1, entries: [{ key: 'forge.cfg', stageKey: 'forge.import.staging.imp-s.forge.cfg', checksum: 'deadbeefdeadbeef' }] }));
  } catch (e) { /* reported */ }
})();`;
const FORCE_AR = `(() => { try { if (!localStorage.getItem('forge.ui.lang')) localStorage.setItem('forge.ui.lang', 'ar'); } catch (e) { /* the page reports it */ } })();`;
const report = [];
const fail = (m) => report.push(`FAIL: ${m}`);

async function readState(page) {
  return page.evaluate(() => {
    const n = document.getElementById('import-blocked');
    const line = n ? n.firstElementChild : null;   // the sentence changes with the condition, so it is read by position
    const hint = n ? n.querySelector('.hint') : null;
    const rect = n ? n.getBoundingClientRect() : null;
    const children = n ? Array.from(n.children).map((c) => { const r = c.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right }; }) : [];
    return {
      present: !!n,
      visible: n ? !n.hasAttribute('hidden') : null,
      text: line ? line.textContent.trim() : null,
      hint: hint ? hint.textContent.trim() : null,
      box: rect ? { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right } : null,
      children,
      scrollX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      occluded: (() => {
        if (!n || n.hasAttribute('hidden')) return false;
        const r = n.getBoundingClientRect();
        const el = document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2);
        return !(el && n.contains(el));
      })(),
      mixed: localStorage.getItem('forge.cfg'),
      commit: localStorage.getItem('forge.import.commit'),
      body: document.body.innerText,
    };
  });
}

function check(state, expected, lang, words) {
  const failures = bannerFailures(state, {
    id: 'import-blocked', lang, width: WIDTH, expectedText: expected,
    words, forbid: ['rollback-unavailable'],
  });
  if (state.mixed !== MIXED) failures.push(`import-blocked (${lang}): the gate wrote over the store: forge.cfg is now ${JSON.stringify(state.mixed)}`);
  if (state.commit !== 'not json') failures.push(`import-blocked (${lang}): the gate dropped the evidence it could not act on`);
  for (const f of failures) fail(f);
  if (failures.length === 0) report.push(bannerLine(state, { id: 'import-blocked', lang }));
}

let browser;
let srv;
try {
  srv = await serve(SERVE);
  browser = await chromium.launch({ headless: true, executablePath, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const context = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 2 });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e && e.message)));
  await page.addInitScript(FORCE_AR);
  await page.addInitScript(SEED);
  await page.goto(srv.origin + '/index.html', { waitUntil: 'load' });
  await page.waitForFunction(() => !!window.ForgePersistence || !!window.ForgePersistenceError, null, { timeout: 30000 });
  await page.evaluate(() => {
    const btns = Array.from(document.querySelectorAll('button'));
    const ok = btns.find((x) => (x.textContent || '').trim() === 'حسنًا') || btns.find((x) => (x.textContent || '').trim() === 'OK');
    if (ok) ok.click();
  });
  await page.waitForTimeout(200);
  check(await readState(page), AR, 'ar', ['صدّر', 'احتياطية']);
  if (!process.env.FORGE_NO_SHOTS) {
    await page.screenshot({ path: path.join(OUT, 'import-blocked-ar-380.png') });
    report.push(`shot: ${OUT}/import-blocked-ar-380.png`);
  }

  await page.evaluate(() => { try { localStorage.setItem('forge.ui.lang', 'en'); } catch (e) { /* reported */ } });
  await page.reload({ waitUntil: 'load' });
  await page.waitForFunction(() => !!window.ForgePersistence || !!window.ForgePersistenceError, null, { timeout: 30000 });
  await page.waitForTimeout(200);
  check(await readState(page), EN, 'en', ['export', 'backup']);
  if (!process.env.FORGE_NO_SHOTS) {
    await page.screenshot({ path: path.join(OUT, 'import-blocked-en-380.png') });
    report.push(`shot: ${OUT}/import-blocked-en-380.png`);
  }
  // The same app, a store in the other blocked condition: the copy stopped part way rather than a rollback that could not run.
  const stagedContext = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 2 });
  const stagedPage = await stagedContext.newPage();
  await stagedPage.addInitScript(FORCE_AR);
  await stagedPage.addInitScript(STAGED_SEED);
  await stagedPage.goto(srv.origin + '/index.html', { waitUntil: 'load' });
  await stagedPage.waitForFunction(() => !!window.ForgePersistence || !!window.ForgePersistenceError, null, { timeout: 30000 });
  await stagedPage.evaluate(() => {
    const btns = Array.from(document.querySelectorAll('button'));
    const ok = btns.find((x) => (x.textContent || '').trim() === 'حسنًا') || btns.find((x) => (x.textContent || '').trim() === 'OK');
    if (ok) ok.click();
  });
  await stagedPage.waitForTimeout(200);
  const stagedState = await readState(stagedPage);
  const stagedText = stagedState.text;
  if (!stagedState.visible) fail('staged (ar): the copy stopped part way and nothing is on screen');
  else if (stagedText === AR) fail('staged (ar): the banner uses the rollback sentence, which is a different fact');
  else if (!stagedState.hint || !['صدّر', 'احتياطية'].every((w) => stagedState.hint.includes(w))) fail(`staged (ar): the hint does not name the way back: ${JSON.stringify(stagedState.hint)}`);
  else report.push(`staged (ar): its own sentence and the same way back (${JSON.stringify(stagedText)})`);
  if (!process.env.FORGE_NO_SHOTS) {
    await stagedPage.screenshot({ path: path.join(OUT, 'import-staged-ar-380.png') });
    report.push(`shot: ${OUT}/import-staged-ar-380.png`);
  }
  await stagedContext.close();
  // The case nobody has run: localStorage itself throws before boot (a sandboxed or blocked store). The gate cannot ask the store
  // anything, so the page must still say something rather than swallow it.
  const throwingContext = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 2 });
  const throwingPage = await throwingContext.newPage();
  await throwingPage.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', { configurable: true, get() { throw new DOMException('storage is blocked for this page', 'SecurityError'); } });
  });
  await throwingPage.goto(srv.origin + '/index.html', { waitUntil: 'load' }).catch(() => {});
  await throwingPage.waitForTimeout(400);
  const swallowed = await throwingPage.evaluate(() => {
    const n = document.getElementById('import-blocked');
    return { visible: n ? !n.hasAttribute('hidden') : false, text: n && n.firstElementChild ? n.firstElementChild.textContent.trim() : null };
  }).catch((e) => ({ error: String(e && e.message) }));
  if (swallowed.error) fail(`throwing-storage: the page could not be read: ${swallowed.error}`);
  else if (!swallowed.visible) fail('throwing-storage: localStorage threw and the page said nothing at all');
  else if (!swallowed.text) fail('throwing-storage: the banner is up with no sentence in it');
  else report.push(`throwing-storage: the gate could not ask the store and the page still says ${JSON.stringify(swallowed.text)}`);
  await throwingContext.close();
  if (errors.length) fail(`page errors: ${errors.join(' | ')}`);
} finally {
  if (browser) await browser.close();
  if (srv) srv.server.close();
}

for (const line of report) console.log(line);
if (report.some((l) => l.startsWith('FAIL'))) { console.log('IMPORT_BLOCKED: RED'); process.exit(1); }
console.log('IMPORT_BLOCKED: PASS');
