#!/usr/bin/env node
// tests/browser/backup-panel-380.playwright.mjs
// The backup block in the REAL shell (index.html, Settings tab) at 380px, in each state, with the sealed sentence drawn in place.
// Screenshots go to /downloads; the model's own view is printed beside each so a reader can check the pixels against it.
// Exits 2 when no browser is available.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const OUT = process.env.OUT || '/downloads';
const LANG = process.env.LANG_ONLY || 'ar';
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.mjs': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml' };
let chromium = null; let executablePath = null;
try { const pw = await import('playwright-core'); chromium = pw.chromium; for (const p of ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']) if (fs.existsSync(p)) { executablePath = p; break; } } catch { /* none */ }
if (!chromium || !executablePath) { console.log('BACKUP_PANEL: PENDING (no browser)'); process.exit(2); }
const server = http.createServer((req, res) => {
  const clean = decodeURIComponent((req.url || '/').split('?')[0]);
  const full = path.resolve(ROOT, clean === '/' ? 'index.html' : clean.replace(/^\/+/, ''));
  if (!full.startsWith(ROOT) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) { res.writeHead(404); res.end('nf'); return; }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream' }); fs.createReadStream(full).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${server.address().port}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await chromium.launch({ headless: true, executablePath, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const context = await browser.newContext({ viewport: { width: 380, height: 900 }, deviceScaleFactor: 1 });
const page = await context.newPage();
page.on('pageerror', (e) => console.log('pageerror:', String(e && e.message)));
await page.addInitScript(`(() => { try { if (sessionStorage.getItem('s')) return; sessionStorage.setItem('s','1'); localStorage.setItem('forge.ui.lang', ${JSON.stringify(LANG)}); localStorage.setItem('forge.seen','1'); } catch (e) {} })();`);
const open = async () => {
  await page.goto(origin + '/index.html', { waitUntil: 'load' });
  await page.waitForFunction(() => window.ForgeKeyStore && window.ForgeKeyStore.available === true && window.ForgeV6Persistence, null, { timeout: 15000 });
  await sleep(1200);
  await page.evaluate(() => { const b = document.querySelector('#nav button[data-t="set"]'); if (b) b.click(); });
  await sleep(900);
};
const shot = async (name) => {
  const el = await page.$('#backup-panel');
  if (!el) { console.log(name, 'NO #backup-panel'); return; }
  await el.scrollIntoViewIfNeeded();
  const f = `${OUT}/backup-panel-${name}-${LANG}-380.png`;
  await el.screenshot({ path: f });
  const view = await page.evaluate(() => document.getElementById('backup-panel').innerText);
  console.log('SHOT', f); console.log(view.split('\n').map((l) => '   | ' + l).join('\n'));
};
await open();
await shot('1-empty');
// Build a real fold in the app's own key store, from a real snapshot IndexedDB.
const info = await page.evaluate(async () => {
  const { runFold } = await import('/packages/persistence/snapshot-fold.js');
  const { keyStoreTarget } = await import('/packages/persistence/snapshot-fold-targets.js');
  const { idbFoldSource } = await import('/packages/snapshots/idb-fold-source.js');
  const { openSnapshotDb } = await import('/packages/snapshots/idb.js');
  const { sha256 } = await import('/packages/planning-ui/sha256.js');
  const P = window.ForgeV6Persistence;
  const name = 'forge-snapshots-probe';
  await new Promise((r) => { const q = indexedDB.deleteDatabase(name); q.onsuccess = q.onerror = q.onblocked = () => r(); });
  const enc = new TextEncoder(); const tA = 'alpha content', tB = 'beta two'; const hA = sha256(tA), hB = sha256(tB);
  const db = await openSnapshotDb({ name });
  await db.put('blobs', { id: hA, sha256: hA, text: tA, bytes: enc.encode(tA).length });
  await db.put('blobs', { id: hB, sha256: hB, text: tB, bytes: enc.encode(tB).length });
  await db.put('snapshots', { id: 'step-1', stepId: 'step-1', at: Date.now() - 3600e3, order: 1, entries: [{ path: 'a.js', sha256: hA, bytes: 13, status: 'captured' }], written: null, deleted: null, created: null, kind: 'step', boundary: null, conversation: null, status: 'complete' });
  await db.put('snapshots', { id: 'step-2', stepId: 'step-2', at: Date.now() - 1800e3, order: 2, entries: [{ path: 'b.js', sha256: hB, bytes: 8, status: 'captured' }], written: null, deleted: null, created: null, kind: 'step', boundary: null, conversation: null, status: 'complete' });
  await db.put('meta', { id: 'usage', bytes: 21, order: 2 });
  db.close();
  const target = keyStoreTarget(window.ForgeKeyStore);
  if (!(await target.get('meta', 'migration'))) await target.transaction((tx) => tx.put('meta', { key: 'migration', value: JSON.stringify({ state: 'complete' }) }));
  const res = await runFold({ source: idbFoldSource({ name, appConnectionOpen: () => false }), target, hash: sha256, lock: { mode: 'read-write' }, cutover: async () => {} });
  const view = await P.listBackups({ target, hash: P.backupHash });
  return { res, view: JSON.parse(JSON.stringify(view)), keys: (await window.ForgeKeyStore.keys()).filter((k) => k.includes('backup')).slice(0, 20) };
});
console.log('FOLD', JSON.stringify(info.res).slice(0, 300));
console.log('VIEW', JSON.stringify(info.view).slice(0, 700));
console.log('KEYS', JSON.stringify(info.keys));
await open();
await shot('2-after-fold');
// Restore the pre-fold copy through the panel's own button.
await page.click('[data-backup-restore]');
await sleep(1500);
await shot('3-after-restore');
console.log('KEYS2', JSON.stringify((await page.evaluate(() => window.ForgeKeyStore.keys())).filter((k) => k.includes('backup'))));
// Damage the pre-fold copy in the real key store (change one stored byte of its record), then draw again.
const dmg = await page.evaluate(async () => {
  const ks = (await window.ForgeKeyStore.keys()).filter((k) => k.includes('backup:pre-fold'));
  const raw = await window.ForgeKeyStore.get(ks[0]);
  const rec = JSON.parse(raw);
  const holder = typeof rec.value === 'string' ? JSON.parse(rec.value) : (rec.value || rec);
  const before = holder.body;
  holder.body = String(holder.body).replace(/\d/, (d) => String((Number(d) + 1) % 10));
  if (typeof rec.value === 'string') rec.value = JSON.stringify(holder);
  await window.ForgeKeyStore.set(ks[0], JSON.stringify(rec));
  const bad = holder.body;
  const text = before;
  return { key: ks[0], shape: Object.keys(rec).join(','), changed: bad !== text };
});
console.log('DAMAGE', JSON.stringify(dmg));
await open();
await shot('4-damaged');
// The sealed sentences, in the real shell's tools tab: one step is recorded, the snapshot database is sealed from outside (a raw write of
// the seal record, as another tab's fold would leave it), then a restore and a new step are both attempted.
await page.goto(origin + '/index.html', { waitUntil: 'load' });
await page.waitForFunction(() => window.Forge && Forge.snapshots && Forge.snapshots.ready(), null, { timeout: 15000 });
await page.evaluate(() => { Forge.state.snaps.push({ 'a.js': 'v1' }); window.save(); });
await sleep(800);
await page.evaluate(() => document.querySelector('#nav button[data-t="tools"]').click());
await sleep(800);
await page.evaluate(() => new Promise((res, rej) => { const r = indexedDB.open('forge-snapshots'); r.onsuccess = () => { const d = r.result; const tx = d.transaction('meta', 'readwrite'); tx.objectStore('meta').put({ id: '__fold_seal__', at: 1 }); tx.oncomplete = () => { d.close(); res(); }; tx.onerror = () => rej(tx.error); }; }));
const sealShot = async (name) => {
  const el = await page.$('[data-forge-snapshots="1"]');
  if (!el) { console.log(name, 'NO snapshots section'); return; }
  await el.scrollIntoViewIfNeeded();
  const f = `${OUT}/backup-panel-${name}-${LANG}-380.png`;
  await el.screenshot({ path: f });
  console.log('SHOT', f); console.log((await el.innerText()).split('\n').map((l) => '   | ' + l).join('\n'));
  console.log('   outcome attr:', await page.evaluate(() => { const o = document.querySelector('[data-snap-outcome]'); return o ? o.getAttribute('data-snap-outcome') : null; }));
};
await page.evaluate(() => Forge.snapshots.restore('files'));
await sleep(600);
await sealShot('5-sealed-restore');
await page.evaluate(() => { Forge.state.snaps.push({ 'a.js': 'v2' }); window.save(); });
await sleep(900);
await sealShot('6-sealed-step-not-saved');
await browser.close(); server.close();
