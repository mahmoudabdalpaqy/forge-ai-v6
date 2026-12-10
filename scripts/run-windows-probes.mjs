#!/usr/bin/env node
// scripts/run-windows-probes.mjs
// The Windows qualification run: every P9 browser probe plus the close-race check, on the browser the environment names.
// FORGE_BROWSER_CHANNEL selects the engine ('' or unset = Playwright's Chromium, 'msedge' = the Edge channel on the runner).
// Each probe prints its own PASS/FAIL summary line; this runner prefixes the browser name and version so a log line reads as
// "this engine, this version, this result" and exits non-zero if any probe fails or is skipped.
import { execFileSync } from 'node:child_process';

const ALL_PROBES = [
  'kv-adapter', 'signature', 'db-close', 'idb-seal', 'saved-copy-380', 'fold-kv', 'fold-real',
  'copy-choice-380', 'fold-panel', 'launcher-real', 'launcher-reload', 'launcher-hb', 'fold-redraw', 'launcher-two-windows',
  'flush-failed-380', 'storage-too-small-380', 'quota-cap-380', 'flush-kill', 'recovery-faults',
];
// FORGE_PROBES narrows the list for a local spot-check (space-separated); the CI run sets nothing and gets all of them.
const PROBES = process.env.FORGE_PROBES ? process.env.FORGE_PROBES.split(/\s+/).filter(Boolean) : ALL_PROBES;

import fs from 'node:fs';

const channel = process.env.FORGE_BROWSER_CHANNEL || '';

// Browser name and version first: a green line without its engine says nothing.
const pw = await import('playwright-core');
let executablePath = null;
for (const p of ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']) if (fs.existsSync(p)) { executablePath = p; break; }
if (!executablePath) { try { executablePath = pw.chromium.executablePath(); } catch { /* registry browser not installed */ } }
const launch = channel ? { channel, headless: true } : { headless: true, executablePath };
const browser = await pw.chromium.launch(launch);
const version = browser.version();
await browser.close();
console.log(`BROWSER ${channel || 'chromium'} ${version}`);

let failed = 0;
for (const name of PROBES) {
  let out = '';
  let code = 0;
  try {
    out = execFileSync(process.execPath, [`tests/browser/${name}.playwright.mjs`], { encoding: 'utf8', env: process.env, stdio: ['ignore', 'pipe', 'pipe'], timeout: 300000 });
  } catch (e) {
    code = e.status == null ? -1 : e.status;
    out = String(e.stdout || '') + String(e.stderr || '');
  }
  const summary = out.split('\n').filter((l) => /: (PASS|FAIL|PENDING)/.test(l) || /^FAIL /.test(l));
  for (const l of summary) console.log(`[${channel || 'chromium'} ${version}] ${l}`);
  if (code !== 0) {
    failed += 1;
    // a probe that dies without a summary line must still say why: print the last lines of what it wrote
    for (const l of out.split('\n').filter((x) => x.trim()).slice(-25)) console.log(`[${channel || 'chromium'} ${version}] ${name} | ${l.slice(0, 400)}`);
    console.log(`[${channel || 'chromium'} ${version}] PROBE-EXIT ${name} exit=${code}`);
  }
}
let out = '';
let code = 0;
try {
  out = execFileSync(process.execPath, ['tests/browser/close-race-check.mjs'], { encoding: 'utf8', env: process.env, stdio: ['ignore', 'pipe', 'pipe'], timeout: 120000 });
} catch (e) { code = e.status == null ? -1 : e.status; out = String(e.stdout || '') + String(e.stderr || ''); }
for (const l of out.split('\n').filter((l) => /CLOSE_RACE/.test(l))) console.log(`[${channel || 'chromium'} ${version}] ${l}`);
if (code !== 0) { failed += 1; console.log(`[${channel || 'chromium'} ${version}] PROBE-EXIT close-race exit=${code}`); }

console.log(`WINDOWS-PROBES ${failed === 0 ? 'PASS' : 'FAIL'} (${PROBES.length + 1} checks, browser ${channel || 'chromium'} ${version})`);
process.exit(failed === 0 ? 0 : 1);
