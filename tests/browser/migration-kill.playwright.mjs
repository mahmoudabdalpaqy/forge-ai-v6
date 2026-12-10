#!/usr/bin/env node
// tests/browser/migration-kill.playwright.mjs
// P8 slice 8, the last kill point: a kill INSIDE a migration's steps (ADR-P8-06 section 4.7). The build's own schema has a single
// step, so a random offset in a loop-sized window would almost never land inside one. The design's answer is a larger fixture, and
// that is what this probe uses: tests/browser/harness/migration-kill.html hands the REAL migration runner a synthetic migration of
// four steps over a table of thousands of rows, each step rewriting every row and appending a marker, with the version recorded
// last inside the same transaction. The widening lives in the fixture; no production code changes.
//
// The assertions on the reopened store are the design's, not a count:
//   1. the store opens;
//   2. the version is a step boundary - one of 1..5 - never a number no step records;
//   3. no partial step: every row carries the same v, that v equals the version, and the log holds exactly the steps up to it. A
//      step interrupted half way would leave rows at two different values, which is what this catches.
// A reopen at the OLD version is a correct outcome: the store flushes as a whole image, so a kill before the next flush loses the
// migration entirely rather than half-applying it. The probe reports which version it found rather than hiding it.
// The first thing it does is one uninterrupted run, so the per-step durations are measured and the share of the window that lies
// inside a step is stated instead of assumed. Exits 2 without a browser.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const ROOT = process.cwd();
const TRIGGER = Number(process.env.FORGE_MIG_TRIGGER || 20);
const CONTROL = process.env.FORGE_MIG_CONTROL || null;   // 'half' runs the positive control: the assertion must fire
const HARNESS = `/tests/browser/harness/migration-kill.html?trigger=${TRIGGER}${CONTROL === 'half' ? '&half=1' : ''}`;
const REPEATS = Math.max(1, Number(process.env.FORGE_MIG_REPEATS || 20));
const ROWS = Number(process.env.FORGE_MIG_ROWS || 20000);
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.wasm': 'application/wasm', '.json': 'application/json', '.css': 'text/css' };

let chromium = null;
let executablePath = null;
try {
  const pw = await import('playwright-core');
  chromium = pw.chromium;
  for (const p of ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']) if (fs.existsSync(p)) { executablePath = p; break; }
} catch { /* no browser library */ }
if (chromium && !executablePath) { try { executablePath = chromium.executablePath(); } catch { /* registry browser not installed */ } }
const FORGE_CHANNEL = process.env.FORGE_BROWSER_CHANNEL || null;
if (!chromium || (!executablePath && !FORGE_CHANNEL)) {
  console.log('MIGRATION_KILL_BROWSER: PENDING (no browser library or no chrome binary in this environment)');
  process.exit(2);
}
const LAUNCH = { headless: true, ...(FORGE_CHANNEL ? { channel: FORGE_CHANNEL } : { executablePath }), args: ['--no-sandbox', '--disable-dev-shm-usage'] };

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

async function openPage(origin, dir) {
  const ctx = await chromium.launchPersistentContext(dir, { ...LAUNCH });
  const page = ctx.pages()[0] || await ctx.newPage();
  await page.goto(origin + HARNESS, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__ready || window.__error, null, { timeout: 30000 });
  const state = await page.evaluate(() => ({ ready: window.__ready, error: window.__error }));
  return { ctx, page, state };
}

const report = [];
let failures = 0;
let srv;
try {
  srv = await serve(ROOT);

  // One uninterrupted run, for the timing the offsets are drawn against. The control does not need it.
  let timing = { total: 0, spans: [] };
  if (!CONTROL) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-migration-timing-'));
    const { ctx, page, state } = await openPage(srv.origin, dir);
    if (state.error || !state.ready) { console.log(`MIGRATION_KILL: RED - the timing run did not open: ${JSON.stringify(state.error)}`); await ctx.close().catch(() => {}); process.exit(1); }
    await page.evaluate((n) => window.__prepare(n), ROWS);
    const done = await page.evaluate(() => window.__runMigration());
    const after = await page.evaluate(() => window.__report());
    report.push(`timing: fixture ${ROWS} rows, flush trigger ${TRIGGER} writes, steps 2..5, migration ${done.total} ms, per step ${JSON.stringify(done.spans)} ms, version after ${after.version}, distinct v ${JSON.stringify(after.distinct)}, log ${JSON.stringify(after.log)}`);
    if (!done || done.error) { console.log(`MIGRATION_KILL: RED - the timing migration failed: ${JSON.stringify(done)}`); await ctx.close().catch(() => {}); process.exit(1); }
    timing = done;
    await ctx.close().catch(() => {});
  }
  const insideShare = timing.total > 0 ? Math.round((timing.spans.reduce((a, b) => a + b, 0) / timing.total) * 100) : 0;
  report.push(`window: ${timing.total} ms from the first step to the last commit; the step bodies are ${insideShare}% of it, so a random offset in the window lands inside a step that share of the time`);

  for (let run = 1; run <= REPEATS; run += 1) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-migration-kill-'));
    const offsetMs = 1 + Math.floor(Math.random() * Math.max(2, Math.round(timing.total * 1.2)));
    const { ctx: ctx1, page: page1, state: first } = await openPage(srv.origin, dir);
    if (first.error || !first.ready) { report.push(`FAIL: run ${run}: the first open failed: ${JSON.stringify(first.error)}`); await ctx1.close().catch(() => {}); failures += 1; continue; }
    const prepared = await page1.evaluate((n) => window.__prepare(n), ROWS);
    // Fire the migration without waiting for it: the kill has to land while it is running.
    if (CONTROL) {
      // The control leaves a half-applied step in the store on purpose, with no kill: what is being tested is the assertion.
      await page1.evaluate(() => window.__runMigration());
      await ctx1.close().catch(() => {});
    } else {
      await page1.evaluate(() => window.__startLater(5));
      await new Promise((r) => setTimeout(r, 5 + offsetMs));
      spawnSync('pkill', ['-9', '-f', dir], { encoding: 'utf8' });
      try { await ctx1.close(); } catch { /* the process is gone */ }
    }

    const { ctx: ctx2, page: page2, state: second } = await openPage(srv.origin, dir);
    if (second.error || !second.ready) { report.push(`FAIL: run ${run} (offset ${offsetMs} ms): the store does not open after the kill: ${JSON.stringify(second.error)}`); await ctx2.close().catch(() => {}); failures += 1; continue; }
    const rep = await page2.evaluate(() => window.__report());
    await ctx2.close().catch(() => {});
    const line = `run ${String(run).padStart(2)} offset ${String(offsetMs).padStart(4)} ms: reopened at version ${rep.version}, rows ${rep.rows}/${prepared.rows}, distinct v ${JSON.stringify(rep.distinct)}, log ${JSON.stringify(rep.log)}`;
    report.push(line);
    if (rep.error) { report.push(`FAIL: run ${run}: reading back failed: ${rep.error}`); failures += 1; continue; }
    if (rep.version === null || rep.version < 1 || rep.version > 1 + 4) { report.push(`FAIL: run ${run} (offset ${offsetMs} ms): version ${rep.version} is not a step boundary`); failures += 1; continue; }
    if (rep.rows !== prepared.rows) { report.push(`FAIL: run ${run} (offset ${offsetMs} ms): ${rep.rows} rows after the kill, ${prepared.rows} before`); failures += 1; continue; }
    if (rep.distinct.length !== 1) { report.push(`FAIL: run ${run} (offset ${offsetMs} ms): the rows carry ${rep.distinct.length} different values - a step was applied half way`); failures += 1; continue; }
    if (rep.distinct[0].v !== rep.version) { report.push(`FAIL: run ${run} (offset ${offsetMs} ms): every row says ${rep.distinct[0].v} but the version says ${rep.version}`); failures += 1; continue; }
    const wantLog = [];
    for (let k = 2; k <= rep.version; k += 1) wantLog.push(k);
    if (JSON.stringify(rep.log) !== JSON.stringify(wantLog)) { report.push(`FAIL: run ${run} (offset ${offsetMs} ms): the log is ${JSON.stringify(rep.log)}, the steps up to version ${rep.version} are ${JSON.stringify(wantLog)}`); failures += 1; continue; }
  }
} finally {
  if (srv) srv.server.close();
}

for (const line of report) console.log(line);
const runs = report.filter((l) => l.startsWith('run '));
const atOld = runs.filter((l) => /version 1,/.test(l)).length;
const atNew = runs.filter((l) => /version 5,/.test(l)).length;
const mid = runs.length - atOld - atNew;
// An intermediate version is counted but not expected: the runner's loop over the steps never yields, so no flush can land
// between two steps and the persisted image is either the one before the migration or the one after it. Both are correct
// outcomes; a partial step is the failure.
console.log(`MIGRATION_KILL: ${REPEATS} runs, ${runs.length} reopened, ${atNew} at the final version, ${mid} at an intermediate step, ${atOld} still at the old version`);
if (CONTROL === 'half') {
  // The control run must go red: if it passes, the assertion is not looking at the rows and the green runs mean nothing.
  if (failures) { console.log('MIGRATION_KILL CONTROL: the no-partial-step assertion fired on a half-applied step, as designed'); process.exit(0); }
  console.log('MIGRATION_KILL CONTROL: the assertion did NOT fire on a half-applied step - the check is dead');
  process.exit(1);
}
if (failures) { console.log('MIGRATION_KILL: RED'); process.exit(1); }
console.log('MIGRATION_KILL: PASS');
