#!/usr/bin/env node
// tests/browser/launcher-hb.playwright.mjs
// The heartbeat defect the reviewer found, on the REAL page: a window WITHOUT navigator.locks (an older browser) reloaded
// after another window completed the move read state 7 "the steps are in the new place" while the switch still held the
// SEALED old store - every step was refused behind the page's own failure sentence and nothing on screen said so. Adopting
// the store a completed move already chose is a read of that move, not a move, so the heartbeat window adopts it at open.
// One context: the init script removes navigator.locks only when localStorage probe.hb is set, so the move itself runs with
// a real lock and the reload lands in a heartbeat window. Exits 2 without a browser.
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
if (!chromium || (!executablePath && !FORGE_CHANNEL)) { console.log('LAUNCHER_HB: PENDING (no browser)'); process.exit(2); }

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
await context.addInitScript(() => {
  try {
    localStorage.setItem('forge.ui.lang', 'ar');
    if (localStorage.getItem('probe.hb') === '1') Object.defineProperty(Navigator.prototype, 'locks', { get() { return undefined; }, configurable: true });
  } catch { /* no storage */ }
});
const results = []; let failed = 0;
const check = (name, ok, detail) => { results.push(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`); if (!ok) failed += 1; };

try {
  const page = await context.newPage();
  await page.goto(origin + '/index.html');
  await page.waitForFunction('!!(window.Forge && window.ForgeSnapshots && window.ForgeV6Persistence && window.ForgeKeyStore && window.ForgeKeyStore.available === true)', null, { timeout: 30000 });
  await page.evaluate(async () => {
    const t = window.ForgeV6Persistence.keyStoreTarget(window.ForgeKeyStore);
    await t.transaction((tx) => tx.put('meta', { key: 'migration', value: JSON.stringify({ state: 'complete' }) }));
    await t.flush();
    const S = window.ForgeSnapshots;
    const db = await S.openSnapshotDb();
    const store = S.createSnapshotStore({ db });
    const files = { 'note.txt': 'سطر عربي يتكرر ليملأ الخطوة بمحتوى حقيقي. '.repeat(400) };
    const steps = S.createPageSnapshots({ store, files: () => files, hist: () => [{ role: 'user', content: 'x' }], snaps: () => [], lang: () => 'ar', onChange: () => {} });
    await steps.begin(); files['note.txt'] += 'تغيير.'; await steps.end(); db.close();
  });
  await page.goto(origin + '/index.html');
  await page.waitForFunction('!!window.ForgeStepsLauncher', null, { timeout: 30000 });
  const moved = await page.evaluate(async () => { const r = await window.ForgeStepsLauncher.act('start'); return { ok: r.ok, state: r.view && r.view.state }; });
  check('move completes in the window that HAS navigator.locks', moved.ok === true && moved.state === 7, JSON.stringify(moved));

  // The other browser: no navigator.locks from this load on.
  await page.evaluate(() => { localStorage.setItem('probe.hb', '1'); });
  await page.goto(origin + '/index.html');
  await page.waitForFunction('!!window.ForgeStepsLauncher', null, { timeout: 30000 });
  const hb = await page.evaluate(async () => {
    const L = window.ForgeStepsLauncher;
    const deadline = Date.now() + 15000;
    let which = L.store();
    while (which !== 'new' && Date.now() < deadline) { await new Promise((r) => setTimeout(r, 200)); which = L.store(); }
    const v = await L.view();
    return { which, viewStore: v.store, state: v.state, locks: typeof navigator.locks };
  });
  check('heartbeat window: navigator.locks is really gone', hb.locks === 'undefined', hb.locks);
  check('heartbeat window: the switch adopts the NEW store the finished move chose', hb.which === 'new', `which=${hb.which} view.store=${hb.viewStore} state=${hb.state}`);
  check('heartbeat window: the screen and the switch agree', hb.viewStore === 'new', `view.store=${hb.viewStore} state=${hb.state}`);

  await page.waitForFunction('!!(window.Forge && window.Forge.snapshots && window.Forge.snapshots.ready && window.Forge.snapshots.ready())', null, { timeout: 30000 });
  await page.evaluate(async () => {
    const F = window.Forge;
    F.state.snaps.push(JSON.parse(JSON.stringify(F.state.getFiles() || {})));
    const next = Object.assign({}, F.state.getFiles() || {});
    next['probe-hb.txt'] = 'خطوة من نافذة بلا أقفال ' + Date.now();
    F.state.replaceFiles(next);
  });
  let landed = null;
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    landed = await page.evaluate(async () => {
      const t = window.ForgeV6Persistence.keyStoreTarget(window.ForgeKeyStore);
      const row = await t.get('meta', 'steps:first-after-move');
      if (!row) return null;
      const snaps = await t.all('snapshots');
      let stepId = null;
      try { stepId = JSON.parse(row.value).stepId; } catch { stepId = null; }
      return { stepId, hasStep: !!stepId && snaps.some((r) => (r.key || r.id || r.step_id) === stepId), count: snaps.length };
    });
    if (landed) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  check('heartbeat window: a step saved through the app path lands in the key store', !!landed && landed.hasStep === true, landed ? JSON.stringify(landed) : 'the step never reached the new store');
} catch (e) {
  check('run without a thrown error', false, String(e && e.message).slice(0, 200));
}

console.log(results.join('\n'));
console.log(`LAUNCHER_HB: ${failed === 0 ? 'PASS' : 'FAIL'} (${results.length} checks)`);
await browser.close();
server.close();
process.exit(failed === 0 ? 0 : 1);
