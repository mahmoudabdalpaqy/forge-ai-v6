#!/usr/bin/env node
// tests/browser/renderer-kill.playwright.mjs
// Two REAL windows on one origin: A writes (holds the instance lock) and completes the move; B waits read-only. Then A's
// renderer is KILLED (CDP Page.crash - what "End task" on the tab's process is, not a clean close, so no beforeunload runs).
// B's queued lock request must be granted by the browser, and B's next step through the app's own save path must LAND in the
// key store. Exits 2 without a browser.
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
if (!chromium || (!executablePath && !FORGE_CHANNEL)) { console.log('RENDERER_KILL: PENDING (no browser)'); process.exit(2); }

const server = http.createServer((req, res) => {
  const rel = decodeURIComponent((req.url || '/').split('?')[0]).replace(/^\/+/, '');
  const full = path.resolve(ROOT, rel === '' ? 'index.html' : rel);
  if (!full.startsWith(ROOT) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) { res.writeHead(404); res.end('no'); return; }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream' });
  fs.createReadStream(full).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch(FORGE_CHANNEL ? { channel: FORGE_CHANNEL, headless: true, args: ['--no-sandbox', '--process-per-tab'] } : { executablePath, headless: true, args: ['--no-sandbox', '--process-per-tab'] });
const ENGINE = `${FORGE_CHANNEL || 'chromium'} ${browser.version()}`; console.log('BROWSER ' + ENGINE);
const context = await browser.newContext({ locale: 'ar-EG', viewport: { width: 1280, height: 800 } });
await context.addInitScript(() => { try { localStorage.setItem('forge.ui.lang', 'ar'); localStorage.setItem('forge.seen', '1'); } catch { /* no storage */ } });
import { spawnSync } from 'node:child_process';
const within = (p, ms, label) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('hard timeout: ' + label)), ms))]);
let lastStep = 'start'; const step = (m) => { lastStep = m; console.log('STEP ' + new Date().toISOString().slice(11, 19) + ' ' + m); };
const watchdog = setTimeout(() => { console.log('RENDERER_KILL: FAIL (watchdog: stuck after step "' + lastStep + '")'); process.exit(1); }, Number(process.env.FORGE_KILL_BUDGET_MS || 240000)); watchdog.unref && watchdog.unref();
const results = []; let failed = 0;
const check = (name, ok, detail) => { results.push(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`); if (!ok) failed += 1; };

try {
  step('open A'); const A = await context.newPage();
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
  await A.goto(origin + '/index.html');
  await A.waitForFunction('!!window.ForgeStepsLauncher', null, { timeout: 30000 });
  const rendererPids = async () => { try { const info = await within(bcdp.send('SystemInfo.getProcessInfo'), 8000, 'getProcessInfo'); return (info.processInfo || []).filter((x) => x.type === 'renderer').map((x) => x.id); } catch (e) { step('getProcessInfo failed: ' + String(e && e.message).slice(0, 80)); return []; } };
  const bcdp = await within(browser.newBrowserCDPSession(), 10000, 'browser CDP session');
  const aPids = await rendererPids(); step('renderer pids before B opens (A is among them): ' + aPids.join(','));
  step('open B'); const B = await context.newPage();
  await B.goto(origin + '/index.html');
  await B.waitForFunction('!!window.ForgeStepsLauncher', null, { timeout: 30000 });
  await B.waitForFunction('!!(window.Forge && window.Forge.snapshots && window.Forge.snapshots.ready && window.Forge.snapshots.ready())', null, { timeout: 30000 });

  step('A runs the move'); const moved = await A.evaluate(async () => { const r = await window.ForgeStepsLauncher.act('start'); return { ok: r.ok, state: r.view && r.view.state }; });
  check('A: the move completes in the writing window', moved.ok === true && moved.state === 7, JSON.stringify(moved));

  // While A lives, B is read-only: a probe write through the switch refuses.
  step('B pre-kill write'); const before = await B.evaluate(async () => { try { await window.ForgeStepsLauncher.db.put('meta', { id: 'probe-pre-kill', bytes: 1, order: 9 }); return 'landed'; } catch (e) { return 'refused ' + ((e && e.code) || e); } });
  check('B: read-only while the writing window lives (probe write refused)', String(before).startsWith('refused'), String(before));

  // Kill A's renderer - the Task Manager "End task" on the tab: no beforeunload, no release call, the browser must revoke the lock.
  // Page.crash commonly throws "Target page, context or browser has been closed" on success:
  // the renderer is already gone when the ack returns. Judge the kill by the page being dead.
  // Which renderer is A's is not exposed, so end the candidates one at a time (oldest first) and stop the moment A is dead.
  // A candidate that also hosted B would crash B too: that is reported, and the probe says so instead of calling it a pass.
  step('kill A renderer: end its process like Task Manager End task, one candidate at a time');
  const ended = []; let dead = false;
  const aliveNow = async () => { try { await within(A.evaluate(() => 1, null, { timeout: 2500 }), 4000, 'A.evaluate'); return true; } catch { return false; } };
  // Run 9 showed pid order and pre-B lists are wrong: a spare renderer that existed before B opened became B's, so ending "A's candidates"
  // ended B. Find a page's own renderer by CPU: make that page busy for 1.5 s and take the renderer whose CPU time grew most.
  const cpuOf = async () => { const info = await within(bcdp.send('SystemInfo.getProcessInfo'), 8000, 'getProcessInfo'); const m = new Map(); for (const x of info.processInfo || []) if (x.type === 'renderer') m.set(x.id, x.cpuTime); return m; };
  const ownPid = async (page) => { const c0 = await cpuOf(); await page.evaluate(() => { const t = Date.now(); let x = 0; while (Date.now() - t < 1500) x += Math.sqrt(x + 1); return x; }); const c1 = await cpuOf(); let best = null; let gain = 0; for (const [id, t1] of c1) { const g = t1 - (c0.get(id) || 0); if (g > gain) { gain = g; best = id; } } return { pid: best, gain }; };
  const pa = await ownPid(A); const pb = await ownPid(B);
  step('own renderer by CPU: A=' + pa.pid + ' (+' + pa.gain.toFixed(2) + 's) B=' + pb.pid + ' (+' + pb.gain.toFixed(2) + 's)');
  const separate = pa.pid !== null && pb.pid !== null && pa.pid !== pb.pid;
  check('A and B have separate renderer processes (found by CPU time, so the kill can end only A)', separate, JSON.stringify([pa, pb]));
  if (separate) {
    const pid = pa.pid;
    if (process.platform === 'win32') { const r = spawnSync('taskkill', ['/F', '/PID', String(pid)], { encoding: 'utf8' }); ended.push(pid + ':taskkill=' + r.status); }
    else { try { process.kill(pid, 'SIGKILL'); ended.push(pid + ':SIGKILL'); } catch (e) { ended.push(pid + ':' + e.code); } }
    for (let k = 0; k < 12 && !dead; k += 1) { await new Promise((r) => setTimeout(r, 500)); if (!(await aliveNow())) dead = true; }
  } else { console.log('NOT EXERCISED: could not separate A and B renderers; nothing was ended'); }
  step('ended: ' + ended.join(' ') + ' | A dead=' + dead);
  let bAlive = true; try { await within(B.evaluate(() => 1, null, { timeout: 3000 }), 5000, 'B.evaluate'); } catch { bAlive = false; }
  check('B survived the kill of A (A and B are separate processes)', bAlive === true, 'bAlive=' + bAlive);
  check('A: the renderer is dead (no evaluate answers after the kill)', dead === true, `dead=${dead}`);

  // B's queued lock request is granted: a probe write lands, then the app's own save path lands in the key store.
  // The window that was already open. Nothing is called on its launcher: what a person does is type, and the app's own hooks
  // (a push on the undo stack begins a step, save() ends it) do the rest. A raw write to the old adapter is only INFORMATION:
  // the launcher adopts the new store lazily, so an idle window is still on the sealed old one until its first action or redraw.
  await new Promise((r) => setTimeout(r, 3000));
  const dbw = () => B.evaluate(async () => { try { await window.ForgeStepsLauncher.db.put('meta', { id: 'probe-info', bytes: 1, order: 9 }); await window.ForgeStepsLauncher.db.del('meta', 'probe-info'); return 'landed'; } catch (e) { return String((e && e.code) || e); } });
  console.log('INFO raw write on the idle window before any action: ' + await dbw() + ' (sealed = still on the old store; lazy adoption)');
  const panelText = () => B.evaluate(() => { const e = document.getElementById('forge-tools-panel'); if (!e) return '(no panel)'; const t = e.innerText.replace(/\s+/g, ' '); const k = t.indexOf('الأدوات'); return (k > 0 ? t.slice(0, k) : t.slice(0, 200)).trim(); });
  step('B real hooks: step 1 (push + save)');
  const doStep = (n) => B.evaluate(async (n) => { const F = window.Forge; F.state.snaps.push(JSON.parse(JSON.stringify(F.state.getFiles() || {}))); const next = Object.assign({}, F.state.getFiles() || {}); next['probe-after-kill-' + n + '.txt'] = 'خطوة بعد قتل النافذة الكاتبة ' + n + ' ' + Date.now(); F.state.replaceFiles(next); if (typeof window.save === 'function') window.save(); }, n);
  const rows = () => B.evaluate(async () => { const t = window.ForgeV6Persistence.keyStoreTarget(window.ForgeKeyStore); return (await t.all('snapshots')).length; });
  console.log('INFO rows before step 1: ' + await rows());
  await doStep(1); await new Promise((r) => setTimeout(r, 3500)); console.log('INFO rows after step 1: ' + await rows());
  console.log('INFO panel after step 1: ' + await panelText());
  step('B real hooks: step 2 (push + save)');
  await doStep(2);
  let landed = null; const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    landed = await B.evaluate(async () => { const t = window.ForgeV6Persistence.keyStoreTarget(window.ForgeKeyStore); const row = await t.get('meta', 'steps:first-after-move'); const snaps = await t.all('snapshots'); return { marker: !!row, count: snaps.length }; });
    if (landed && landed.marker && landed.count >= 3) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  const panel2 = await panelText(); console.log('INFO panel after step 2: ' + panel2);
  check('B: after the writer process is ended, two steps through the app hooks land in the key store (marker written, seed + 2 rows)', !!landed && landed.marker === true && landed.count >= 3, JSON.stringify(landed));
  check('B: the panel does not tell a window whose steps are saving to reopen the app (run 8 showed it did)', !/أعد فتح التطبيق/.test(panel2), panel2.slice(0, 160));
} catch (e) {
  check('run without a thrown error', false, String(e && e.message).slice(0, 200));
}

step('done'); console.log(results.join('\n'));
console.log(`[${ENGINE}] RENDERER_KILL: ${failed === 0 ? 'PASS' : 'FAIL'} (${results.length} checks)`);
await Promise.race([browser.close(), new Promise((r) => setTimeout(r, 5000))]);
server.close();
process.exit(failed === 0 ? 0 : 1);
