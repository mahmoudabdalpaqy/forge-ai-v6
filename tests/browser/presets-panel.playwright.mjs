#!/usr/bin/env node
// tests/browser/presets-panel.playwright.mjs
// P7 post-10, idea 4, slice 3: the permission row and the held calls in the real page, in a real browser, at phone width, over the
// real bundle and the real mount - not a fake document. It picks each preset, holds a real call, grants one and refuses another,
// and photographs every state in both languages. Screenshots land in /downloads so they can be forwarded as evidence.
// Zero external requests: every request that is not the local static server is aborted and counted, and the count must be 0.
// Exits 2 when no browser is available (a check that cannot run is reported, never folded into a pass).

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';

const ROOT = process.cwd();
const DIST = path.join(ROOT, 'dist');
const SERVE = fs.existsSync(path.join(DIST, 'index.html')) ? DIST : ROOT;
const OUT = '/downloads';
const WIDTH = 380;
const HEIGHT = 800;

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf' };

let chromium = null;
let executablePath = null;
try {
  const pw = await import('playwright-core');
  chromium = pw.chromium;
  for (const p of ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']) if (fs.existsSync(p)) { executablePath = p; break; }
} catch { /* no browser library */ }
if (!chromium || !executablePath) {
  console.log('PRESETS_PANEL_BROWSER: PENDING (no browser library or no chrome binary in this environment)');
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
let browser;
let srv;

try {
  srv = await serve(SERVE);
  browser = await chromium.launch({ headless: true, executablePath, args: ['--no-sandbox', '--disable-dev-shm-usage'] });

  for (const lang of ['ar', 'en']) {
    const context = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 2 });
    const page = await context.newPage();
    const pageErrors = [];
    const consoleErrors = [];
    let external = 0;
    page.on('pageerror', (e) => pageErrors.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
    await page.route('**/*', (route) => {
      const url = route.request().url();
      if (url.startsWith(srv.origin) || url.startsWith('data:') || url.startsWith('blob:')) return route.continue();
      external += 1;
      return route.abort();
    });
    // The flag is what makes the runtime live at all; the preset is left at its default so the page starts at ask-all.
    await page.addInitScript((l) => {
      try {
        localStorage.setItem('forge.ui.lang', l);
        localStorage.setItem('forge.toolruntime.enforce', 'on');
        localStorage.setItem('forge.seen', '1');
      } catch (e) { /* a locked store just means the defaults */ }
    }, lang);

    await page.goto(`${srv.origin}/index.html`, { waitUntil: 'load' });
    // The panel lives on the tools tab; the page is opened on the chat, so the tab is pressed first, as a person would.
    await page.click('#nav button[data-t="tools"]');
    await page.waitForSelector('#forge-tools-panel', { state: 'visible' });
    // The panel mounts itself; mounting again is how the test redraws it after a call, the same way a person's next redraw would.
    await page.evaluate(() => { if (window.Forge && Forge.toolPanel && Forge.toolPanel.mount) Forge.toolPanel.mount(); });
    await page.waitForSelector('#forge-tools-panel [data-forge-presets]');

    /** Photograph the section that shows what the phase claims: the permission row for the presets, the held calls for an answer. */
    const shot = async (phase, selector = '[data-forge-presets]') => {
      const file = path.join(OUT, `presets-${lang}-380-${phase}.png`);
      const box = page.locator(`#forge-tools-panel ${selector}`);
      await box.scrollIntoViewIfNeeded();
      await box.screenshot({ path: file });
      const at = await box.boundingBox();
      report.push({ lang, phase, shot: file, size: at ? { width: Math.round(at.width), height: Math.round(at.height) } : null });
      return file;
    };

    const texts = await page.evaluate(() => {
      const S = window.ForgeToolStrings;
      const lg = S.readLang(localStorage);
      const row = document.querySelector('#forge-tools-panel [data-forge-presets]');
      return {
        lg,
        title: S.t(lg, 'preset.title'),
        buttons: [...row.querySelectorAll('button')].map((b) => ({ preset: b.getAttribute('data-preset'), text: b.textContent, current: b.getAttribute('data-current') })),
        text: row.innerText,
        stored: localStorage.getItem('forge.approval.preset'),
      };
    });
    assert.equal(texts.lg, lang);
    assert.deepEqual(texts.buttons.map((b) => b.preset), ['ask-all', 'safe-auto', 'full-auto'], `${lang}: three presets, in order`);
    assert.deepEqual(texts.buttons.filter((b) => b.current === '1').map((b) => b.preset), ['ask-all'], `${lang}: a fresh profile is at ask-all`);
    assert.equal(texts.stored, null, `${lang}: nothing is stored before a choice is made`);
    assert.ok(texts.text.includes(texts.title), `${lang}: the row carries its title`);
    const standing = await page.evaluate(() => {
      const S = window.ForgeToolStrings;
      return { money: S.t(S.readLang(localStorage), 'preset.moneyLine'), heading: S.t(S.readLang(localStorage), 'preset.pendingTitle') };
    });
    assert.ok(texts.text.includes(standing.money), `${lang}: the row carries the standing money line`);
    await shot('ask-all');

    // Pick safe-auto: the surface writes the key and the row redraws with it marked.
    await page.click('#forge-tools-panel [data-forge-presets] button[data-preset="safe-auto"]');
    await page.waitForFunction(() => localStorage.getItem('forge.approval.preset') === 'safe-auto');
    const afterPick = await page.evaluate(() => {
      const S = window.ForgeToolStrings;
      const lg = S.readLang(localStorage);
      const row = document.querySelector('#forge-tools-panel [data-forge-presets]');
      return {
        current: [...row.querySelectorAll('button')].filter((b) => b.getAttribute('data-current') === '1').map((b) => b.getAttribute('data-preset')),
        stored: localStorage.getItem('forge.approval.preset'),
        text: row.innerText,
        mine: S.t(lg, 'preset.what.safeAuto'),
        others: [S.t(lg, 'preset.what.askAll'), S.t(lg, 'preset.what.fullAuto')],
        money: S.t(lg, 'preset.moneyLine'),
      };
    });
    assert.deepEqual(afterPick.current, ['safe-auto'], `${lang}: the row follows the choice`);
    assert.equal(afterPick.stored, 'safe-auto', `${lang}: the choice is stored under the one key`);
    assert.ok(afterPick.text.includes(afterPick.mine), `${lang}: safe-auto draws its own sentence`);
    for (const other of afterPick.others) assert.equal(afterPick.text.includes(other), false, `${lang}: safe-auto does not draw another preset's sentence`);
    assert.ok(afterPick.text.includes(afterPick.money), `${lang}: the money line is drawn under safe-auto too`);
    await shot('safe-auto');

    // Pick full-auto: its own sentence, its own shot, and the money line still under it - money is the one rule no choice moves.
    await page.click('#forge-tools-panel [data-forge-presets] button[data-preset="full-auto"]');
    await page.waitForFunction(() => localStorage.getItem('forge.approval.preset') === 'full-auto');
    const fullAutoRow = await page.evaluate(() => {
      const S = window.ForgeToolStrings;
      const lg = S.readLang(localStorage);
      const row = document.querySelector('#forge-tools-panel [data-forge-presets]');
      return {
        text: row.innerText,
        mine: S.t(lg, 'preset.what.fullAuto'),
        others: [S.t(lg, 'preset.what.askAll'), S.t(lg, 'preset.what.safeAuto')],
        money: S.t(lg, 'preset.moneyLine'),
      };
    });
    assert.ok(fullAutoRow.text.includes(fullAutoRow.mine), `${lang}: full-auto draws its own sentence`);
    for (const other of fullAutoRow.others) assert.equal(fullAutoRow.text.includes(other), false, `${lang}: full-auto does not draw another preset's sentence`);
    assert.ok(fullAutoRow.text.includes(fullAutoRow.money), `${lang}: the money line is drawn under full-auto too`);
    await shot('full-auto');

    // Back to ask-all: a command must be held, and the held call must be visible with its two answers.
    await page.click('#forge-tools-panel [data-forge-presets] button[data-preset="ask-all"]');
    await page.waitForFunction(() => localStorage.getItem('forge.approval.preset') === 'ask-all');

    const held = await page.evaluate(async () => {
      const out = await Forge.toolRuntime.run('project.write', { path: 'notes.txt', content: 'hello' });
      Forge.toolPanel.mount();
      return out;
    });
    assert.equal(held.code, 'E_TOOL_PENDING_APPROVAL', `${lang}: the write is held, not run`);
    assert.ok(held.pendingId, `${lang}: the refusal names the held call`);

    const pendingState = await page.evaluate(() => {
      const box = document.querySelector('#forge-tools-panel [data-forge-pending]');
      const item = box && box.querySelector('[data-pending-id]');
      return {
        items: box ? box.querySelectorAll('[data-pending-id]').length : 0,
        id: item ? item.getAttribute('data-pending-id') : null,
        text: box ? box.innerText : '',
        heading: box ? box.querySelector('h3').textContent : null,
        grant: item && item.querySelector('[data-pending-grant]') ? item.querySelector('[data-pending-grant]').textContent : null,
        refuse: item && item.querySelector('[data-pending-refuse]') ? item.querySelector('[data-pending-refuse]').textContent : null,
      };
    });
    assert.equal(pendingState.items, 1, `${lang}: one held call is drawn`);
    assert.equal(pendingState.heading, standing.heading, `${lang}: the block carries its neutral heading`);
    assert.equal((pendingState.text.match(/:/g) || []).length <= 1, true, `${lang}: the held line has one colon, not two (${pendingState.text})`);
    assert.equal(pendingState.id, held.pendingId, `${lang}: the drawn entry is the call that was held`);
    assert.ok(pendingState.text.includes('project.write'), `${lang}: the held call names its tool`);
    assert.ok(pendingState.grant && pendingState.refuse, `${lang}: both answers are offered`);
    await shot('held', '[data-forge-pending]');

    // Grant it: the call runs once, and the panel says so.
    await page.click(`#forge-tools-panel [data-pending-grant="${held.pendingId}"]`);
    await page.waitForSelector('#forge-tools-panel [data-pending-outcome]');
    const granted = await page.evaluate(() => {
      const out = document.querySelector('#forge-tools-panel [data-pending-outcome]');
      const files = (window.Forge && Forge.state && typeof Forge.state.getFiles === 'function') ? Forge.state.getFiles() : {};
      return { tone: out.getAttribute('data-pending-outcome'), text: out.innerText, wrote: Object.prototype.hasOwnProperty.call(files, 'notes.txt'), left: document.querySelectorAll('#forge-tools-panel [data-pending-id]').length };
    });
    assert.equal(granted.tone, 'ok', `${lang}: a granted call is drawn as done`);
    assert.equal(granted.wrote, true, `${lang}: the granted call actually ran`);
    assert.equal(granted.left, 0, `${lang}: the answered call leaves the list`);
    await shot('granted', '[data-forge-pending]');

    // Hold another one and refuse it: nothing runs, and the panel says it was refused.
    const held2 = await page.evaluate(async () => {
      const out = await Forge.toolRuntime.run('project.write', { path: 'other.txt', content: 'x' });
      Forge.toolPanel.mount();
      return out;
    });
    assert.equal(held2.code, 'E_TOOL_PENDING_APPROVAL', `${lang}: the second write is held too`);
    await page.click(`#forge-tools-panel [data-pending-refuse="${held2.pendingId}"]`);
    await page.waitForSelector('#forge-tools-panel [data-pending-outcome]');
    const refused = await page.evaluate(() => {
      const out = document.querySelector('#forge-tools-panel [data-pending-outcome]');
      const files = (window.Forge && Forge.state && typeof Forge.state.getFiles === 'function') ? Forge.state.getFiles() : {};
      return { tone: out.getAttribute('data-pending-outcome'), text: out.innerText, wrote: Object.prototype.hasOwnProperty.call(files, 'other.txt'), left: document.querySelectorAll('#forge-tools-panel [data-pending-id]').length };
    });
    assert.equal(refused.tone, 'refused', `${lang}: a refusal is drawn as a refusal`);
    assert.equal(refused.wrote, false, `${lang}: a refused call does not run`);
    assert.equal(refused.left, 0, `${lang}: the refused call leaves the list`);
    await shot('refused', '[data-forge-pending]');

    assert.equal(pageErrors.length, 0, `${lang}: page errors: ${pageErrors.join(' | ')}`);
    const consoleAfter404 = consoleErrors.filter((t) => !/Failed to load resource/.test(t));
    assert.deepEqual(consoleAfter404, [], `${lang}: console errors`);
    assert.equal(external, 0, `${lang}: external requests attempted: ${external}`);
    await context.close();
  }
} catch (e) {
  console.log(`PRESETS_PANEL_BROWSER: FAILED -> ${e && e.message ? e.message : e}`);
  if (browser) await browser.close();
  if (srv) srv.server.close();
  process.exit(1);
}

console.log(JSON.stringify({ ok: true, shots: report.length, report }, null, 1));
await browser.close();
srv.server.close();
