#!/usr/bin/env node
// tests/browser/fold-panel.playwright.mjs
// The Steps-move panel on a REAL page: the real launcher, the real panel, a real IndexedDB old store and the real key store as the new one.
// Asserts what is ON SCREEN (the sentence, the warning, the backup cost, the buttons) for: state 1 fresh, a sentence-only state, a state the
// table does not have, a read error, and one action that runs against the engine. Screenshots go to /downloads. What it can NOT do:
// canWrite is a stub that says yes (one window); the unknown state is a wrapper around the launcher's own catch-all sentence.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8' };
let chromium = null; let executablePath = null;
try {
  const pw = await import('playwright-core'); chromium = pw.chromium;
  for (const p of ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']) if (fs.existsSync(p)) { executablePath = p; break; }
} catch { /* none */ }
if (chromium && !executablePath) { try { executablePath = chromium.executablePath(); } catch { /* registry browser not installed */ } }
const FORGE_CHANNEL = process.env.FORGE_BROWSER_CHANNEL || null;
if (!chromium || (!executablePath && !FORGE_CHANNEL)) { console.log('FOLD_PANEL: PENDING (no browser)'); process.exit(2); }
const server = http.createServer((req, res) => {
  const rel = decodeURIComponent((req.url || '/').split('?')[0]).replace(/^\/+/, '');
  const full = path.resolve(ROOT, rel);
  if (!full.startsWith(ROOT) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) { res.writeHead(404); res.end('no'); return; }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream' });
  fs.createReadStream(full).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch(FORGE_CHANNEL ? { channel: FORGE_CHANNEL, headless: true, args: ['--no-sandbox'] } : { executablePath, headless: true, args: ['--no-sandbox'] });
const context = await browser.newContext();
const results = []; let failed = 0;
const check = (name, ok, detail) => { results.push(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`); if (!ok) failed += 1; };

const stamp = Date.now();
const SHOTS = [];
try {
  const mk = async (tag, mode, lang) => {
    const p = await context.newPage();
    await p.goto(origin + '/tests/browser/harness/fold-panel.html'); await p.waitForFunction('window.__ready === true');
    const name = `old-${tag}-${stamp}`; await p.evaluate((n) => window.__seed(n), name);
    await p.evaluate(([n, t, m, l]) => window.__mount(n, t, m, l), [name, `t-${tag}-${stamp}`, mode, lang]);
    return p;
  };
  const shot = async (p, file) => { await p.screenshot({ path: `/downloads/${file}.png`, clip: { x: 0, y: 0, width: 700, height: 360 } }); SHOTS.push(file); };
  const AR = /[\u0600-\u06FF]/;
  // 1. state 1 fresh, Arabic: sentence, warning, cost in Arabic units, a start button
  const A = await mk('s1', 'real', 'ar');
  let d = await A.evaluate(() => window.__dom());
  check('state 1: panel is on state 1', d.state === '1', d.state);
  check('state 1: sentence, warning and cost are on screen in Arabic', AR.test(d.sentence) && AR.test(d.warning) && AR.test(d.cost) && d.sentence.length > 10 && d.warning.length > 20, JSON.stringify([d.sentence, d.warning, d.cost]));
  check('state 1: the cost is in Arabic MB (ميغابايت)', /ميغابايت/.test(d.cost), d.cost);
  check('state 1: exactly one start button', d.buttons.length === 1 && d.buttons[0].action === 'start', JSON.stringify(d.buttons));
  const warnBefore = await A.evaluate(() => { const r = document.getElementById('panel'); const w = r.querySelector('.fold-warning'); const b = r.querySelector('button'); return !!(w && b && (w.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)); });
  check('state 1: the warning is above the button, so it is read before the move', warnBefore);
  await shot(A, 'panel-state1-ar');
  const E = await mk('s1en', 'real', 'en'); const de = await E.evaluate(() => window.__dom());
  check('state 1 in English: warning and MB cost', /MB/.test(de.cost) && de.warning.length > 20, JSON.stringify(de.cost)); await shot(E, 'panel-state1-en');
  // 5. the action runs against the engine, then a sentence-only state is on screen
  await A.click('button[data-action="start"]');
  await A.waitForFunction(() => document.getElementById('panel').getAttribute('data-state') !== '1', null, { timeout: 15000 });
  d = await A.evaluate(() => window.__dom());
  const calls = await A.evaluate(() => localStorage.getItem('cutoverCalls'));
  check('action: the move ran through the engine (the cutover ran once)', calls === '1', String(calls));
  check('action: the panel now says the move is done, in Arabic, with no warning', d.state === '7' && AR.test(d.sentence) && d.warning === '', JSON.stringify([d.state, d.sentence, d.warning]));
  check('sentence only: no button is drawn after the move', d.buttons.length === 0, JSON.stringify(d.buttons));
  await shot(A, 'panel-after-move-ar');
  // 3. unknown state: a sentence and no button, even though an action was named
  const U = await mk('unk', 'unknown', 'ar'); d = await U.evaluate(() => window.__dom());
  check('unknown state: a sentence is on screen and no button', AR.test(d.sentence) && d.sentence.length > 10 && d.buttons.length === 0, JSON.stringify(d));
  await shot(U, 'panel-unknown-ar');
  // 4. read error: the unreadable sentence, no button, nothing changed
  const R = await mk('err', 'read-error', 'ar'); d = await R.evaluate(() => window.__dom());
  check('read error: a sentence is on screen and no button', AR.test(d.sentence) && d.sentence.length > 10 && d.buttons.length === 0, JSON.stringify(d));
  await shot(R, 'panel-read-error-ar');
  // 6. the launcher itself throws: the panel still says something and draws no button
  const T = await mk('thr', 'throws', 'ar'); d = await T.evaluate(() => window.__dom());
  check('launcher throws: a sentence is on screen and no button', AR.test(d.sentence) && d.sentence.length > 10 && d.buttons.length === 0, JSON.stringify(d));
} catch (e) { check('probe ran to the end', false, String(e && e.stack || e)); }
await browser.close(); server.close();
for (const r of results) console.log(r);
console.log(failed ? `FOLD_PANEL: FAIL (${failed})` : `FOLD_PANEL: PASS (${results.length}/0)`);
console.log('shots: ' + SHOTS.join(', '));
process.exit(failed ? 1 : 0);
