#!/usr/bin/env node
// tests/browser/idb-seal.playwright.mjs
// The seal in packages/snapshots/idb.js, on a REAL IndexedDB in a real browser, from two tabs of one origin.
// Asserts: (1) with no seal, a second connection writes exactly as before; (2) after the seal a write from the second connection is
// refused with code 'sealed' and changes nothing; (3) under a burst of writes racing the seal, nothing commits after the seal's
// own commit; (4) reads work while sealed; (5) clearing the seal makes writes work again; (6) a RAW write (a tab that never
// learned about the seal) still lands: that is the limit, and it is printed, not hidden.
// Exits 2 when no browser is available.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8' };
let chromium = null; let executablePath = null;
try {
  const pw = await import('playwright-core'); chromium = pw.chromium;
  for (const p of ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']) if (fs.existsSync(p)) { executablePath = p; break; }
} catch { /* none */ }
if (chromium && !executablePath) { try { executablePath = chromium.executablePath(); } catch { /* registry browser not installed */ } }
const FORGE_CHANNEL = process.env.FORGE_BROWSER_CHANNEL || null;
if (!chromium || (!executablePath && !FORGE_CHANNEL)) { console.log('IDB_SEAL: PENDING (no browser)'); process.exit(2); }

const server = http.createServer((req, res) => {
  const rel = decodeURIComponent((req.url || '/').split('?')[0]).replace(/^\/+/, '');
  const full = path.resolve(ROOT, rel);
  if (!full.startsWith(ROOT) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) { res.writeHead(404); res.end('no'); return; }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream' });
  fs.createReadStream(full).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch(FORGE_CHANNEL ? { channel: FORGE_CHANNEL, headless: true, args: ['--no-sandbox'] } : { executablePath, headless: true, args: ['--no-sandbox'] });
const context = await browser.newContext();
const results = []; let failed = 0;
const check = (name, ok, detail) => { results.push(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`); if (!ok) failed += 1; };
try {
  const DB = 'seal-probe-' + Date.now();
  const mk = async () => { const p = await context.newPage(); await p.goto(origin + '/tests/browser/harness/idb-seal.html'); await p.waitForFunction('window.__ready === true'); await p.evaluate((n) => window.__open(n), DB); return p; };
  const p1 = await mk(); const p2 = await mk();
  const count = (p, store) => p.evaluate(async (s) => (await window.__db.all(s)).length, store);

  // 1. inert with no seal: both connections write and read
  await p1.evaluate(() => window.__db.put('snapshots', { id: 'a1', text: 'one' }));
  await p2.evaluate(() => window.__db.put('snapshots', { id: 'a2', text: 'two' }));
  check('no seal: a write from each connection lands', (await count(p1, 'snapshots')) === 2);
  check('no seal: sealed() is false on both', !(await p1.evaluate(() => window.__db.sealed())) && !(await p2.evaluate(() => window.__db.sealed())));
  check('no seal: meta lists nothing reserved', (await count(p2, 'meta')) === 0);

  // 2. after the seal
  await p1.evaluate(() => window.__db.seal());
  const refused = await p2.evaluate(async () => { try { await window.__db.put('snapshots', { id: 'late', text: 'x' }); return 'WRITTEN'; } catch (e) { return e && e.code; } });
  check('sealed: a write from the second connection is refused with code sealed', refused === 'sealed', String(refused));
  const refusedDel = await p2.evaluate(async () => { try { await window.__db.del('snapshots', 'a1'); return 'DELETED'; } catch (e) { return e && e.code; } });
  check('sealed: a delete from the second connection is refused', refusedDel === 'sealed', String(refusedDel));
  check('sealed: nothing changed (a1, a2 still there, no late)', (await count(p2, 'snapshots')) === 2 && (await p2.evaluate(() => window.__db.get('snapshots', 'late'))) === null);
  check('sealed: reads still work from both connections', (await count(p1, 'snapshots')) === 2 && (await count(p2, 'snapshots')) === 2);

  // 6. the limit: a raw write bypasses the seal
  const raw = await p2.evaluate(async (n) => { const d = await window.__raw(n); await new Promise((res, rej) => { const tx = d.transaction('snapshots', 'readwrite'); tx.objectStore('snapshots').put({ id: 'raw', text: 'r' }); tx.oncomplete = res; tx.onerror = () => rej(tx.error); }); d.close(); return 'landed'; }, DB);
  check('LIMIT (named, not fixed here): a raw write from code that never checks the seal still lands', raw === 'landed');
  await p2.evaluate(async (n) => { const d = await window.__raw(n); await new Promise((res) => { const tx = d.transaction('snapshots', 'readwrite'); tx.objectStore('snapshots').delete('raw'); tx.oncomplete = res; }); d.close(); }, DB);

  // 5. unseal
  await p1.evaluate(() => window.__db.unseal());
  await p2.evaluate(() => window.__db.put('snapshots', { id: 'a3', text: 'three' }));
  check('unsealed: writes work again', (await count(p1, 'snapshots')) === 3);

  // 3. a burst racing the seal: nothing may commit after the seal commits
  // The burst keeps writing until a write is refused as sealed (cap 15 s), so the race is real on a machine of any speed.
  // (A fixed 4000 writes finished inside the 40 ms before the seal on a fast runner: the safety checks held, the precondition did not.)
  const burst = p2.evaluate(async () => { const rs = []; let i = 0; let seen = false; const t0 = Date.now(); while (!seen && Date.now() - t0 < 15000) { for (let k = 0; k < 20; k += 1) { const id = 'j' + (i += 1); rs.push(window.__db.put('journal', { id, text: 'x' }).then(() => 'ok', (e) => { if (e && e.code === 'sealed') seen = true; return e && e.code; })); } await new Promise((r) => setTimeout(r, 2)); } return Promise.all(rs); });
  await new Promise((r) => setTimeout(r, 40));
  await p1.evaluate(() => window.__db.seal());
  const atSeal = await count(p1, 'journal');
  const outcome = await burst;
  const after = await count(p1, 'journal');
  const ok = outcome.filter((x) => x === 'ok').length; const sealed = outcome.filter((x) => x === 'sealed').length;
  check('race: every write either committed or was refused as sealed', ok + sealed === outcome.length, `ok ${ok}, sealed ${sealed}`);
  check('race: the number committed equals the rows there; none landed after the seal', after === ok && after >= atSeal, `at seal ${atSeal}, after ${after}, ok ${ok}`);
  check('race: the seal came mid-burst (some of each), so the race was real', ok > 0 && sealed > 0, `ok ${ok}, sealed ${sealed}`);

  // 7. the snapshot store itself (the code the app uses for capture and restore) over the sealed real IndexedDB
  const DB2 = DB + '-store';
  const q = await context.newPage(); await q.goto(origin + '/tests/browser/harness/idb-seal.html'); await q.waitForFunction('window.__ready === true'); await q.evaluate((n) => window.__open(n), DB2);
  const out = await q.evaluate(async () => {
    const store = window.__mkStore(); const r = {};
    r.cap1 = (await store.capture({ stepId: 'step-1', files: { 'a.js': 'let a = 1;' } })).status;
    await store.recordStep({ stepId: 'step-1', written: [{ path: 'a.js', content: 'let a = 2;' }] });
    await window.__db.seal();
    r.get1 = !!(await store.get('step-1'));
    r.list = (await store.list()).length;
    try { const c = await store.capture({ stepId: 'step-2', files: { 'b.js': 'let b = 1;' } }); r.cap2 = c.status; r.cap2reasons = (c.entries || []).map((e) => e.reason || e.status).join(','); } catch (e) { r.cap2 = 'THREW ' + (e && e.code || e && e.message); }
    r.get2 = !!(await store.get('step-2').catch(() => null));
    const files = { 'a.js': 'let a = 2;' };
    try { const x = await store.restore({ stepId: 'step-1', scope: 'files', files }); r.restoreOk = x.ok; r.restoreWhy = (x.refused || []).map((z) => z.why).join(','); } catch (e) { r.restore = 'THREW ' + (e && e.code || e && e.message); }
    r.filesAfter = JSON.stringify(files);
    await window.__db.unseal();
    const again = await store.restore({ stepId: 'step-1', scope: 'files', files: { 'a.js': 'let a = 2;' } });
    r.restoreUnsealedOk = again.ok;
    return r;
  });
  results.push('INFO store over sealed real IndexedDB: ' + JSON.stringify(out));
  check('store: capture before the seal is complete', out.cap1 === 'complete', out.cap1);
  check('store: reads work while sealed (get, list)', out.get1 === true && out.list === 1);
  check('store: a capture while sealed is refused with the typed sealed error and stores no step', out.cap2 === 'THREW sealed' && out.get2 === false, String(out.cap2));
  check('store: a restore while sealed is refused with the typed sealed error (it writes an undo copy first) and the files are unchanged', out.restore === 'THREW sealed' && out.filesAfter === JSON.stringify({ 'a.js': 'let a = 2;' }), String(out.restore));
  check('store: after the seal is cleared the same restore works', out.restoreUnsealedOk === true);
} catch (e) { failed += 1; results.push('FAIL probe threw :: ' + String(e && e.message)); }
await browser.close(); server.close();
for (const r of results) console.log(r);
console.log(`IDB_SEAL: ${failed ? 'FAIL' : 'PASS'} (${results.length} checks, ${failed} failed)`);
process.exit(failed ? 1 : 0);
