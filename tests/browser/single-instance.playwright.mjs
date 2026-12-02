#!/usr/bin/env node
// tests/browser/single-instance.playwright.mjs
// Two tabs, one database. The design (ADR-P8-08 §3) says the second tab must not read a stale copy and quietly lose writes: it
// opens in a named read-only state, in both languages, waits on the exclusive lock, and takes over when the first tab closes.
// This file is the test for that, written before the lock exists on purpose, so its red is evidence and not a later discovery.
//
// It drives the real entry point (/packages/persistence/index.js) through a harness page rather than a copy of the storage
// logic, so a pass cannot come from the test agreeing with itself. Today the module does not exist, so the red is
// `module-missing`; once the package lands the same test fails on behaviour (the second tab opens read-write) until the lock
// is in. Both reds are real; neither is a skip.
//
// Exits 2 when no browser is available (a check that cannot run is reported, never folded into a pass).

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';

const ROOT = process.cwd();
const OUT = '/downloads';
// A mutation run must not overwrite the canonical shot: a probe writes its screenshots on every run, so a mutated run that
// renders the state with a string emptied would replace the evidence with a picture of the defect. FORGE_NO_SHOTS keeps the
// shots of the green run.
const NO_SHOTS = process.env.FORGE_NO_SHOTS === '1';
const WIDTH = 380;
const HEIGHT = 800;
const TAKEOVER_MS = 5000;

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.mjs': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.wasm': 'application/wasm', '.png': 'image/png', '.svg': 'image/svg+xml' };

let chromium = null;
let executablePath = null;
try {
  const pw = await import('playwright-core');
  chromium = pw.chromium;
  for (const p of ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']) if (fs.existsSync(p)) { executablePath = p; break; }
} catch { /* no browser library */ }
if (!chromium || !executablePath) {
  console.log('SINGLE_INSTANCE_BROWSER: PENDING (no browser library or no chrome binary in this environment)');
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

// The state text is asserted here, not read from the module: a probe that takes its expectation from the code under test can
// only prove the code agrees with itself.
const EXPECT = {
  ar: 'هذا التطبيق مفتوح في نافذة أخرى',
  en: 'the app is open in another window',
};

const HARNESS = '/tests/browser/harness/single-instance.html';
const report = [];
const fail = (msg) => { report.push(`FAIL: ${msg}`); };

let browser;
let srv;
try {
  srv = await serve(ROOT);
  browser = await chromium.launch({ headless: true, executablePath, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  // One context, two pages: two tabs of one profile, sharing storage and locks. Two contexts would be two profiles and would
  // prove nothing about two windows of one app.
  const context = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 2 });
  const a = await context.newPage();
  const aErrors = [];
  a.on('pageerror', (e) => aErrors.push(String(e && e.message)));
  await a.goto(srv.origin + HARNESS, { waitUntil: 'load' });
  await a.waitForFunction(() => window.__openResult || window.__openError, null, { timeout: 15000 });

  const aResult = await a.evaluate(() => ({ result: window.__openResult, error: window.__openError }));
  if (aResult.error) {
    fail(`the first tab could not open the database: ${aResult.error}. The entry point /packages/persistence/index.js does not exist yet, so this is the red the design asks for (ADR-P8-08 §3: the second-instance state has no implementation).`);
  } else {
    assert.equal(aResult.result.mode, 'read-write', 'the first tab must hold the database read-write');
    report.push(`first tab: mode=${aResult.result.mode}`);

    const b = await context.newPage();
    const bErrors = [];
    b.on('pageerror', (e) => bErrors.push(String(e && e.message)));
    await b.goto(srv.origin + HARNESS, { waitUntil: 'load' });
    await b.waitForFunction(() => window.__openResult || window.__openError, null, { timeout: 15000 });

    const bResult = await b.evaluate(() => ({
      result: window.__openResult,
      error: window.__openError,
      ar: document.getElementById('ar').textContent.trim(),
      en: document.getElementById('en').textContent.trim(),
    }));
    if (bResult.error) fail(`the second tab errored instead of showing a named state: ${bResult.error}`);
    else {
      if (bResult.result.mode !== 'read-only') fail(`the second tab opened ${bResult.result.mode}; it must be read-only while the first holds the lock (a second read-write tab loses the first tab's writes)`);
      if (bResult.result.reason !== 'another-window') fail(`the second tab's reason is ${JSON.stringify(bResult.result.reason)}; it must name another-window`);
      if (bResult.ar !== EXPECT.ar) fail(`second tab Arabic state is ${JSON.stringify(bResult.ar)}; expected ${JSON.stringify(EXPECT.ar)}`);
      if (bResult.en !== EXPECT.en) fail(`second tab English state is ${JSON.stringify(bResult.en)}; expected ${JSON.stringify(EXPECT.en)}`);
      report.push(`second tab: mode=${bResult.result.mode} reason=${bResult.result.reason} ar="${bResult.ar}" en="${bResult.en}"`);
    }

    // Tab A writes a row through the handle it holds and flushes it to the device. The row is the evidence the takeover
    // re-reads: a tab that took over with the image it read at open would write a stale database over this one.
    await a.evaluate(() => {
      window.__exec('CREATE TABLE IF NOT EXISTS probe (id TEXT PRIMARY KEY, v TEXT NOT NULL)');
      window.__exec("INSERT INTO probe (id, v) VALUES ('row-1', 'written-by-A')");
    });
    await a.evaluate(() => window.__flush());
    report.push('first tab wrote row-1 and flushed it');

    // The state is photographed while it is still the state: after the takeover the text is cleared, so a shot taken later
    // would show an empty box and prove nothing about what the user reads.
    if (!NO_SHOTS) {
      await b.screenshot({ path: path.join(OUT, 'single-instance-380.png') });
      report.push(`shot (read-only state): ${OUT}/single-instance-380.png`);
    }

    // The second tab waits on the lock and takes over by itself when the first closes. A tab that has to be reloaded is not a
    // takeover, it is a dead window the user has to notice.
    await a.close();
    let tookOver = false;
    try {
      await b.waitForFunction(() => window.__openResult && window.__openResult.mode === 'read-write', null, { timeout: TAKEOVER_MS });
      tookOver = true;
    } catch { /* reported below */ }
    if (!tookOver) fail(`the second tab did not take over within ${TAKEOVER_MS} ms of the first tab closing`);
    else {
      report.push('second tab took over after the first closed');
      // The takeover must reopen from the CURRENT image before it accepts a write, so A's row has to be there.
      const seen = await b.evaluate(() => {
        try { return { rows: window.__rows("SELECT v FROM probe WHERE id = 'row-1'") }; } catch (e) { return { error: String(e && e.message) }; }
      });
      if (seen.error) fail(`after takeover the second tab could not read: ${seen.error}`);
      else if (!seen.rows || !seen.rows.length || seen.rows[0][0] !== 'written-by-A') {
        fail(`after takeover the second tab read ${JSON.stringify(seen.rows)}; it must see the first tab's row (a takeover that keeps its open-time image writes a stale database over the fresh one)`);
      } else report.push("second tab reads the first tab's row after takeover");
    }

    if (!NO_SHOTS) {
      await b.screenshot({ path: path.join(OUT, 'single-instance-takeover-380.png') });
      report.push(`shot (after takeover): ${OUT}/single-instance-takeover-380.png`);
    }
    if (bErrors.length) fail(`second tab page errors: ${bErrors.join(' | ')}`);
  }
  if (aErrors.length) fail(`first tab page errors: ${aErrors.join(' | ')}`);
} finally {
  if (browser) await browser.close();
  if (srv) srv.server.close();
}

for (const line of report) console.log(line);
if (report.some((l) => l.startsWith('FAIL'))) { console.log('SINGLE_INSTANCE: RED'); process.exit(1); }
console.log('SINGLE_INSTANCE: PASS');
