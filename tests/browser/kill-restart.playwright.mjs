#!/usr/bin/env node
// tests/browser/kill-restart.playwright.mjs
// P8 slice 8, the real kill (ADR-P8-06 section 4.7). A page appends numbered records in a loop, one record per transaction, each
// carrying its number, its length and a checksum over its body. The probe waits a RANDOM offset inside the writing window, SIGKILLs
// the whole browser process tree, relaunches on the same profile and asserts three things on the reopened image, not one:
//   1. the store opens and the schema version is the one THIS BUILD knows: the harness runs the real migration before the kill, so
//      the number is the build's own schema version, not the engine's default;
//   2. every record present verifies its own length and checksum - no torn record;
//   3. the records are a PREFIX of the written sequence: 1..k with no gap, k at most the number attempted.
// The offset is logged, so a run that found something can be replayed by pinning it. N repeats, N stated: the default is 20, each
// with a fresh profile and its own offset; FORGE_KILL_REPEATS lowers it for a spot check and the run says how many it did.
// What a kill can lose is the writes since the last completed flush, so a prefix shorter than what was written is the expected
// outcome, not a failure: the probe reports that loss window rather than hiding it. Exits 2 without a browser.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const ROOT = process.cwd();
const HARNESS = '/tests/browser/harness/kill-restart.html';
const REPEATS = Math.max(1, Number(process.env.FORGE_KILL_REPEATS || 20));
const COUNT = Number(process.env.FORGE_KILL_RECORDS || 300);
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
  console.log('KILL_RESTART_BROWSER: PENDING (no browser library or no chrome binary in this environment)');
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

const report = [];
const fail = (m) => report.push(`FAIL: ${m}`);
let failures = 0;
let srv;
try {
  srv = await serve(ROOT);
  for (let run = 1; run <= REPEATS; run += 1) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-kill-restart-'));
    const offsetMs = 20 + Math.floor(Math.random() * 260);   // the window: after the loop starts, inside the flush timer's reach
    let ctx = await chromium.launchPersistentContext(dir, { ...LAUNCH });
    let page = ctx.pages()[0] || await ctx.newPage();
    await page.goto(srv.origin + HARNESS, { waitUntil: 'load' });
    await page.waitForFunction(() => window.__ready || window.__error, null, { timeout: 30000 });
    const first = await page.evaluate(() => ({ ready: window.__ready, error: window.__error }));
    if (first.error || !first.ready) { fail(`run ${run}: the first open failed: ${JSON.stringify(first.error)}`); await ctx.close().catch(() => {}); failures += 1; continue; }
    const known = [first.ready.userVersion];
    await page.evaluate((n) => { window.__loop(n); }, COUNT);
    await page.waitForFunction(() => window.__acked >= 3, null, { timeout: 20000 });
    await new Promise((r) => setTimeout(r, offsetMs));
    const before = await page.evaluate(() => ({ acked: window.__acked, attempted: window.__attempted }));
    spawnSync('pkill', ['-9', '-f', dir], { encoding: 'utf8' });
    try { await ctx.close(); } catch { /* the process is gone */ }

    ctx = await chromium.launchPersistentContext(dir, { ...LAUNCH });
    page = ctx.pages()[0] || await ctx.newPage();
    await page.goto(srv.origin + HARNESS, { waitUntil: 'load' });
    await page.waitForFunction(() => window.__ready || window.__error, null, { timeout: 30000 });
    const second = await page.evaluate(() => ({ ready: window.__ready, error: window.__error }));
    if (second.error || !second.ready) { fail(`run ${run} (offset ${offsetMs} ms): the store does not open after the kill: ${JSON.stringify(second.error)}`); await ctx.close().catch(() => {}); failures += 1; continue; }
    if (first.ready.userVersion !== first.ready.expected) { fail(`run ${run}: the first open is at schema ${first.ready.userVersion}, not the build's ${first.ready.expected}`); failures += 1; }
    if (second.ready.userVersion !== first.ready.expected) { fail(`run ${run} (offset ${offsetMs} ms): the reopened store is at schema ${second.ready.userVersion}/${first.ready.expected}, not the build's ${first.ready.expected}`); failures += 1; }
    const rep = await page.evaluate(() => window.__report());
    const expect = await page.evaluate((n) => Array.from({ length: n }, (_, i) => window.__expect(i + 1)), Math.max(before.attempted, before.acked));
    if (rep.error) fail(`run ${run} (offset ${offsetMs} ms): reading back failed: ${rep.error}`);
    let torn = 0;
    let gapAt = null;
    for (let i = 0; i < rep.rows.length; i += 1) {
      const row = rep.rows[i];
      const want = expect[row.n - 1];
      if (!want || row.len !== want.len || row.sum !== want.sum) torn += 1;
      if (row.n !== i + 1 && gapAt === null) gapAt = { at: i, got: row.n };
    }
    if (torn) fail(`run ${run} (offset ${offsetMs} ms): ${torn} record(s) do not match their own length and checksum - a torn record`);
    if (gapAt) fail(`run ${run} (offset ${offsetMs} ms): the records are not a prefix - gap at position ${gapAt.at}, found record ${gapAt.got}`);
    if (rep.rows.length > before.attempted) fail(`run ${run} (offset ${offsetMs} ms): ${rep.rows.length} records present but only ${before.attempted} were attempted`);
    const kept = rep.rows.length;
    report.push(`run ${String(run).padStart(2)} offset ${String(offsetMs).padStart(3)} ms: acked ${before.acked}, attempted ${before.attempted}, reopened with ${kept} records (lost ${before.attempted - kept}), schema ${second.ready.userVersion}/${first.ready.expected}, backend ${second.ready.backend}`);
    if (torn || gapAt) failures += 1;
    await ctx.close().catch(() => {});
  }
} finally {
  if (srv) srv.server.close();
}

for (const line of report) console.log(line);
const lines = report.filter((l) => l.startsWith('run ')).length;
const lost = report.filter((l) => l.startsWith('run ')).map((l) => Number((l.match(/lost (\d+)/) || [])[1] || 0));
const clean = lost.filter((n) => n === 0).length;
console.log(`KILL_RESTART: ${REPEATS} runs, ${lines} reopened, ${clean} lost nothing, worst loss ${lost.length ? Math.max(...lost) : 0} records`);
if (failures) { console.log('KILL_RESTART: RED'); process.exit(1); }
console.log('KILL_RESTART: PASS');
