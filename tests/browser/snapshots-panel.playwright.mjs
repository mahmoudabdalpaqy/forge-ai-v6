#!/usr/bin/env node
// tests/browser/snapshots-panel.playwright.mjs
// P7 post-10, idea 3, slice 2: the step snapshots in the real page, in a real browser, at phone width, over the real IndexedDB
// adapter - not the in-memory double. A step is taken the way V5 takes one (an undo copy, then the build's writes, then a save),
// each of the three restore buttons is pressed, a refused restore is shown, and the undo of a restore is shown and used.
// Screenshots land in /downloads so they can be forwarded as evidence.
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
const DB_NAME = 'forge-snapshots';

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf' };

let chromium = null;
let executablePath = null;
try {
  const pw = await import('playwright-core');
  chromium = pw.chromium;
  for (const p of ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']) if (fs.existsSync(p)) { executablePath = p; break; }
} catch { /* no browser library */ }
if (!chromium || !executablePath) {
  console.log('SNAPSHOTS_PANEL_BROWSER: PENDING (no browser library or no chrome binary in this environment)');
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
/** Wait for something, and say which wait failed: a bare timeout message hides the step it belonged to. */
async function waited(label, promise) {
  try { return await promise; } catch (e) { throw new Error(`${label}: ${e && e.message ? e.message : e}`); }
}
let browser;
let srv;

/** The outcome the row is showing right now: its tone and its lines, as a person reads them. */
const OUTCOME = () => {
  const el = document.querySelector('#forge-tools-panel [data-snap-outcome]');
  if (!el) return null;
  return { tone: el.getAttribute('data-snap-outcome'), lines: [...el.querySelectorAll('li')].map((li) => li.textContent) };
};

try {
  srv = await serve(SERVE);
  browser = await chromium.launch({ headless: true, executablePath, args: ['--no-sandbox', '--disable-dev-shm-usage'] });

  for (const lang of ['ar', 'en']) {
    const context = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 2 });
    const page = await context.newPage();
    const pageErrors = [];
    const consoleErrors = [];
    const notFound = [];
    let external = 0;
    page.on('pageerror', (e) => pageErrors.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
    page.on('response', (r) => { if (r.status() === 404) notFound.push(r.url().replace(srv.origin, '')); });
    await page.route('**/*', (route) => {
      const url = route.request().url();
      if (url.startsWith(srv.origin) || url.startsWith('data:') || url.startsWith('blob:')) return route.continue();
      external++;
      return route.abort();
    });
    await page.addInitScript((l) => { try { localStorage.setItem('forge.ui.lang', l); localStorage.setItem('forge.seen', '1'); } catch (e) { /* a locked store just means the default */ } }, lang);
    await page.goto(srv.origin + '/', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#forge-tools-panel', { state: 'attached', timeout: 10000 });
    if (await page.locator('#how').isVisible().catch(() => false)) {
      await page.click('#howx');
      await page.locator('#how').waitFor({ state: 'hidden', timeout: 5000 });
    }

    // The row lives in the Tools tab, which is opened the way a user opens it.
    const tab = page.locator('#nav button[data-t="tools"]');
    await tab.waitFor({ state: 'visible', timeout: 10000 });
    await tab.click();
    await page.waitForSelector('#t-tools.tab.on', { timeout: 5000 });

    // The real adapter, not the double: the store is open, and the database it opened is the browser's own.
    await waited(`${lang}: the snapshot store opens`, page.waitForFunction(() => window.Forge && Forge.snapshots && Forge.snapshots.ready(), null, { timeout: 15000 }));
    const dbNames = await page.evaluate(() => (typeof indexedDB.databases === 'function' ? indexedDB.databases().then((l) => l.map((d) => d.name)) : Promise.resolve([])));
    assert.ok(dbNames.includes(DB_NAME), `${lang}: the page opened the real database (${dbNames.join(',')})`);

    // A step, taken the way V5 takes one: an undo copy immediately before the build's files, then a save. The user's message is
    // there first, because that is the point a conversation restore comes back to.
    const step = await page.evaluate(async () => {
      const copy = () => JSON.parse(JSON.stringify(Forge.state.getFiles()));
      Forge.state.replaceFiles({ 'app.js': 'let a = 1;', 'index.html': '<html><body>one</body></html>' });
      Forge.state.hist.push({ role: 'user', content: 'build me a page' });
      await new Promise((r) => setTimeout(r, 100));
      Forge.state.snaps.push(copy());
      Forge.state.replaceFiles({ ...copy(), 'app.js': 'let a = 2;' });
      Forge.state.hist.push({ role: 'assistant', content: 'here is the page' });
      for (let n = 0; n < 100; n += 1) {
        const held = await Forge.snapshots.current();
        if (held && held.entries >= 2) return held;
        await new Promise((r) => setTimeout(r, 50));
      }
      return null;
    });
    assert.ok(step, `${lang}: the step was recorded`);
    assert.equal(step.id, 'step-1');

    // The row is on screen with the three restores, in this language's own words.
    await waited(`${lang}: the row is on screen`, page.waitForSelector('#forge-tools-panel [data-snap-scope="files"]', { state: 'visible', timeout: 10000 }));
    const labels = await page.evaluate(() => {
      const L = ForgeToolStrings.readLang(localStorage);
      const expected = { files: ForgeToolStrings.t(L, 'snap.restore.files'), conversation: ForgeToolStrings.t(L, 'snap.restore.conversation'), both: ForgeToolStrings.t(L, 'snap.restore.both'), undo: ForgeToolStrings.t(L, 'snap.undo'), step: ForgeToolStrings.t(L, 'snap.step', { n: '1' }) };
      const buttons = [...document.querySelectorAll('#forge-tools-panel [data-snap-scope]')].map((b) => ({ scope: b.getAttribute('data-snap-scope'), text: b.textContent.trim() }));
      const row = document.querySelector('#forge-tools-panel [data-forge-snapshots]');
      return { expected, buttons, text: row ? row.innerText : '', page: document.documentElement.scrollWidth, viewport: window.innerWidth };
    });
    assert.deepEqual(labels.buttons.map((b) => b.scope), ['files', 'conversation', 'both'], `${lang}: three restores, in order`);
    for (const b of labels.buttons) assert.equal(b.text, labels.expected[b.scope], `${lang}: the ${b.scope} button says what it does`);
    assert.ok(labels.text.includes(labels.expected.step), `${lang}: the row names the step it will go back to (${labels.text})`);
    assert.equal(labels.page <= labels.viewport + 1, true, `${lang}: the page does not scroll sideways (${labels.page} <= ${labels.viewport})`);
    /**
     * The row itself, at its full height: a viewport shot cuts it off under the tool list, and what a person has to be able to
     * read is the row - the step, the three buttons, the outcome and the undo.
     */
    const shoot = async (phase) => {
      const file = path.join(OUT, `snapshots-${lang}-380-${phase}.png`);
      // The panel rebuilds the row on every redraw, so a locator taken while a redraw is in flight points at a node that is
      // already gone ("element is not attached to the DOM"). Wait until the SAME node has survived two frames, then photograph
      // it, and retry once on that specific detach: it means a redraw landed between the wait and the shot, not that the row is
      // missing - a genuinely missing row fails the box assertion below.
      const settle = async () => {
        await page.waitForFunction(() => {
          const el = document.querySelector('#forge-tools-panel [data-forge-snapshots]');
          if (!el) return false;
          const w = /** @type {any} */ (window);
          if (w.__snapRow !== el) { w.__snapRow = el; w.__snapFrames = 0; return false; }
          w.__snapFrames = (w.__snapFrames || 0) + 1;
          return w.__snapFrames >= 2;
        }, null, { timeout: 15000, polling: 'raf' });
        return page.locator('#forge-tools-panel [data-forge-snapshots]');
      };
      const capture = async () => {
        const row = await settle();
        await row.scrollIntoViewIfNeeded();
        const box = await row.boundingBox();
        assert.ok(box && box.height > 0, `${lang}: the row has a box to photograph (${phase})`);
        await row.screenshot({ path: file });
        return box;
      };
      let box;
      try {
        box = await capture();
      } catch (e) {
        if (!String(e && e.message || e).includes('not attached')) throw e;
        box = await capture();
      }
      report.push({ lang, phase, shot: file, row: { width: Math.round(box.width), height: Math.round(box.height) } });
      return file;
    };

    await shoot('row');
    report.push({ lang, phase: 'row-labels', step: step.id, buttons: labels.buttons, text: labels.text });

    /**
     * Press a button and wait for the row to report. The marker, not the text: two different restores can say the same words
     * ("1 files restored" for a restore and for its undo), and the row is rebuilt on every redraw, so a fresh outcome element
     * without the marker is exactly "this press has been reported".
     */
    const press = async (selector) => {
      await page.evaluate(() => {
        const el = document.querySelector('#forge-tools-panel [data-snap-outcome]');
        if (el) el.setAttribute('data-snap-seen', '1');
      });
      await page.click(selector);
      await waited(`${selector}: the row reports the outcome`, page.waitForFunction(() => {
        const el = document.querySelector('#forge-tools-panel [data-snap-outcome]');
        return !!el && !el.hasAttribute('data-snap-seen');
      }, null, { timeout: 15000 }));
      return page.evaluate(OUTCOME);
    };

    // 1. Restore the files: the step's own write goes back to what it was before the step.
    const filesOut = await press('#forge-tools-panel [data-snap-scope="files"]');
    assert.equal(filesOut.tone, 'ok', `${lang}: the files restore is not a refusal`);
    const afterFiles = await page.evaluate(() => ({ files: Forge.state.getFiles(), undo: !!document.querySelector('#forge-tools-panel [data-snap-undo]') }));
    assert.equal(afterFiles.files['app.js'], 'let a = 1;', `${lang}: the file is back to the copy's content`);
    assert.equal(afterFiles.undo, true, `${lang}: the undo of that restore is on screen`);
    await shoot('files-restored');
    report.push({ lang, phase: 'files-restored-outcome', outcome: filesOut, app: afterFiles.files['app.js'] });

    // 2. Undo it: the state the restore replaced comes back, and the row says so.
    const undoOut = await press('#forge-tools-panel [data-snap-undo]');
    assert.equal(undoOut.tone, 'ok', `${lang}: the undo is not a refusal`);
    const afterUndo = await page.evaluate(() => ({ files: Forge.state.getFiles(), undo: !!document.querySelector('#forge-tools-panel [data-snap-undo]') }));
    assert.equal(afterUndo.files['app.js'], 'let a = 2;', `${lang}: the undo put back what the restore replaced`);
    assert.equal(afterUndo.undo, false, `${lang}: and there is nothing left to undo`);
    await shoot('undo');
    report.push({ lang, phase: 'undo-outcome', outcome: undoOut, app: afterUndo.files['app.js'] });

    // 3. Restore the conversation: the step's model output goes, the user's message stays.
    const convOut = await press('#forge-tools-panel [data-snap-scope="conversation"]');
    assert.equal(convOut.tone, 'ok', `${lang}: the conversation restore is not a refusal`);
    const hist = await page.evaluate(() => Forge.state.hist.map((m) => ({ role: m.role, content: m.content })));
    assert.deepEqual(hist.map((m) => m.content), ['build me a page'], `${lang}: the model's answer is gone and the user's message stays`);
    // One message, in the singular form of this language - never "1 messages".
    const expectedDropped = await page.evaluate((l) => ForgeToolStrings.t(l, 'snap.dropped.one', { count: 1 }), lang);
    assert.ok(convOut.lines.includes(expectedDropped), `${lang}: the row says one message was removed: ${convOut.lines.join(' | ')}`);
    await shoot('conversation');
    report.push({ lang, phase: 'conversation-outcome', outcome: convOut, hist });

    // 4. Restore both: the files and the transcript in one action.
    const bothOut = await press('#forge-tools-panel [data-snap-scope="both"]');
    assert.equal(bothOut.tone, 'ok', `${lang}: the both restore is not a refusal`);
    const afterBoth = await page.evaluate(() => ({ files: Forge.state.getFiles(), hist: Forge.state.hist.map((m) => m.content) }));
    assert.deepEqual(afterBoth.hist, ['build me a page'], `${lang}: the transcript is at the step's boundary`);
    assert.equal(afterBoth.files['app.js'], 'let a = 1;', `${lang}: and the file is back to the copy's content`);
    await shoot('both');
    report.push({ lang, phase: 'both-outcome', outcome: bothOut, app: afterBoth.files['app.js'], hist: afterBoth.hist });

    // 5. A refused restore: the user edits the file the step wrote, and the restore leaves it alone and says why.
    await page.evaluate(() => { Forge.state.replaceFiles({ ...Forge.state.getFiles(), 'app.js': 'let a = 3; // the user wrote this' }); });
    const refused = await press('#forge-tools-panel [data-snap-scope="files"]');
    assert.equal(refused.tone, 'refused', `${lang}: a restore that refused a file is not drawn as a success`);
    const afterRefused = await page.evaluate(() => Forge.state.getFiles()['app.js']);
    assert.equal(afterRefused, 'let a = 3; // the user wrote this', `${lang}: the user's edit is untouched`);
    assert.equal(refused.lines.some((l) => l.includes('app.js')), true, `${lang}: the refusal names the file: ${refused.lines.join(' | ')}`);
    assert.equal(refused.lines.some((l) => /restored/.test(l) && /\d/.test(l)), false, `${lang}: no line claims a file came back`);
    assert.equal(await page.evaluate(() => !!document.querySelector('#forge-tools-panel [data-snap-undo]')), false, `${lang}: and there is no undo offered for a refusal`);
    await shoot('refused');
    report.push({ lang, phase: 'refused-outcome', outcome: refused, app: afterRefused });

    assert.equal(pageErrors.length, 0, `${lang}: page errors: ${pageErrors.join(' | ')}`);
    const KNOWN_404 = ['/vendor/monaco/vs/loader.js', '/favicon.ico'];
    const unexpected404 = notFound.filter((u) => !KNOWN_404.includes(u));
    assert.deepEqual(unexpected404, [], `${lang}: unexpected 404s`);
    const consoleAfter404 = consoleErrors.filter((t) => !/Failed to load resource/.test(t));
    assert.deepEqual(consoleAfter404, [], `${lang}: console errors`);
    assert.equal(external, 0, `${lang}: external requests attempted: ${external}`);

    // 6. The store is the browser's own: the step is still there after a reload, which the in-memory double could never do.
    if (lang === 'en') {
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#forge-tools-panel', { state: 'attached', timeout: 10000 });
      await waited('en: the snapshot store opens after the reload', page.waitForFunction(() => window.Forge && Forge.snapshots && Forge.snapshots.ready(), null, { timeout: 15000 }));
      const kept = await page.evaluate(async () => {
        const step = await Forge.snapshots.current();
        const names = typeof indexedDB.databases === 'function' ? (await indexedDB.databases()).map((d) => d.name) : [];
        return { step, names };
      });
      assert.ok(kept.step, 'en: the step survives a reload, so it lives in IndexedDB');
      assert.equal(kept.step.id, 'step-1');
      assert.ok(kept.names.includes(DB_NAME), 'en: the database is still the page\'s own');
      // The Tools tab is not the open one after a reload, so it is opened again before the row is looked at.
      await waited('en: the tools tab after the reload', page.locator('#nav button[data-t="tools"]').waitFor({ state: 'visible', timeout: 10000 }));
      await page.click('#nav button[data-t="tools"]');
      await waited('en: the row is on screen after the reload', page.waitForSelector('#forge-tools-panel [data-snap-scope="files"]', { state: 'visible', timeout: 10000 }));
      await shoot('after-reload');
      report.push({ lang, phase: 'after-reload-step', step: kept.step });
    }
    await context.close();
  }
  console.log(JSON.stringify({ status: 'PASS', width: WIDTH, serve: SERVE, shots: report }, null, 1));
} catch (err) {
  console.error('SNAPSHOTS_PANEL_BROWSER: FAILED ->', err && err.message ? err.message : err);
  process.exitCode = 1;
} finally {
  if (browser) await browser.close().catch(() => {});
  if (srv) srv.server.close();
}
