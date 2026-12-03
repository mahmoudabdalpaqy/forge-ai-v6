#!/usr/bin/env node
// tests/browser/launcher-two-windows.playwright.mjs
// Two REAL windows on one origin: window A completes the move; window B stays open with its panel drawn. B's next step save
// is refused sealed (the seal is a record in the old database, read inside B's write transaction); that refusal must force a
// redraw so B's panel updates AT THAT MOMENT - sentence to state 7, start button gone - with no reload. Exits 2 without a browser.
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
if (!chromium || (!executablePath && !FORGE_CHANNEL)) { console.log('TWO_WINDOWS: PENDING (no browser)'); process.exit(2); }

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
await context.addInitScript(() => { try { localStorage.setItem('forge.ui.lang', 'ar'); localStorage.setItem('forge.seen', '1'); } catch { /* no storage */ } });
const results = []; let failed = 0;
const check = (name, ok, detail) => { results.push(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`); if (!ok) failed += 1; };
const panelState = (page) => page.evaluate(() => {
  const host = document.getElementById('forge-fold-host');
  if (!host) return null;
  const s = host.querySelector('.fold-sentence');
  return { state: host.getAttribute('data-state'), sentence: s ? s.textContent : null, buttons: [...host.querySelectorAll('button.fold-action')].map((b) => b.getAttribute('data-action')) };
});

try {
  const A = await context.newPage();
  await A.goto(origin + '/index.html');
  await A.waitForFunction('!!(window.Forge && window.ForgeSnapshots && window.ForgeV6Persistence && window.ForgeKeyStore && window.ForgeKeyStore.available === true)', null, { timeout: 30000 });
  await A.evaluate(async () => {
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

  // Both windows open on the pre-move state: panel state 1 with the start button.
  await A.goto(origin + '/index.html');
  await A.waitForFunction('!!window.ForgeStepsLauncher', null, { timeout: 30000 });
  const B = await context.newPage();
  await B.goto(origin + '/index.html');
  await B.waitForFunction('!!window.ForgeStepsLauncher', null, { timeout: 30000 });
  await B.waitForFunction(() => { const h = document.getElementById('forge-fold-host'); return !!(h && h.getAttribute('data-state') === '1'); }, null, { timeout: 30000 });
  await B.waitForFunction('!!(window.Forge && window.Forge.snapshots && window.Forge.snapshots.ready && window.Forge.snapshots.ready())', null, { timeout: 30000 });
  const before = await panelState(B);
  check('B before: panel shows state 1 with the start button', before && before.state === '1' && before.buttons.includes('start'), JSON.stringify(before));

  // C is a third window on the same pre-move state: its FIRST sealed contact will be a restore, not a save.
  const C = await context.newPage();
  await C.goto(origin + '/index.html');
  await C.waitForFunction('!!window.ForgeStepsLauncher', null, { timeout: 30000 });
  await C.waitForFunction(() => { const h = document.getElementById('forge-fold-host'); return !!(h && h.getAttribute('data-state') === '1'); }, null, { timeout: 30000 });
  await C.waitForFunction('!!(window.Forge && window.Forge.snapshots && window.Forge.snapshots.ready && window.Forge.snapshots.ready())', null, { timeout: 30000 });

  // D is a fourth window on the same pre-move state: its ONLY contact with the finished move will be a plain redraw.
  const D = await context.newPage();
  await D.goto(origin + '/index.html');
  await D.waitForFunction('!!window.ForgeStepsLauncher', null, { timeout: 30000 });
  await D.waitForFunction(() => { const h = document.getElementById('forge-fold-host'); return !!(h && h.getAttribute('data-state') === '1'); }, null, { timeout: 30000 });
  await D.waitForFunction('!!(window.Forge && window.Forge.snapshots && window.Forge.snapshots.ready && window.Forge.snapshots.ready())', null, { timeout: 30000 });

  // Order proof: record every fold-host state change with the store the window holds AT THAT MOMENT. No draw may name the new
  // place (state 7) while the window still holds the old store.
  const watchDraws = (page) => page.evaluate(() => {
    window.__draws = [];
    const h = document.getElementById('forge-fold-host');
    if (!h) return false;
    new MutationObserver(() => { window.__draws.push({ state: h.getAttribute('data-state'), store: window.ForgeStepsLauncher.store() }); }).observe(h, { attributes: true, attributeFilter: ['data-state'] });
    return true;
  });

  const moved = await A.evaluate(async () => { const r = await window.ForgeStepsLauncher.act('start'); return { ok: r.ok, state: r.view && r.view.state }; });
  check('A: the move completes in the other window', moved.ok === true && moved.state === 7, JSON.stringify(moved));

  // B keeps working, unaware: its next step through the app's own save path is refused sealed.
  await watchDraws(B);
  await B.evaluate(async () => {
    const F = window.Forge;
    F.state.snaps.push(JSON.parse(JSON.stringify(F.state.getFiles() || {})));
    const next = Object.assign({}, F.state.getFiles() || {});
    next['probe-two-windows.txt'] = 'خطوة من نافذة لم تنقل ' + Date.now();
    F.state.replaceFiles(next);
  });

  let refusal = null;
  let deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    refusal = await B.evaluate(() => {
      const els = [...document.querySelectorAll('#forge-tools-panel *')].filter((e) => e.children.length === 0 && /لم تُحفظ|تعذّر|مغلق|الجديد/.test(e.textContent || '') && !e.closest('#forge-fold-host'));
      return els.length ? els.map((e) => e.textContent.slice(0, 120)) : null;
    });
    if (refusal) break;
    await new Promise((r) => setTimeout(r, 400));
  }
  check('B: the sealed refusal is ANNOUNCED on screen (the step has no copy, said in words)', !!refusal, refusal ? refusal[0] : 'no refusal sentence appeared');
  // A's move has COMPLETED by now: the sentence must be true for during AND after a move, never "is being moved now" alone.
  check('B: the refusal sentence is true after a FINISHED move (moved-or-moving, not only moving)', !!refusal && /أو يجري نقله/.test(refusal[0]), refusal ? refusal[0] : 'no refusal sentence appeared');

  // And the refusal's redraw updates B's panel at that moment: state 7 sentence, no start button, NO reload.
  let after = null;
  deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    after = await panelState(B);
    if (after && after.state === '7') break;
    await new Promise((r) => setTimeout(r, 400));
  }
  const expected = await B.evaluate(() => window.ForgeToolRuntime.shellT('ar', 'shell.steps.state.7'));
  check('B: the panel updates AT THE REFUSAL to state 7, without a reload', !!after && after.state === '7' && after.sentence === expected, JSON.stringify(after));
  check('B: the start button is gone (nothing the facts would refuse is drawn)', !!after && after.buttons.length === 0, after ? JSON.stringify(after.buttons) : 'no read');

  // B's refused step really has no copy in either store.
  const orphan = await B.evaluate(async () => {
    const t = window.ForgeV6Persistence.keyStoreTarget(window.ForgeKeyStore);
    const snaps = await t.all('snapshots');
    return snaps.some((r) => JSON.stringify(r).includes('probe-two-windows.txt'));
  });
  check('B: the refused step was written NOWHERE (not silently kept in the new store)', orphan === false, `found in new store: ${orphan}`);

  // The refusal path runs the same open() adoption the boot runs: B's switch leaves the sealed old store for the new one the
  // finished move chose, so B's NEXT step is saved instead of refused.
  let adopted = null;
  deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    adopted = await B.evaluate(() => window.ForgeStepsLauncher.store());
    if (adopted === 'new') break;
    await new Promise((r) => setTimeout(r, 300));
  }
  check('B: after the refusal the switch ADOPTS the new store (no reload, no press)', adopted === 'new', `store=${adopted}`);

  const drawsB = await B.evaluate(() => window.__draws || []);
  check('B: NO draw ever named the new place while B still held the old store', drawsB.every((d) => d.state !== '7' || d.store === 'new'), JSON.stringify(drawsB));

  // C's first sealed contact is a RESTORE through the app path: refused sealed, and the adoption happens AT that refusal -
  // the restore's own promise resolves after it, so no later step is needed.
  await watchDraws(C);
  const restoreOut = await C.evaluate(async () => {
    const r = await window.Forge.snapshots.restore('files');
    return { tone: r && r.tone, why: r && r.refused && r.refused[0] && r.refused[0].why, storeAfter: window.ForgeStepsLauncher.store() };
  });
  check('C: the restore through the app path is REFUSED sealed (result, not a throw)', restoreOut && restoreOut.tone === 'refused' && restoreOut.why === 'sealed', JSON.stringify(restoreOut));
  check('C: the restore refusal ADOPTS the new store AT THAT MOMENT (not one step later)', restoreOut && restoreOut.storeAfter === 'new', JSON.stringify(restoreOut));
  let cState = null;
  deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    cState = await panelState(C);
    if (cState && cState.state === '7') break;
    await new Promise((r) => setTimeout(r, 400));
  }
  check('C: the panel shows state 7 after the restore refusal, no reload', !!cState && cState.state === '7', JSON.stringify(cState));
  const drawsC = await C.evaluate(() => window.__draws || []);
  check('C: NO draw ever named the new place while C still held the old store', drawsC.every((d) => d.state !== '7' || d.store === 'new'), JSON.stringify(drawsC));

  // D takes no step and restores nothing: it only REDRAWS. The view read behind a draw adopts the finished move first, so the
  // panel can never say "the steps are in the new place" while the window still holds the old store.
  const dStoreBefore = await D.evaluate(() => window.ForgeStepsLauncher.store());
  await watchDraws(D);
  await D.evaluate(() => window.Forge.snapshots.redraw());
  let dPanel = null; let dStore = null;
  deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    dStore = await D.evaluate(() => window.ForgeStepsLauncher.store());
    dPanel = await panelState(D);
    if (dStore === 'new' && dPanel && dPanel.state === '7') break;
    await new Promise((r) => setTimeout(r, 300));
  }
  check('D: a window that only REDRAWS still adopts (store old before, new after - no save, no restore)', dStoreBefore === 'old' && dStore === 'new', `before=${dStoreBefore} after=${dStore}`);
  check('D: the redrawn panel says state 7 only WITH the new store held', !!dPanel && dPanel.state === '7' && dStore === 'new', JSON.stringify(dPanel));
  const drawsD = await D.evaluate(() => window.__draws || []);
  check('D: NO draw ever named the new place while D still held the old store', drawsD.every((d) => d.state !== '7' || d.store === 'new'), JSON.stringify(drawsD));

  // A's work is done and A is closed: the single-writer lock passes to B (the lock is the design - one window writes). Only then
  // can B's next step LAND; the check below proves the adoption was real, not a label: a save through the app path persists.
  await A.close();
  let writable = null;
  deadline = Date.now() + 40000;
  while (Date.now() < deadline) {
    writable = await B.evaluate(async () => {
      try { await window.ForgeStepsLauncher.db.put('meta', { id: 'probe-writable', bytes: 1, order: 9 }); await window.ForgeStepsLauncher.db.del('meta', 'probe-writable'); return true; } catch (e) { return String((e && e.code) || e); }
    });
    if (writable === true) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  check('B: after A closes, the single-writer lock passes to B (a probe write lands and is removed)', writable === true, `writable=${writable}`);

  await B.evaluate(async () => {
    const F = window.Forge;
    F.state.snaps.push(JSON.parse(JSON.stringify(F.state.getFiles() || {})));
    const next = Object.assign({}, F.state.getFiles() || {});
    next['probe-two-windows-next.txt'] = 'خطوة بعد التبنّي ' + Date.now();
    F.state.replaceFiles(next);
  });
  let landed = null;
  deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    landed = await B.evaluate(async () => {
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
  check('B: the NEXT step saved through the app path LANDS in the key store (marker + row)', !!landed && landed.hasStep === true, landed ? JSON.stringify(landed) : 'the next step never reached the new store');
} catch (e) {
  check('run without a thrown error', false, String(e && e.message).slice(0, 200));
}

console.log(results.join('\n'));
console.log(`TWO_WINDOWS: ${failed === 0 ? 'PASS' : 'FAIL'} (${results.length} checks)`);
await browser.close();
server.close();
process.exit(failed === 0 ? 0 : 1);
