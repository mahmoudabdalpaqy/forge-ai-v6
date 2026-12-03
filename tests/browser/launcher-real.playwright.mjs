#!/usr/bin/env node
// tests/browser/launcher-real.playwright.mjs
// The Steps launcher on the REAL page: the repo is served as-is and /index.html is driven in real Chrome. The old step store
// is seeded through the page's OWN ForgeSnapshots code; the page is then reloaded, and the launcher must appear through boot's
// own path (window.ForgeStepsLauncher, created by forge-persistence-boot.js - the probe never injects one). The sentence is
// read from the page DOM, not from the module, and the cost figure is checked against the seeded store's measured bytes.
// Exits 2 without a browser.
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
if (!chromium || (!executablePath && !FORGE_CHANNEL)) { console.log('LAUNCHER_REAL: PENDING (no browser)'); process.exit(2); }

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
  await context.addInitScript(() => { try { localStorage.setItem('forge.ui.lang', 'ar'); } catch { /* the default is Arabic anyway */ } });
const results = []; let failed = 0;
const check = (name, ok, detail) => { results.push(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`); if (!ok) failed += 1; };

try {
  const page = await context.newPage();
  await page.goto(origin + '/index.html');
  await page.waitForFunction('!!(window.Forge && window.ForgeSnapshots && window.ForgeV6Persistence)', null, { timeout: 30000 });

  // Seed the old step store through the page's own code, and measure its bytes exactly as the launcher's cost does.
  const measured = await page.evaluate(async () => {
    const S = window.ForgeSnapshots;
    const db = await S.openSnapshotDb();
    const store = S.createSnapshotStore({ db });
    const files = { 'note.txt': 'سطر عربي يتكرر ليملأ الخطوة بمحتوى حقيقي. '.repeat(400) };
    const steps = S.createPageSnapshots({ store, files: () => files, hist: () => [{ role: 'user', content: 'ابنِ صفحة' }], snaps: () => [], lang: () => 'ar', onChange: () => {} });
    await steps.begin();
    files['note.txt'] += 'تغيير الخطوة الأولى.';
    await steps.end();
    const enc = new TextEncoder();
    let bytes = 0;
    for (const s of ['blobs', 'snapshots', 'journal', 'meta']) bytes += enc.encode(JSON.stringify(await db.all(s))).length;
    db.close();
    return bytes;
  });
  check('seed: one step written through the page code', measured > 1000, `${measured} bytes in the old store`);

  // Reload WITHOUT the migration row (the real page today: no flow completes the project-copy migration yet). The panel must
  // tell the truth and draw NO start button: a button the fold's own precondition would refuse is a lie with a label.
  await page.goto(origin + '/index.html');
  await page.waitForFunction('!!window.ForgeStepsLauncher', null, { timeout: 30000 });
  await page.waitForFunction(() => {
    const host = document.getElementById('forge-fold-host');
    return !!(host && host.getAttribute('data-fold-panel') === 'on' && host.getAttribute('data-state') && host.getAttribute('data-state') !== 'none' && host.querySelector('.fold-sentence'));
  }, null, { timeout: 30000 });
  const unmigrated = await page.evaluate(() => {
    const panel = document.getElementById('forge-fold-host');
    return {
      sentence: panel.querySelector('.fold-sentence') ? panel.querySelector('.fold-sentence').textContent : null,
      start: !!panel.querySelector('button.fold-action[data-action="start"]'),
      anyButton: !!panel.querySelector('button.fold-action'),
      expected: window.ForgeToolRuntime.shellT('ar', 'shell.steps.state.1.unmigrated'),
    };
  });
  check('unmigrated: the sentence ON SCREEN says the steps are safe in the old place and keep saving there', unmigrated.sentence === unmigrated.expected, (unmigrated.sentence || '').slice(0, 80));
  check('unmigrated: NO start button (and no other action) is drawn without the migration fact', unmigrated.start === false && unmigrated.anyButton === false, `start=${unmigrated.start} any=${unmigrated.anyButton}`);

  // Seed the migration row exactly as the unit fixtures seed it, then reload: state 1 with its button.
  await page.evaluate(async () => {
    const t = window.ForgeV6Persistence.keyStoreTarget(window.ForgeKeyStore);
    await t.transaction((tx) => tx.put('meta', { key: 'migration', value: JSON.stringify({ state: 'complete' }) }));
    await t.flush();
  });
  // Reload: boot runs from scratch and must create the launcher itself.
  await page.goto(origin + '/index.html');
  await page.waitForFunction('!!window.ForgeStepsLauncher', null, { timeout: 30000 });
  check('boot: window.ForgeStepsLauncher exists (created by boot, never injected by the probe)', true);
  // The host element IS the panel root: mountFoldPanel marks it data-fold-panel itself.
  await page.waitForFunction(() => {
    const host = document.getElementById('forge-fold-host');
    return !!(host && host.getAttribute('data-fold-panel') === 'on' && host.getAttribute('data-state') && host.getAttribute('data-state') !== 'none' && host.querySelector('.fold-sentence'));
  }, null, { timeout: 30000 });

  const dom = await page.evaluate(() => {
    const panel = document.getElementById('forge-fold-host');
    const host = panel;
    const text = (cls) => { const el = panel.querySelector(cls); return el ? el.textContent : null; };
    const start = panel.querySelector('button.fold-action[data-action="start"]');
    return {
      state: panel.getAttribute('data-state'),
      sentence: text('.fold-sentence'),
      warning: text('.fold-warning'),
      cost: text('.fold-cost'),
      startLabel: start ? start.textContent : null,
      inRealPage: !!host.closest('body'),
      expectedSentence: window.ForgeToolRuntime.shellT('ar', 'shell.launcher.state1'),
      hostHtmlLen: host.innerHTML.length,
    };
  });
  check('panel: state 1 on a fresh profile with steps only in the old store', dom.state === '1', `data-state=${dom.state}`);
  check('panel: the sentence ON SCREEN is the Arabic state-1 sentence', dom.sentence === dom.expectedSentence, (dom.sentence || '').slice(0, 80));
  check('panel: the warning is on screen before any move', typeof dom.warning === 'string' && dom.warning.length > 20);
  check('panel: one start button with its Arabic label', !!dom.startLabel && dom.startLabel.length > 1, dom.startLabel || 'none');
  check('panel: the host is part of the real page', dom.inRealPage === true && dom.hostHtmlLen > 100);

  // The cost figure against the measured bytes: sizeText rounds UP megabytes and never shows 0.
  const expectedMB = Math.max(1, Math.ceil((measured * 1.31 * 4) / 1048576));
  const m = dom.cost && dom.cost.match(/\d+/);
  const shownMB = m ? Number(m[0]) : null;
  check(`panel: cost figure ${shownMB} MB covers the measured ${measured} bytes x 1.31 x 4 (= ${expectedMB} MB rounded up)`, shownMB === expectedMB, dom.cost || 'no cost line');

  // Open the app's own Tools tab, the way a person does: the panel lives in the t-tools section, hidden until then.
  // A real click first; if the headless layout leaves the nav button not actionable, the app's own handler is called directly.
  try { await page.click('#nav button[data-t="tools"]', { timeout: 5000 }); }
  catch { await page.evaluate(() => document.querySelector('#nav button[data-t="tools"]').click()); }
  await page.waitForFunction(() => { const t = document.getElementById('t-tools'); return !!t && getComputedStyle(t).display !== 'none'; }, null, { timeout: 10000 });
  await page.screenshot({ path: '/downloads/launcher-real-page-ar.png', fullPage: false });
  const host = await page.$('#forge-fold-host');
  if (host) await host.screenshot({ path: '/downloads/launcher-real-panel-ar.png' });
  check('artifacts: screenshots taken', fs.existsSync('/downloads/launcher-real-panel-ar.png'));
} catch (e) {
  check('run without a thrown error', false, String(e && e.message).slice(0, 200));
}

console.log(results.join('\n'));
console.log(`LAUNCHER_REAL: ${failed === 0 ? 'PASS' : 'FAIL'} (${results.length} checks)`);
await browser.close();
server.close();
process.exit(failed === 0 ? 0 : 1);
