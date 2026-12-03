#!/usr/bin/env node
// tests/browser/fold-kv.playwright.mjs
// The whole snapshot fold on a REAL IndexedDB in real Chrome: old store -> new store, a seal that refuses a second tab while the fold
// is stopped mid-flight, a tab killed at a chosen point and a fresh tab resuming, and the delete's own atomic check.
// What the browser CAN do here: close a tab (page.close(), no beforeunload) while the fold is parked at a named hook, or between the
// old database being emptied and deleted. What it can NOT do: kill the browser process at an arbitrary instruction, and the new
// database is the real key store (IndexedDB 'forge.kv'-shaped, one database per run), not a SQL database: the browser has none. Exits 2 without a browser.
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
if (!chromium || (!executablePath && !FORGE_CHANNEL)) { console.log('FOLD_KV: PENDING (no browser)'); process.exit(2); }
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
const tab = async () => { const p = await context.newPage(); await p.goto(origin + '/tests/browser/harness/fold-kv.html'); await p.waitForFunction('window.__ready === true'); return p; };
const park = async (p, name, key, at) => { p.evaluate(([n, k, a]) => window.__fold(n, k, a), [name, key, at]).catch(() => 'killed'); await p.waitForFunction((a) => window.__stopped === a, at, { timeout: 15000 }); };
const stamp = Date.now();
try {
  const A = await tab();
  const fresh = async (tag) => { const name = `old-${tag}-${stamp}`; await A.evaluate((n) => window.__seed(n), name); return [name, `t-${tag}-${stamp}`]; };

  // Run 1: sealed mid-flight, second tab refused, tab killed, fresh tab finishes
  {
    const [name, key] = await fresh('kill');
    const P = await tab(); await park(P, name, key, 'after-seal');
    const B = await tab();
    check('run1: with the fold parked after the seal, a write from a second tab is refused', (await B.evaluate(([n]) => window.__tryWrite(n, 'journal', { id: 'late', stepId: 'x', at: 9 }), [name])) === 'refused:sealed');
    await P.close();
    check('run1: the old database is still there and sealed after the tab died', (await B.evaluate((n) => window.__state(n), name)).exists === true);
    const C = await tab();
    const res = await C.evaluate(([n, k]) => window.__fold(n, k, null), [name, key]);
    check('run1: a fresh tab resumes to done', res.state === 'done' && res.note === 'deleted', JSON.stringify(res).slice(0, 120));
    check('run1: the old database is gone', (await C.evaluate((n) => window.__state(n), name)).exists === false);
    const sum = await C.evaluate((k) => window.__targetSummary(k), key);
    check('run1: the new store holds 2 blobs, 2 snapshots, 1 restore record and the fold markers', sum && sum.artifacts === 2 && sum.snapshots === 2 && sum.restoreLog === 1 && sum.meta.includes('fold:cleaned') && sum.meta.includes('fold:cutover'), JSON.stringify(sum));
    check('run1: the cutover callback ran once across both tabs', (await C.evaluate(() => localStorage.getItem('cutoverCalls'))) === '1');
    await C.close(); await B.close();
  }
  // Run 2: a RAW write (a tab that never checks the seal) between fold.complete and the delete is caught inside the delete
  {
    const [name, key] = await fresh('raw');
    const P = await tab(); await park(P, name, key, 'after-complete');
    const B = await tab();
    check('run2: a raw write lands in the sealed old database (the seal cannot stop code that does not look)', (await B.evaluate(([n]) => window.__rawWrite(n, 'journal', { id: 'raw', stepId: 'x', at: 9 }), [name])) === 'landed');
    await P.close();
    const C = await tab();
    const res = await C.evaluate(([n, k]) => window.__fold(n, k, null), [name, key]);
    check('run2: the resume refuses and names the store', res.state === 'refused' && res.reason === 'old-changed-after-cutover' && res.stores.includes('journal'), JSON.stringify(res).slice(0, 140));
    const st = await C.evaluate((n) => window.__state(n), name);
    check('run2: the old database is kept whole (not emptied, not deleted)', st.exists === true && st.stores.length === 4, JSON.stringify(st));
    await C.close(); await B.close();
  }
  // Run 3: killed between emptying the old database and deleting it
  {
    const [name, key] = await fresh('empty');
    const P = await tab(); await park(P, name, key, 'after-empty');
    const B = await tab();
    const st = await B.evaluate((n) => window.__state(n), name);
    check('run3: parked between empty and delete: the database exists with no object stores', st.exists === true && st.stores.length === 0, JSON.stringify(st));
    await P.close();
    const C = await tab();
    const res = await C.evaluate(([n, k]) => window.__fold(n, k, null), [name, key]);
    check('run3: the resume finishes: done, deleted', res.state === 'done' && res.note === 'deleted', JSON.stringify(res).slice(0, 120));
    check('run3: the old database is gone', (await C.evaluate((n) => window.__state(n), name)).exists === false);
    await C.close(); await B.close();
  }
  // Run 4: a connection that does not listen for a version change (an old cached bundle) blocks: nothing emptied, then finishes after it closes
  {
    const [name, key] = await fresh('block');
    const B = await tab(); await B.evaluate((n) => window.__holdRaw(n), name);
    const C = await tab();
    const res = await C.evaluate(([n, k]) => window.__fold(n, k, null), [name, key]);
    check('run4: a connection that never lets go, in another tab, gives blocked', res.state === 'blocked', JSON.stringify(res).slice(0, 120));
    await B.evaluate(() => window.__release());
    await new Promise((r) => setTimeout(r, 300));
    const st = await C.evaluate((n) => window.__state(n), name);
    check('run4: the old database is intact (4 stores) after the blocked attempt', st.exists === true && st.stores.length === 4, JSON.stringify(st));
    const D = await tab();
    const res2 = await D.evaluate(([n, k]) => window.__fold(n, k, null), [name, key]);
    check('run4: after the other tab closes, the resume is done', res2.state === 'done', JSON.stringify(res2).slice(0, 120));
    await B.close(); await C.close(); await D.close();
  }
  // Run 6: the app's own adapter, open in ANOTHER tab, lets go when the version change asks, so it never blocks and never leaves a queued request
  {
    const [name, key] = await fresh('yield');
    const B = await tab(); await B.evaluate((n) => window.__hold(n), name);
    const C = await tab();
    const res = await C.evaluate(([n, k]) => window.__fold(n, k, null), [name, key]);
    check('run6: another tab\'s adapter yields to the version change and the fold is done', res.state === 'done', JSON.stringify(res).slice(0, 120));
    const afterMove = await Promise.race([B.evaluate(() => window.__heldWrite('journal', { id: 'z', at: 1 })), new Promise((r) => setTimeout(() => r('HUNG'), 3000))]);
    check('run6: that tab\'s next write says the store moved (typed), it does not hang, and it does not recreate the deleted database', afterMove === 'failed:moved' && (await C.evaluate((n) => window.__state(n), name)).exists === false, String(afterMove));
    await B.close(); await C.close();
  }
  // Run 9: another tab's version change that is aborted (a refused fold leaves exactly this): the first tab comes back by itself
  {
    const [name] = await fresh('reopen');
    const B = await tab(); await B.evaluate((n) => window.__hold(n), name);
    const C = await tab();
    const bump = await C.evaluate((n) => window.__bumpAbort(n), name);
    const w = await Promise.race([B.evaluate(() => window.__heldWrite('journal', { id: 'z', at: 1 })), new Promise((r) => setTimeout(() => r('HUNG'), 3000))]);
    check('run9: after another tab\'s aborted version change the first tab\'s next write reopens and lands (it does not stay silent)', bump === 'aborted' && w === 'written', `${bump} ${w}`);
    const w2 = await B.evaluate(() => window.__heldWrite('journal', { id: 'y', at: 2 }));
    check('run9: and keeps working afterwards', w2 === 'written', String(w2));
    await B.close(); await C.close();
  }
  // Run 7: the fold is not startable while THIS page holds its adapter open: refused before anything is written, then runs once it is closed
  {
    const [name, key] = await fresh('own');
    const C = await tab(); await C.evaluate((n) => window.__hold(n), name);
    const res = await C.evaluate(([n, k]) => window.__fold(n, k, null), [name, key]);
    check('run7: with the page\'s own adapter open the fold refuses to start', res.state === 'refused' && res.reason === 'open-connection', JSON.stringify(res).slice(0, 120));
    const st = await C.evaluate((n) => window.__state(n), name);
    check('run7: the old database is whole and was not sealed or touched (version 1, 4 stores)', st.exists === true && st.version === 1 && st.stores.length === 4, JSON.stringify(st));
    await C.evaluate(() => window.__release());
    const res2 = await C.evaluate(([n, k]) => window.__fold(n, k, null), [name, key]);
    check('run7: once the adapter is closed the fold runs to done', res2.state === 'done', JSON.stringify(res2).slice(0, 120));
    await C.close();
  }
  // Run 8: a store the fold does not know, holding a record, is refused inside the delete and kept
  {
    const [name, key] = await fresh('extra');
    const C = await tab();
    await C.evaluate((n) => new Promise((res, rej) => { const r = indexedDB.open(n, 2); r.onupgradeneeded = () => { r.result.createObjectStore('extra', { keyPath: 'id' }).put({ id: 'x1', v: 'other data' }); }; r.onsuccess = () => { r.result.close(); res(true); }; r.onerror = () => rej(r.error); }), name);
    const res = await C.evaluate(([n, k]) => window.__fold(n, k, null), [name, key]);
    check('run8: an unknown store holding a record is refused as unknown-store (not as a change after the manifest) and named', res.state === 'refused' && res.reason === 'unknown-store' && res.stores.includes('extra'), JSON.stringify(res).slice(0, 140));
    const st = await C.evaluate((n) => window.__state(n), name);
    check('run8: the old database is kept with its extra store', st.exists === true && st.stores.includes('extra'), JSON.stringify(st));
    // The way out: the same fold, rerun with the choice to keep what it does not know. No hand editing of any database.
    const res2 = await C.evaluate(([n, k]) => window.__fold(n, k, null, true), [name, key]);
    check('run8: rerun with keepUnknown finishes: done, kept-unknown-stores', res2.state === 'done' && res2.note === 'kept-unknown-stores', JSON.stringify(res2).slice(0, 140));
    const st2 = await C.evaluate((n) => window.__state(n), name);
    check('run8: the fold\'s four stores are gone and the unknown store is still there with its record', st2.exists === true && st2.stores.length === 1 && st2.stores[0] === 'extra', JSON.stringify(st2));
    const rec = await C.evaluate((n) => new Promise((res) => { const r = indexedDB.open(n); r.onsuccess = () => { const q = r.result.transaction('extra').objectStore('extra').get('x1'); q.onsuccess = () => { r.result.close(); res(q.result); }; }; }), name);
    check('run8: the unknown store\'s record is intact', rec && rec.v === 'other data', JSON.stringify(rec));
    await C.close();
  }
  // Runs 10-12: the reviewer's "where a real person gets hurt" cases around an unknown store. Observed first, then pinned.
  const addExtra = (C, n) => C.evaluate((n) => new Promise((res, rej) => { const r = indexedDB.open(n, 2); r.onupgradeneeded = () => { r.result.createObjectStore('extra', { keyPath: 'id' }).put({ id: 'x1', v: 'other data' }); }; r.onsuccess = () => { r.result.close(); res(true); }; r.onerror = () => rej(r.error); }), n);
  const count = (C, n, store) => C.evaluate(([n, store]) => new Promise((res) => { const r = indexedDB.open(n); r.onsuccess = () => { const q = r.result.transaction(store).objectStore(store).count(); q.onsuccess = () => { r.result.close(); res(q.result); }; }; }), [n, store]);
  // Run 10: a refused step aborts the version change: nothing is deleted, the version does not move, the four stores keep every record
  {
    const [name, key] = await fresh('abort');
    const C = await tab(); await addExtra(C, name);
    const before = await C.evaluate((n) => window.__state(n), name);
    const counts0 = [await count(C, name, 'blobs'), await count(C, name, 'snapshots'), await count(C, name, 'journal')];
    const res = await C.evaluate(([n, k]) => window.__fold(n, k, null), [name, key]);
    const after = await C.evaluate((n) => window.__state(n), name);
    const counts1 = [await count(C, name, 'blobs'), await count(C, name, 'snapshots'), await count(C, name, 'journal')];
    check('run10: the refusal aborts the version change: same version, all five stores', res.reason === 'unknown-store' && after.version === before.version && after.stores.length === 5, JSON.stringify({ before, after, reason: res.reason }));
    check('run10: every record of the four stores is still there after the refusal', JSON.stringify(counts0) === JSON.stringify(counts1) && counts0[0] === 2, JSON.stringify([counts0, counts1]));
    await C.close();
  }
  // Run 11: after a keepUnknown fold: the new store has everything, the unknown record is readable, a RERUN is clean, and the app's adapter on that database says moved instead of recreating or hanging
  {
    const [name, key] = await fresh('keep');
    const C = await tab(); await addExtra(C, name);
    await C.evaluate(([n, k]) => window.__fold(n, k, null), [name, key]);
    const res = await C.evaluate(([n, k]) => window.__fold(n, k, null, true), [name, key]);
    const sum = await C.evaluate((k) => window.__targetSummary(k), key);
    check('run11: keepUnknown fold is done and the new store holds the history', res.state === 'done' && sum && sum.artifacts === 2 && sum.snapshots === 2, JSON.stringify(res).slice(0, 100) + JSON.stringify(sum).slice(0, 120));
    check('run11: the unknown record is readable in the old database after the fold', (await count(C, name, 'extra')) === 1);
    const again = await C.evaluate(([n, k]) => window.__fold(n, k, null, true), [name, key]);
    check('run11: a rerun after the fold is clean (not refused as changed, not an error)', again.state === 'done', JSON.stringify(again).slice(0, 160));
    const rerunNoKeep = await C.evaluate(([n, k]) => window.__fold(n, k, null), [name, key]);
    check('run11: a rerun WITHOUT keepUnknown does not trap him: it is done or says unknown-store, never a changed-after-manifest', rerunNoKeep.state === 'done' || rerunNoKeep.reason === 'unknown-store', JSON.stringify(rerunNoKeep).slice(0, 160));
    const adapter = await C.evaluate((n) => import('/packages/snapshots/idb.js').then(async (m) => { try { const d = await m.openSnapshotDb({ name: n }); try { await d.put('blobs', { id: 'z', sha256: 'z', text: 'z', bytes: 1 }); return 'written'; } catch (e) { return 'put-failed:' + (e && e.code); } finally { d.close(); } } catch (e) { return 'open-failed:' + (e && e.code); } }), name);
    console.log('   observed: the app adapter on the kept database ->', adapter);
    // The kept database opens as a store whose calls fail with code 'kept' (it used to fail with NO code).
    check('run11: the app adapter on the kept database fails with code kept, not undefined', adapter === 'put-failed:kept', adapter);
    await C.close();
  }
  // Run 12: crash resume with an unknown store still there (isEmptied() cannot be true while it exists)
  {
    const [name, key] = await fresh('resume');
    const P = await tab(); await addExtra(P, name);
    // park with keepUnknown at the hook before the delete
    P.evaluate(([n, k]) => window.__fold(n, k, 'before-delete', true), [name, key]).catch(() => 'killed');
    await P.waitForFunction(() => window.__stopped === 'before-delete', null, { timeout: 15000 });
    await P.close();
    const C = await tab();
    const stMid = await C.evaluate((n) => window.__state(n), name);
    const resNo = await C.evaluate(([n, k]) => window.__fold(n, k, null), [name, key]);
    check('run12: after the crash, resuming WITHOUT keepUnknown says unknown-store (he can still choose)', resNo.state === 'refused' && resNo.reason === 'unknown-store', JSON.stringify(resNo).slice(0, 160) + JSON.stringify(stMid));
    const resYes = await C.evaluate(([n, k]) => window.__fold(n, k, null, true), [name, key]);
    check('run12: resuming WITH keepUnknown finishes: done', resYes.state === 'done', JSON.stringify(resYes).slice(0, 160));
    check('run12: the unknown record survived the crash and the resume', (await count(C, name, 'extra')) === 1);
    await C.close();
  }
  // Run 5: a raw write lands AFTER the fold's last look and BEFORE the delete (the window a check-then-delete cannot close)
  {
    const [name, key] = await fresh('inside');
    const C = await tab();
    const res = await C.evaluate(([n, k]) => window.__fold(n, k, 'write-before-delete'), [name, key]);
    check('run5: a write landing after the last look and before the delete is caught inside the delete', res.state === 'refused' && res.reason === 'old-changed-after-cutover' && res.stores.includes('journal'), JSON.stringify(res).slice(0, 140));
    const st = await C.evaluate((n) => window.__state(n), name);
    check('run5: the old database is kept whole, with the late write in it', st.exists === true && st.stores.length === 4, JSON.stringify(st));
    await C.close();
  }
} catch (e) { failed += 1; results.push('FAIL probe threw :: ' + String(e && e.stack || e).slice(0, 400)); }
await browser.close(); server.close();
for (const r of results) console.log(r);
console.log(`FOLD_KV: ${failed ? 'FAIL' : 'PASS'} (${results.length} checks, ${failed} failed)`);
process.exit(failed ? 1 : 0);
