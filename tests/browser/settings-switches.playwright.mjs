#!/usr/bin/env node
// tests/browser/settings-switches.playwright.mjs
// The two gates the repair loop sits behind, from the page a person actually uses. Both were complete and both were unreachable:
// the only thing that ever turned them on was a test setting a localStorage flag. These switches give them a handle, default off,
// and the flags stay the source of truth so a test can still set them directly.
//   off case (the regression test): with both switches untouched the page installs exactly what it installs today - no model
//   port, no guarded tool runtime, no fix loop.
//   on case: the switch writes the flag the tests already know, and after a reload the piece is installed.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';

const ROOT = process.cwd();
const DIST = path.join(ROOT, 'dist');
const SERVE = fs.existsSync(path.join(DIST, 'index.html')) ? DIST : ROOT;
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.wasm': 'application/wasm' };

let chromium = null; let executablePath = null;
try {
  const pw = await import('playwright-core');
  chromium = pw.chromium;
  for (const p of ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']) if (fs.existsSync(p)) { executablePath = p; break; }
} catch { /* no browser library */ }
if (!chromium || !executablePath) { console.log('SETTINGS_SWITCHES: PENDING (no browser library or chrome binary)'); process.exit(2); }

const server = http.createServer((req, res) => {
  const clean = decodeURIComponent((req.url || '/').split('?')[0]);
  const rel = clean === '/' ? 'index.html' : clean.replace(/^\/+/, '');
  const full = path.resolve(SERVE, rel);
  if (!full.startsWith(SERVE) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) { res.writeHead(404); res.end('not found'); return; }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream' });
  res.end(fs.readFileSync(full));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const url = 'http://127.0.0.1:' + server.address().port + '/';
const browser = await chromium.launch({ executablePath, args: ['--no-sandbox'] });
let failed = 0;
const check = (name, ok, detail) => { console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? ' :: ' + detail : '')); if (!ok) failed += 1; };

async function freshPage() {
  const context = await browser.newContext({ locale: 'ar-EG' });
  const page = await context.newPage();
  await page.goto(url, { timeout: 30000 });
  await page.waitForFunction('!!(window.Forge && Forge.state)', null, { timeout: 20000 });
  return { context, page };
}

const off = await freshPage();
const before = await off.page.evaluate(() => ({
  modelPort: typeof Forge.modelInvoke,
  portInstalled: Forge.modelPort ? Forge.modelPort.status().installed : 'no modelPort',
  missing: Forge.fixLoop ? JSON.parse(JSON.stringify(Forge.fixLoop.missing)) : null,
}));
check('off: the page installs no model port', before.modelPort === 'undefined' && before.portInstalled === false, JSON.stringify(before));
check('off: the fix loop reports the port and the tool runtime as missing', Array.isArray(before.missing) && before.missing.some((m) => /model port/.test(m)) && before.missing.some((m) => /guarded tool runtime/.test(m)), JSON.stringify(before.missing));

// The page's own How panel can cover the nav on a first load; drop it, this test is about the settings switches.
await off.page.evaluate(() => { const h = document.getElementById('how'); if (h && h.remove) h.remove(); });
await off.page.click('#nav button[data-t="set"]');
await off.page.waitForTimeout(800);
const switches = await off.page.evaluate(() => {
  const find = (id) => document.getElementById(id);
  const port = find('sw-model-port');
  const tools = find('sw-tool-runtime');
  const sentence = (el) => { const row = el && el.closest('label,div'); return row ? (row.textContent || '').trim() : ''; };
  return {
    port: !!port, tools: !!tools,
    portOn: port ? !!port.checked : null, toolsOn: tools ? !!tools.checked : null,
    portSentence: sentence(port), toolsSentence: sentence(tools),
    flags: { model: localStorage.getItem('forge.model.enforce'), tools: localStorage.getItem('forge.toolruntime.enforce') },
  };
});
check('both switches are drawn in settings', switches.port && switches.tools, JSON.stringify({ port: switches.port, tools: switches.tools }));
check('both switches start off and write nothing until touched', switches.portOn === false && switches.toolsOn === false && switches.flags.model === null && switches.flags.tools === null, JSON.stringify(switches));
check('each switch carries an Arabic sentence beside it', /[\u0600-\u06FF]/.test(switches.portSentence) && /[\u0600-\u06FF]/.test(switches.toolsSentence), JSON.stringify({ port: switches.portSentence.slice(0, 60), tools: switches.toolsSentence.slice(0, 60) }));

await off.page.click('#sw-model-port');
await off.page.click('#sw-tool-runtime');
const written = await off.page.evaluate(() => ({ model: localStorage.getItem('forge.model.enforce'), tools: localStorage.getItem('forge.toolruntime.enforce') }));
check('the switches write the flags the tests already know', written.model === 'on' && written.tools === 'on', JSON.stringify(written));

await off.page.reload({ timeout: 30000 });
await off.page.waitForFunction('!!(window.Forge && Forge.state)', null, { timeout: 20000 });
const on = await off.page.evaluate(() => ({
  modelPort: typeof Forge.modelInvoke,
  portInstalled: Forge.modelPort ? Forge.modelPort.status().installed : 'no modelPort',
  missing: Forge.fixLoop ? JSON.parse(JSON.stringify(Forge.fixLoop.missing)) : null,
}));
check('on: the port is installed after a reload, with no devtools', on.modelPort === 'function' && on.portInstalled === true, JSON.stringify(on));
check('on: the guarded tool runtime is no longer reported missing', Array.isArray(on.missing) && !on.missing.some((m) => /guarded tool runtime/.test(m)), JSON.stringify(on.missing));

await browser.close(); server.close();
console.log('SETTINGS_SWITCHES: ' + (failed ? 'FAIL' : 'PASS'));
process.exit(failed ? 1 : 0);
