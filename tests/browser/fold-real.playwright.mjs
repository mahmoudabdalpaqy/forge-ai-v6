#!/usr/bin/env node
// tests/browser/fold-real.playwright.mjs
// The whole snapshot fold on a REAL IndexedDB in real Chrome: old store -> new store, a seal that refuses a second tab while the fold
// is stopped mid-flight, a tab killed at a chosen point and a fresh tab resuming, and the delete's own atomic check.
// What the browser CAN do here: close a tab (page.close(), no beforeunload) while the fold is parked at a named hook, or between the
// old database being emptied and deleted. What it can NOT do: kill the browser process at an arbitrary instruction, and the new
// database here is a memory target whose flushed image is kept in localStorage, not the SQL database. Exits 2 without a browser.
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
if (!chromium || (!executablePath && !FORGE_CHANNEL)) { console.log('FOLD_REAL: PENDING (no browser)'); process.exit(2); }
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
const tab = async () => { const p = await context.newPage(); await p.goto(origin + '/tests/browser/harness/fold-real.html'); await p.waitForFunction('window.__ready === true'); return p; };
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
  // Run 4: another tab holds a connection open: blocked, nothing emptied, then finishes after it closes
  {
    const [name, key] = await fresh('block');
    const B = await tab(); await B.evaluate((n) => window.__holdRaw(n), name); // a connection that never lets go (the adapter now yields, so it would not block)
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
console.log(`FOLD_REAL: ${failed ? 'FAIL' : 'PASS'} (${results.length} checks, ${failed} failed)`);
process.exit(failed ? 1 : 0);
