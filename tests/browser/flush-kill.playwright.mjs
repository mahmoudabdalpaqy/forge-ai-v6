#!/usr/bin/env node
// tests/browser/flush-kill.playwright.mjs
// Kill the renderer part-way through a run of writes and ask the saved image two questions: does it open at all (no torn image),
// and are the rows it holds a prefix of the writes (1..k with no gaps) rather than a set with holes?
// The handle flushes every 5 writes with a 60 s timer, so only the write trigger can flush inside the window. Rows written after
// the last completed flush are LOST - that is the loss window, printed, not hidden. Exits 2 without a browser.
import http from 'node:http';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const HARNESS = '/tests/browser/harness/flush-kill.html';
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
  console.log('FLUSH_KILL_BROWSER: PENDING (no browser library or no chrome binary in this environment)');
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

const report = [];
const fail = (m) => report.push(`FAIL: ${m}`);
let browser;
let srv;
try {
  srv = await serve(ROOT);
  // A persistent profile on disk, so the store outlives the browser process: the kill is a real one and the restart reads
  // what the killed process left behind.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-flush-kill-'));
  browser = await chromium.launchPersistentContext(dir, { headless: true, ...(FORGE_CHANNEL ? { channel: FORGE_CHANNEL } : { executablePath }), args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const page = browser.pages()[0] || await browser.newPage();
  await page.goto(srv.origin + HARNESS, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__ready || window.__error, null, { timeout: 30000 });
  const first = await page.evaluate(() => ({ ready: window.__ready, error: window.__error }));
  if (first.error) fail(`the first load could not open the database: ${first.error}`);
  else {
    if (first.ready.mode !== 'read-write') fail(`the first load opened ${first.ready.mode}, not read-write`);
    await page.evaluate(() => { window.__loop(400); });
    await page.waitForFunction(() => window.__wrote >= 25, null, { timeout: 30000 });
    const wroteAtCrash = await page.evaluate(() => window.__wrote);
    report.push(`wrote ${wroteAtCrash} rows, flush every 5 writes, then killed the browser process`);
    // The kill: SIGKILL on every process holding this profile. No beforeunload, no close handler, no flush anyone can call.
    const killed = spawnSync('pkill', ['-9', '-f', dir], { encoding: 'utf8' });
    report.push(`pkill -9 on the profile: status ${killed.status}`);
    await new Promise((r) => setTimeout(r, 1500));
    try { await browser.close(); } catch { /* the process is gone */ }
    browser = null;

    browser = await chromium.launchPersistentContext(dir, { headless: true, ...(FORGE_CHANNEL ? { channel: FORGE_CHANNEL } : { executablePath }), args: ['--no-sandbox', '--disable-dev-shm-usage'] });
    const after = browser.pages()[0] || await browser.newPage();
    await after.goto(srv.origin + HARNESS, { waitUntil: 'load' });
    await after.waitForFunction(() => window.__ready || window.__error, null, { timeout: 30000 });
    const second = await after.evaluate(() => ({ ready: window.__ready, error: window.__error }));
    if (second.error) fail(`the image does not open after the kill: ${second.error}`);
    else {
      report.push(`the image opens after the kill in ${second.ready.mode}`);
      const ids = await after.evaluate(() => window.__read());
      const k = ids.length;
      const contiguous = ids.every((v, i) => Number(v) === i + 1);
      report.push(`rows present: ${k} (1..${k}), written before the kill: ${wroteAtCrash}, lost: ${wroteAtCrash - k}`);
      if (!contiguous) fail(`the rows present are not a prefix: ${JSON.stringify(ids.slice(0, 12))}${k > 12 ? '...' : ''}`);
      if (k > wroteAtCrash) fail(`the image holds ${k} rows but only ${wroteAtCrash} were written before the kill`);
      if (k < 1) fail('no flush landed before the kill: the write trigger did not run, so this probe proves nothing');
      if (k >= wroteAtCrash) report.push('note: every row written before the kill is present, so this run did not land inside the loss window');
      else report.push(`the loss window: ${wroteAtCrash - k} rows written after the last completed flush are gone`);
    }
  }
} finally {
  if (browser) await browser.close().catch(() => {});
  if (srv) srv.server.close();
}

for (const line of report) console.log(line);
if (report.some((l) => l.startsWith('FAIL'))) { console.log('FLUSH_KILL: RED'); process.exit(1); }
console.log('FLUSH_KILL: PASS');
