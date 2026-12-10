#!/usr/bin/env node
// tests/browser/portable-move.playwright.mjs
// The README in the portable folder tells the user two things that are only true if storage survives it: "replace this folder
// with the newer one - your work stays" and "copy this folder anywhere you can write". Both are claims about where the browser
// keeps the work, so they are measured rather than asserted:
//   1. write a project file through the app's own storage in the folder at path A, reopen the same page, the file is there;
//   2. copy the folder to path B and open THAT with the same browser profile: the file is still there, so replacing or moving
//      the folder does not take the user's work with it;
//   3. open the same folder in a FRESH profile: the file is gone, which is what makes "delete the browser data and the work is
//      gone" true rather than a scare.
// Exits 2 without a browser.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = process.cwd();
const SRC = path.resolve(ROOT, process.env.FORGE_PORTABLE_DIR || path.join('build', 'Forge-portable'));

let chromium = null;
let executablePath = null;
try {
  const pw = await import('playwright-core');
  chromium = pw.chromium;
  for (const p of ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']) if (fs.existsSync(p)) { executablePath = p; break; }
} catch { /* no browser library */ }
const FORGE_CHANNEL = process.env.FORGE_BROWSER_CHANNEL || null;
if (!chromium || (!executablePath && !FORGE_CHANNEL)) {
  console.log('PORTABLE_MOVE_BROWSER: PENDING (no browser library or no chrome binary in this environment)');
  process.exit(2);
}
if (!fs.existsSync(path.join(SRC, 'index.html'))) {
  console.log('PORTABLE_MOVE_BROWSER: PENDING (no portable folder built - run node scripts/portable-folder.mjs)');
  process.exit(2);
}
const LAUNCH = { headless: true, ...(FORGE_CHANNEL ? { channel: FORGE_CHANNEL } : { executablePath }), args: ['--no-sandbox', '--disable-dev-shm-usage'] };

const out = [];
let failures = 0;
const fail = (m) => { out.push(`FAIL: ${m}`); failures += 1; };

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-move-'));
const dirA = path.join(work, 'first-place');
const dirB = path.join(work, 'second-place');
fs.cpSync(SRC, dirA, { recursive: true });
fs.cpSync(SRC, dirB, { recursive: true });
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-move-profile-'));

const MARK = 'portable-move-marker.js';
const openWith = async (dir, profileDir) => {
  const ctx = await chromium.launchPersistentContext(profileDir, { ...LAUNCH });
  const page = ctx.pages()[0] || await ctx.newPage();
  await page.goto('file://' + path.join(dir, 'index.html'), { waitUntil: 'load' });
  await page.waitForFunction(() => !!document.querySelector('#nav'), null, { timeout: 20000 });
  return { ctx, page };
};

let first, second, third;
try {
  // 1. Write through the app's own storage in the first place.
  first = await openWith(dirA, profile);
  const wrote = await first.page.evaluate((mark) => {
    try {
      const F = /** @type {any} */ (window).Forge;
      const files = Object.assign({}, (F.storage.readJson('forge.files', {}) || {}));
      files[mark] = 'kept across a move';
      F.storage.writeJson('forge.files', files);
      return (F.storage.readJson('forge.files', {}) || {})[mark] || null;
    } catch (e) { return 'threw: ' + String((e && e.message) || e); }
  }, MARK);
  if (wrote !== 'kept across a move') fail(`writing the marker through the app's storage failed: ${wrote}`);
  await first.ctx.close();

  // 2. Same profile, the folder in a different place.
  second = await openWith(dirB, profile);
  const kept = await second.page.evaluate((mark) => {
    try { return (/** @type {any} */ (window).Forge.storage.readJson('forge.files', {}) || {})[mark] || null; } catch (e) { return 'threw: ' + String((e && e.message) || e); }
  }, MARK);
  out.push(`after copying the folder to another path, the marker reads: ${JSON.stringify(kept)}`);
  if (kept !== 'kept across a move') fail('the work did not survive moving the folder, so the README promise "your work stays" is false');
  await second.ctx.close();

  // 3. A fresh profile: the work is the profile's, not the folder's.
  const freshProfile = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-move-fresh-'));
  third = await openWith(dirA, freshProfile);
  const inFresh = await third.page.evaluate((mark) => {
    try { return (/** @type {any} */ (window).Forge.storage.readJson('forge.files', {}) || {})[mark] || null; } catch (e) { return 'threw: ' + String((e && e.message) || e); }
  }, MARK);
  out.push(`in a fresh browser profile the marker reads: ${JSON.stringify(inFresh)}`);
  if (inFresh !== null) fail('a fresh profile saw the old work, so the readme sentence about browser data is wrong');
  await third.ctx.close();
} finally {
  for (const c of [first, second, third]) if (c) await c.ctx.close().catch(() => {});
}

for (const line of out) console.log(line);
if (failures) { console.log('PORTABLE_MOVE: RED'); process.exit(1); }
console.log('PORTABLE_MOVE: PASS');
