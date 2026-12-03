#!/usr/bin/env node
// tests/browser/launcher-reload.playwright.mjs
// The blocker the reviewer found, on the REAL page: after a completed move AND a reload, the screen said the steps were in the
// new place while the switch still held the SEALED OLD store, so every later step was refused and nothing said so. This probe
// drives the repo's own /index.html in real Chrome through three fold outcomes, each followed by a reload, and demands the
// switch and the screen agree and a step saved through the app's OWN path (snaps.push + replaceFiles, which watchSteps turns
// into begin/end) lands in the store the screen names - read back through keyStoreTarget(ForgeKeyStore) for the new store and
// through the old database itself for the old one, never through launcher.db, because launcher.db is the thing under test.
// Each flow gets its own origin, so no storage is shared. Exits 2 without a browser.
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
if (!chromium || (!executablePath && !FORGE_CHANNEL)) { console.log('LAUNCHER_RELOAD: PENDING (no browser)'); process.exit(2); }

const serve = async () => {
  const server = http.createServer((req, res) => {
    const rel = decodeURIComponent((req.url || '/').split('?')[0]).replace(/^\/+/, '');
    const full = path.resolve(ROOT, rel === '' ? 'index.html' : rel);
    if (!full.startsWith(ROOT) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) { res.writeHead(404); res.end('no'); return; }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream' });
    fs.createReadStream(full).pipe(res);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { server, origin: `http://127.0.0.1:${server.address().port}` };
};

const browser = await chromium.launch(FORGE_CHANNEL ? { channel: FORGE_CHANNEL, headless: true, args: ['--no-sandbox'] } : { executablePath, headless: true, args: ['--no-sandbox'] });
const results = []; let failed = 0;
const check = (name, ok, detail) => { results.push(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`); if (!ok) failed += 1; };

const newPage = async (origin) => {
  const context = await browser.newContext({ locale: 'ar-EG', viewport: { width: 1280, height: 800 } });
  // forge.seen=1 keeps the welcome modal from covering the panel's buttons (the probe clicks them, as a person would).
  await context.addInitScript(() => { try { localStorage.setItem('forge.ui.lang', 'ar'); localStorage.setItem('forge.seen', '1'); } catch { /* default is Arabic */ } });
  const page = await context.newPage();
  return { context, page };
};

// One step in the old store, through the page's OWN ForgeSnapshots code; plus the migration row the fold needs as a
// precondition, seeded exactly as the unit fixtures seed it because no page code writes it yet (the copy piece is not wired).
const seed = async (page, origin) => {
  await page.goto(origin + '/index.html');
  await page.waitForFunction('!!(window.Forge && window.ForgeSnapshots && window.ForgeV6Persistence)', null, { timeout: 30000 });
  await page.waitForFunction('!!(window.ForgeKeyStore && window.ForgeKeyStore.available === true)', null, { timeout: 30000 });
  return page.evaluate(async () => {
    const t = window.ForgeV6Persistence.keyStoreTarget(window.ForgeKeyStore);
    await t.transaction((tx) => tx.put('meta', { key: 'migration', value: JSON.stringify({ state: 'complete' }) }));
    await t.flush();
    const S = window.ForgeSnapshots;
    const db = await S.openSnapshotDb();
    const store = S.createSnapshotStore({ db });
    const files = { 'note.txt': 'سطر عربي يتكرر ليملأ الخطوة بمحتوى حقيقي. '.repeat(400) };
    const steps = S.createPageSnapshots({ store, files: () => files, hist: () => [{ role: 'user', content: 'ابنِ صفحة' }], snaps: () => [], lang: () => 'ar', onChange: () => {} });
    await steps.begin();
    files['note.txt'] += 'تغيير الخطوة الأولى.';
    await steps.end();
    db.close();
    return true;
  });
};
const reload = async (page, origin) => {
  await page.goto(origin + '/index.html');
  await page.waitForFunction('!!window.ForgeStepsLauncher', null, { timeout: 30000 });
};
const act = (page, name) => page.evaluate(async (n) => {
  const r = await window.ForgeStepsLauncher.act(n);
  return { ok: r.ok, state: r.view && r.view.state, store: r.view && r.view.store, which: window.ForgeStepsLauncher.store(), reason: r.reason || null };
}, name);
const waitWhich = (page, want) => page.evaluate(async (w) => {
  const L = window.ForgeStepsLauncher;
  const deadline = Date.now() + 15000;
  let which = L.store();
  while (which !== w && Date.now() < deadline) { await new Promise((r) => setTimeout(r, 200)); which = L.store(); }
  const v = await L.view();
  return { which, viewStore: v.store, state: v.state, sentence: v.sentence };
}, want);
const seedMeta = (page, key, value) => page.evaluate(async ([k, v]) => {
  const t = window.ForgeV6Persistence.keyStoreTarget(window.ForgeKeyStore);
  await t.transaction((tx) => tx.put('meta', { key: k, value: JSON.stringify(v) }));
  await t.flush();
}, [key, value]);
// The step pipeline is installed asynchronously (ensureSnapshots waits on boot's launcher promise): the app's own path only
// exists once the page says it is ready. A person pushes a step long after load; the probe waits for the same moment.
const saveAppStep = async (page, name) => {
  await page.waitForFunction('!!(window.Forge && window.Forge.snapshots && window.Forge.snapshots.ready && window.Forge.snapshots.ready())', null, { timeout: 30000 });
  return page.evaluate(async (n) => {
    const F = window.Forge;
    F.state.snaps.push(JSON.parse(JSON.stringify(F.state.getFiles() || {})));
    const next = Object.assign({}, F.state.getFiles() || {});
    next[n] = 'محتوى الخطوة ' + Date.now();
    F.state.replaceFiles(next);
    return true;
  }, name);
};
// Poll in Node, never in an async page predicate: a pending Promise is truthy, so an un-awaited predicate passes on its
// first tick and reads before the write lands.
const until = async (fn, ms = 20000) => {
  const deadline = Date.now() + ms;
  let out = null;
  while (Date.now() < deadline) { out = await fn(); if (out) return out; await new Promise((r) => setTimeout(r, 500)); }
  return out;
};
const readNew = (page) => page.evaluate(async () => {
  const t = window.ForgeV6Persistence.keyStoreTarget(window.ForgeKeyStore);
  const row = await t.get('meta', 'steps:first-after-move');
  if (!row) return null;
  const snaps = await t.all('snapshots');
  let stepId = null;
  try { stepId = JSON.parse(row.value).stepId; } catch { stepId = null; }
  return { stepId, hasStep: !!stepId && snaps.some((r) => (r.key || r.id || r.step_id) === stepId), count: snaps.length };
});
const readOldCount = (page) => page.evaluate(async () => {
  const S = window.ForgeSnapshots;
  const db = await S.openSnapshotDb();
  const rows = await db.all('snapshots');
  db.close();
  return rows.length;
});

try {
  // Flow A: a completed move, then a reload. The switch must adopt the new store and a step must land in it.
  {
    const { server, origin } = await serve();
    const { context, page } = await newPage(origin);
    await seed(page, origin);
    await reload(page, origin);
    const moved = await act(page, 'start');
    check('move: act("start") completes on the seeded page', moved.ok === true && moved.state === 7 && moved.which === 'new', JSON.stringify(moved));
    await reload(page, origin);
    const after = await waitWhich(page, 'new');
    check('move+reload: the switch holds the NEW store', after.which === 'new', `which=${after.which} view.store=${after.viewStore} state=${after.state}`);
    check('move+reload: the screen and the switch agree', after.viewStore === 'new' && after.state === 7, `view.store=${after.viewStore} state=${after.state}`);
    await saveAppStep(page, 'probe-move.txt');
    const landed = await until(() => readNew(page));
    check('move+reload: a step saved through the app path is IN the key store (marker + its row)', !!landed && landed.hasStep === true, landed ? JSON.stringify(landed) : 'no marker written: the step never reached the new store');
    await context.close(); server.close();
  }

  // Flow B: an abort left unfinished (seeded rows, as the reviewer's own probes seed), finished through the real action,
  // then a reload. The screen says the steps are in the OLD place; the switch must hold the OLD store, writable.
  {
    const { server, origin } = await serve();
    const { context, page } = await newPage(origin);
    await seed(page, origin);
    await reload(page, origin);
    await seedMeta(page, 'fold:started', { at: Date.now() });
    await seedMeta(page, 'fold:aborted', { phase: 'aborting', wasSealed: false });
    await reload(page, origin);
    const offered = await page.evaluate(async () => { const v = await window.ForgeStepsLauncher.view(); return { state: v.state, variant: v.variant, actions: v.actions }; });
    check('abort: an unfinished abort offers finish-abort', offered.actions.includes('finish-abort'), JSON.stringify(offered));
    // The person undoes the move by clicking the panel's own button - not by calling the launcher - so the screen assertions
    // below cover the real click path (act + redraw), not a bypass of it. They open the Tools tab first, as a person would.
    await page.click('#nav button[data-t="tools"]');
    await page.waitForSelector('#forge-fold-host button.fold-action[data-action="finish-abort"]', { timeout: 30000 });
    await page.click('#forge-fold-host button.fold-action[data-action="finish-abort"]');
    const done = await page.evaluate(async () => {
      const deadline = Date.now() + 15000;
      let v = await window.ForgeStepsLauncher.view();
      while (v.variant === 'abort-unfinished' && Date.now() < deadline) { await new Promise((r) => setTimeout(r, 200)); v = await window.ForgeStepsLauncher.view(); }
      return { state: v.state, store: window.ForgeStepsLauncher.store() };
    });
    check('abort: finish-abort completes and the steps are back in the old place', done.store === 'old' && done.state === 17, JSON.stringify(done));
    // The screen the person reads, not only the store: after undoing, the panel must SAY the steps are back in the old place
    // and offer exactly the start button. The store checks above pass under a mutant that keeps the old store but changes the
    // sentence (the reviewer's mutant passed 13/13 that way); these are the checks that kill it.
    const screenB = async () => page.waitForFunction(() => {
      const host = document.getElementById('forge-fold-host');
      if (!host || host.getAttribute('data-state') !== '17') return false;
      const s = host.querySelector('.fold-sentence');
      return !!(s && s.textContent === window.ForgeToolRuntime.shellT('ar', 'shell.steps.state.17'));
    }, null, { timeout: 30000 }).then(() => page.evaluate(() => {
      const host = document.getElementById('forge-fold-host');
      return { sentence: host.querySelector('.fold-sentence').textContent, buttons: [...host.querySelectorAll('button.fold-action')].map((b) => b.getAttribute('data-action')) };
    }), () => null);
    const onScreen = await screenB();
    check('abort: the ON-SCREEN sentence says the steps are back in the old place (state 17, not only the store)', !!onScreen, 'host never showed the state-17 sentence');
    check('abort: the ON-SCREEN buttons after undoing are exactly [start]', !!onScreen && JSON.stringify(onScreen.buttons) === JSON.stringify(['start']), onScreen ? JSON.stringify(onScreen.buttons) : 'no screen read');
    await reload(page, origin);
    const after = await waitWhich(page, 'old');
    check('abort+reload: the switch holds the OLD store and the screen agrees', after.which === 'old' && after.viewStore === 'old', JSON.stringify(after));
    const onScreenAfter = await screenB();
    check('abort+reload: the ON-SCREEN sentence still says the steps are back in the old place', !!onScreenAfter, 'host never showed the state-17 sentence after the reload');
    check('abort+reload: the ON-SCREEN buttons are still exactly [start]', !!onScreenAfter && JSON.stringify(onScreenAfter.buttons) === JSON.stringify(['start']), onScreenAfter ? JSON.stringify(onScreenAfter.buttons) : 'no screen read');
    await saveAppStep(page, 'probe-abort.txt');
    const count = await until(async () => { const n = await readOldCount(page); return n >= 2 ? n : null; });
    check('abort+reload: a step saved through the app path lands in the OLD store (read from the old database itself)', count === 2, `old store holds ${count} step rows`);
    await context.close(); server.close();
  }

  // Flow C: a reset left interrupted after a completed move (seeded reset row), resumed through the real action, then a
  // reload. A fresh reset re-folds: the switch must again adopt the new store after the reload.
  {
    const { server, origin } = await serve();
    const { context, page } = await newPage(origin);
    await seed(page, origin);
    await reload(page, origin);
    const moved = await act(page, 'start');
    check('reset: the move before the reset completes', moved.ok === true && moved.which === 'new', JSON.stringify(moved));
    await seedMeta(page, 'fold:reset', { mode: 'fresh', at: Date.now() });
    await reload(page, origin);
    const offered = await page.evaluate(async () => { const v = await window.ForgeStepsLauncher.view(); return { state: v.state, actions: v.actions }; });
    check('reset: an interrupted reset offers resume-reset', offered.actions.includes('resume-reset'), JSON.stringify(offered));
    const done = await act(page, 'resume-reset');
    check('reset: resume-reset re-folds and the steps are in the new place', done.ok === true && done.store === 'new', JSON.stringify(done));
    await reload(page, origin);
    const after = await waitWhich(page, 'new');
    check('reset+reload: the switch holds the NEW store and the screen agrees', after.which === 'new' && after.viewStore === 'new', JSON.stringify(after));
    await saveAppStep(page, 'probe-reset.txt');
    const landed = await until(() => readNew(page));
    check('reset+reload: a step saved through the app path is IN the key store', !!landed && landed.hasStep === true && landed.count >= 2, landed ? JSON.stringify(landed) : 'no marker written after the reset');
    await context.close(); server.close();
  }
} catch (e) {
  check('run without a thrown error', false, String(e && e.message).slice(0, 200));
}

console.log(results.join('\n'));
console.log(`LAUNCHER_RELOAD: ${failed === 0 ? 'PASS' : 'FAIL'} (${results.length} checks)`);
await browser.close();
process.exit(failed === 0 ? 0 : 1);
