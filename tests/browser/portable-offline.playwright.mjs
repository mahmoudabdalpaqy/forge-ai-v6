#!/usr/bin/env node
// tests/browser/portable-offline.playwright.mjs
// P9's offline question for the portable folder (ADR-P9-01): the user may open it on a train, or on a PC whose network is
// locked down. The app cannot answer a model offline, and it must not pretend to: what it must do is open, draw itself, and say
// something true instead of hanging on a request that will never land.
//
// It asserts, with the browser put offline before the first navigation:
//   1. the page still boots from file:// - nav drawn, chat log drawn, no uncaught error;
//   2. it does so without waiting on the network: the boot is timed, and a boot that only completes when a request times out is
//      a failure here, not a slow pass;
//   3. whatever the status line says is recorded, so the report can show what the user would read offline.
// Exits 2 without a browser.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = process.cwd();
const INDEX = process.env.FORGE_PORTABLE_INDEX || 'dist/index.html';
const PAGE = 'file://' + path.resolve(ROOT, INDEX);
const BOOT_BUDGET_MS = Number(process.env.FORGE_OFFLINE_BOOT_MS || 8000);

let chromium = null;
let executablePath = null;
try {
  const pw = await import('playwright-core');
  chromium = pw.chromium;
  for (const p of ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']) if (fs.existsSync(p)) { executablePath = p; break; }
} catch { /* no browser library */ }
const FORGE_CHANNEL = process.env.FORGE_BROWSER_CHANNEL || null;
if (!chromium || (!executablePath && !FORGE_CHANNEL)) {
  console.log('PORTABLE_OFFLINE_BROWSER: PENDING (no browser library or no chrome binary in this environment)');
  process.exit(2);
}
const LAUNCH = { headless: true, ...(FORGE_CHANNEL ? { channel: FORGE_CHANNEL } : { executablePath }), args: ['--no-sandbox', '--disable-dev-shm-usage'] };

const out = [];
let failures = 0;
const fail = (m) => { out.push(`FAIL: ${m}`); failures += 1; };

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-offline-'));
let ctx;
try {
  ctx = await chromium.launchPersistentContext(dir, { ...LAUNCH, viewport: { width: 420, height: 860 } });
  const page = ctx.pages()[0] || await ctx.newPage();
  const pageErrors = [];
  const failedRequests = [];
  page.on('pageerror', (e) => pageErrors.push(String((e && e.message) || e)));
  page.on('requestfailed', (r) => failedRequests.push(`${r.url().slice(0, 80)} (${(r.failure() || {}).errorText || 'failed'})`));

  // Offline BEFORE the first navigation, so nothing can be answered from the network during boot.
  await ctx.setOffline(true);
  const t0 = Date.now();
  await page.goto(PAGE, { waitUntil: 'load' });
  await page.waitForFunction(() => document.querySelectorAll('#nav button').length >= 5 && document.querySelectorAll('#log .msg').length >= 1, null, { timeout: BOOT_BUDGET_MS });
  const bootMs = Date.now() - t0;
  const state = await page.evaluate(() => ({
    navButtons: document.querySelectorAll('#nav button').length,
    logLines: document.querySelectorAll('#log .msg').length,
    logText: (document.querySelector('#log .msg') || {}).textContent || '',
    status: (document.querySelector('#stat') || {}).textContent || '',
  }));
  out.push(`offline boot from ${INDEX}: ${bootMs} ms, nav ${state.navButtons} buttons, chat log ${state.logLines} line(s)`);
  out.push(`status line offline: ${JSON.stringify(state.status.trim().slice(0, 200))}`);
  out.push(`first chat line offline: ${JSON.stringify(state.logText.trim().slice(0, 160))}`);
  if (bootMs > BOOT_BUDGET_MS) fail(`the page needed ${bootMs} ms to draw itself offline, over the ${BOOT_BUDGET_MS} ms budget - it is waiting on the network`);
  if (state.navButtons < 5) fail('the nav did not draw offline');
  if (state.logLines < 1) fail('the chat log did not draw offline');
  if (pageErrors.length) fail(`uncaught page error offline: ${pageErrors.slice(0, 3).join(' | ')}`);
  const external = failedRequests.filter((u) => !u.includes('monaco'));
  if (external.length) out.push(`requests that failed offline: ${external.slice(0, 4).join(' | ')}`);

  const shot = path.join('/downloads', 'portable-offline.png');
  await page.screenshot({ path: shot });
  out.push(`screenshot: ${shot}`);
} finally {
  if (ctx) await ctx.close().catch(() => {});
}

for (const line of out) console.log(line);
if (failures) { console.log('PORTABLE_OFFLINE: RED'); process.exit(1); }
console.log('PORTABLE_OFFLINE: PASS');
