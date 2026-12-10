#!/usr/bin/env node
// tests/browser/portable-file-url.playwright.mjs
// P9's desktop-shell decision (ADR-P9-01) is a portable folder with no installer: the user double-clicks a file in it and the
// app opens in his own browser. That decision is only honest if the built app actually runs from a `file://` URL, so this probe
// loads the real `dist/index.html` that way - no server, no localhost - and reports what the page did.
//
// It asserts, in this order:
//   1. the page boots from file:// with no uncaught error: the nav is there and the chat log drew its first line;
//   2. the persistence store reports a backend from file:// (OPFS is expected to be refused there, and the fault matrix already
//      measured that refusal as a supported answer, so this prints which backend answered instead of demanding one);
//   3. a fetch from the file:// page to a local http server is reported as allowed or blocked - the same origin rule that decides
//      whether a cloud provider can be reached at all from a double-clicked file. This is evidence about the rule, not about the
//      provider: the provider's own CORS answer is unverified here and is named as unverified in the ADR.
// Exits 2 without a browser.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

const ROOT = process.cwd();
// FORGE_PORTABLE_INDEX points this at a built portable folder instead of dist, so the artifact the user is handed is the one
// measured, not only the tree it was copied from.
const PAGE = 'file://' + path.resolve(ROOT, process.env.FORGE_PORTABLE_INDEX || 'dist/index.html');

let chromium = null;
let executablePath = null;
try {
  const pw = await import('playwright-core');
  chromium = pw.chromium;
  for (const p of ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']) if (fs.existsSync(p)) { executablePath = p; break; }
} catch { /* no browser library */ }
const FORGE_CHANNEL = process.env.FORGE_BROWSER_CHANNEL || null;
if (!chromium || (!executablePath && !FORGE_CHANNEL)) {
  console.log('PORTABLE_FILE_BROWSER: PENDING (no browser library or no chrome binary in this environment)');
  process.exit(2);
}
const LAUNCH = { headless: true, ...(FORGE_CHANNEL ? { channel: FORGE_CHANNEL } : { executablePath }), args: ['--no-sandbox', '--disable-dev-shm-usage'] };

const out = [];
let failures = 0;
const fail = (m) => { out.push(`FAIL: ${m}`); failures += 1; };

// A local server for the cross-origin probe. It answers with a permissive CORS header on purpose: the question is whether the
// browser lets a file:// page make the request at all, not whether a real provider would allow it.
const srv = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
  res.end('{"ok":true}');
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${srv.address().port}`;

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-portable-'));
let ctx;
try {
  ctx = await chromium.launchPersistentContext(dir, { ...LAUNCH, viewport: { width: 420, height: 860 } });
  const page = ctx.pages()[0] || await ctx.newPage();
  const pageErrors = [];
  const consoleErrors = [];
  page.on('pageerror', (e) => pageErrors.push(String((e && e.message) || e)));
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 300)); });
  const failedRequests = [];
  page.on('requestfailed', (r) => failedRequests.push(`${r.url().replace(PAGE.replace('index.html', ''), '')} (${(r.failure() || {}).errorText || 'failed'})`));

  await page.goto(PAGE, { waitUntil: 'load' });
  await page.waitForTimeout(2500);
  const boot = await page.evaluate(() => ({
    nav: !!document.querySelector('#nav'),
    navButtons: document.querySelectorAll('#nav button').length,
    logLines: document.querySelectorAll('#log .msg').length,
    title: document.title,
    storage: (() => { try { return typeof localStorage; } catch (e) { return 'blocked: ' + String(e && e.name); } })(),
    p8: (() => { try { const F = /** @type {any} */ (window).Forge; const p = F && F.p8; if (!p) return null; return { backend: p.backend || null, mode: p.mode || null, state: p.state || null }; } catch (e) { return 'threw: ' + String(e && e.message); } })(),
  }));
  out.push(`boot from file://: title "${boot.title}", nav ${boot.nav} with ${boot.navButtons} buttons, chat log ${boot.logLines} line(s), localStorage ${boot.storage}`);
  out.push(`persistence from file://: ${boot.p8 ? JSON.stringify(boot.p8) : 'no Forge.p8 handle on the page (the store may boot later or behind a different name)'}`);
  if (!boot.nav || boot.navButtons < 5) fail('the page did not draw its nav from file://');
  if (boot.logLines < 1) fail('the chat log is empty from file:// - the app did not finish its first draw');
  if (pageErrors.length) fail(`uncaught page error(s) from file://: ${pageErrors.slice(0, 3).join(' | ')}`);

  const cross = await page.evaluate(async (u) => {
    try { const r = await fetch(u + '/probe'); return { ok: r.ok, status: r.status }; } catch (e) { return { blocked: String((e && e.message) || e) }; }
  }, origin);
  out.push(`fetch from file:// to a local http origin: ${JSON.stringify(cross)}`);
  if (consoleErrors.length) out.push(`console errors seen: ${consoleErrors.slice(0, 3).join(' | ')}`);
  out.push(`requests that failed from file://: ${failedRequests.length ? failedRequests.slice(0, 6).join(' | ') : 'none'}`);

  const shot = path.join('/downloads', 'portable-file-url.png');
  await page.screenshot({ path: shot });
  out.push(`screenshot: ${shot}`);
} finally {
  if (ctx) await ctx.close().catch(() => {});
  srv.close();
}

for (const line of out) console.log(line);
if (failures) { console.log('PORTABLE_FILE: RED'); process.exit(1); }
console.log('PORTABLE_FILE: PASS');
