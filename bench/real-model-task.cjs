'use strict';
// Run from the forge-ai-v6 folder:  node real-model-task.cjs
// Starts Forge's real page and real helper with a real local Ollama model, gives it ONE accountant task (a monthly
// summary script, or a VAT function with tests), then runs the code it wrote against figures and tests the model never
// saw, and prints one verdict line.
//   TASK=summary|vat   MODEL=name   WAIT_MIN=25   OLLAMA=http://127.0.0.1:11434   CHROME_PATH=...
// The prompt text lives in bench/prompts.cjs, the checkers in bench/checkers.cjs, the fixtures next to them. The model is
// never shown the expected figures or the hidden tests: the prompt states the rules, the checker holds the answers.
// Limits: this runs on whatever machine it is started on, and the Forge gate's behavioural probe only knows socket
// programs, so for these two tasks the gate falls back to a syntax check. The verdict here comes from the checker, not
// from the gate.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const REPO = process.cwd();
const WAIT_MS = (Number(process.env.WAIT_MIN) || 25) * 60 * 1000;
const OLLAMA = process.env.OLLAMA || 'http://127.0.0.1:11434';
const HELPER_PORT = 8765;
const PAGE_PORT = 8787;
const TASK_ID = process.env.TASK || 'summary';
const bench = require(path.join(REPO, 'bench', 'accountant.cjs'));
const { TASKS } = bench;

const task = TASKS[TASK_ID];
function say(line) { process.stdout.write(line + '\n'); }
function finish(verdict, reason, extra) {
  say('TASK ' + TASK_ID + (extra && extra.model ? ' MODEL ' + extra.model : ''));
  say('RESULT ' + verdict + ' :: ' + String(reason || '').replace(/\s+/g, ' ').slice(0, 400));
  if (extra && extra.files) say('FILES ' + extra.files);
  process.exit(verdict === 'pass' ? 0 : 1);
}
function fail(why, extra) { finish('fail', why, extra || {}); }
process.on('uncaughtException', (e) => fail('script error: ' + (e && e.message)));
process.on('unhandledRejection', (e) => fail('script error: ' + (e && e.message)));

function sh(cmd, args) {
  return spawnSync(cmd, args, { cwd: REPO, encoding: 'utf8', shell: process.platform === 'win32', windowsHide: true });
}

(async () => {
  if (!task) fail('unknown TASK "' + TASK_ID + '" (known: ' + Object.keys(TASKS).join(', ') + ')');
  if (!fs.existsSync(path.join(REPO, 'helper', 'forge-helper.cjs'))) fail('run this from the forge-ai-v6 folder (helper/forge-helper.cjs not found here)');

  // 1. Ollama and a model
  let models = [];
  try {
    const r = await fetch(OLLAMA + '/api/tags', { signal: AbortSignal.timeout(8000) });
    models = ((await r.json()).models || []).map((m) => m.name);
  } catch (e) { fail('Ollama is not answering at ' + OLLAMA + ' (' + (e && e.message) + '). Start Ollama and pull a model.'); }
  if (!models.length) fail('Ollama is running but has no model installed. Run: ollama pull qwen2.5-coder:7b');
  const MODEL = process.env.MODEL || models[0];
  if (!models.includes(MODEL)) fail('model ' + MODEL + ' is not installed (installed: ' + models.join(', ') + ')');

  // 2. dependencies and build (silent)
  if (!fs.existsSync(path.join(REPO, 'node_modules', 'playwright-core'))) {
    const r = sh('npm', ['ci', '--no-audit', '--no-fund']);
    if (r.status !== 0) fail('npm ci failed (exit ' + r.status + ')', { model: MODEL });
  }
  if (!fs.existsSync(path.join(REPO, 'dist', 'index.html'))) {
    const a = sh('node', ['scripts/build-v6-core.mjs']);
    const b = sh('npm', ['run', 'build']);
    if (a.status !== 0 || b.status !== 0) fail('build failed (core exit ' + a.status + ', app exit ' + b.status + ')', { model: MODEL });
  }

  // 3. helper + page server, and the workbook the summary task is asked to read
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-real-task-'));
  if (TASK_ID === 'summary') {
    const wb = bench.writeWorkbook(proj);
    if (!wb.ok) fail('could not build sales.xlsx for the project folder: ' + wb.reason, { model: MODEL });
  }
  const helperMod = require(path.join(REPO, 'helper', 'forge-helper.cjs'));
  // No preApproved list: this bench drives the page, it never asks the helper to run a command, and an allow list of bare program
  // names is refused at construction now - "node" as an entry would mean any node command line the page could write.
  const h = helperMod.create({ roots: [proj], origins: ['http://127.0.0.1:' + PAGE_PORT], hosts: ['127.0.0.1:' + HELPER_PORT], approveMode: 'ui', askTerminal: () => {} });
  try { await h.listen(HELPER_PORT); } catch (e) { fail('port ' + HELPER_PORT + ' is busy (' + e.message + ')', { model: MODEL }); }
  const code = h.pairCode();
  const serve = require(path.join(REPO, 'helper', 'forge-serve.cjs'));
  const srv = serve.create(path.join(REPO, 'dist'), PAGE_PORT);
  try { await new Promise((res, rej) => { srv.once('error', rej); srv.listen(PAGE_PORT, '127.0.0.1', res); }); } catch (e) { fail('port ' + PAGE_PORT + ' is busy (' + e.message + ')', { model: MODEL }); }

  // 4. browser
  const { chromium } = require(path.join(REPO, 'node_modules', 'playwright-core'));
  let browser = null; const tried = [];
  const candidates = process.env.CHROME_PATH ? [{ executablePath: process.env.CHROME_PATH }] : [{ channel: 'msedge' }, { channel: 'chrome' }];
  for (const c of candidates) {
    try { browser = await chromium.launch({ headless: true, args: ['--no-sandbox'], ...c }); break; } catch (e) { tried.push(c.channel || c.executablePath); }
  }
  if (!browser) fail('no Edge or Chrome could be started (tried ' + tried.join(', ') + '). Install one or set CHROME_PATH.', { model: MODEL });
  const context = await browser.newContext({ locale: 'ar-EG', viewport: { width: 1200, height: 900 } });
  await context.addInitScript(() => { try { localStorage.setItem('forge.ui.lang', 'ar'); localStorage.setItem('forge.seen', '1'); localStorage.setItem('forge.gate', 'on'); } catch (e) { /* ignore */ } });
  const page = await context.newPage();
  await page.goto('http://127.0.0.1:' + PAGE_PORT + '/index.html', { timeout: 60000 });
  await page.waitForFunction('!!(window.Forge && Forge.models && Forge.helper)', null, { timeout: 30000 });
  await page.evaluate(async (c) => { Forge.helper.setUrl('http://127.0.0.1:8765'); if (!(await Forge.helper.ping())) throw new Error('helper ping failed'); await Forge.helper.pair(c); }, code);

  // 5. pick the model in Settings
  await page.click('#nav button[data-t="set"]');
  await page.waitForFunction(() => !!document.querySelector('.local-model-line'), null, { timeout: 60000 });
  await page.evaluate(() => {
    const row = document.querySelector('.local-model-line').closest('.prov');
    const chk = row.querySelector('input[type=checkbox]'); if (chk && !chk.checked) chk.click();
    const lm = row.querySelector('button.lm'); if (lm) lm.click();
  });
  const n = await page.waitForFunction(() => { const row = document.querySelector('.local-model-line').closest('.prov'); const sel = row && row.querySelector('select.m'); return sel && sel.options.length > 1 ? sel.options.length : false; }, null, { timeout: 60000 }).then((x) => x.jsonValue()).catch(() => 0);
  if (!n) fail('Forge could not list the Ollama models', { model: MODEL });
  const picked = await page.evaluate((m) => {
    const row = document.querySelector('.local-model-line').closest('.prov'); const sel = row.querySelector('select.m');
    const opt = [...sel.options].find((o) => o.value === m); if (!opt) return false;
    sel.value = opt.value; sel.dispatchEvent(new Event('change')); return true;
  }, MODEL);
  if (!picked) fail('Forge did not offer the model ' + MODEL, { model: MODEL });

  // 6. the task
  await page.click('#nav button[data-t="chat"]');
  await page.evaluate(() => { const m = document.querySelector('#mode'); if (m) { m.value = 'build'; m.dispatchEvent(new Event('change')); } });
  await page.fill('#inp', task.prompt);
  await page.click('#send');

  // 7. wait for it to end
  const t0 = Date.now(); let last = ''; let lastChange = Date.now(); let timedOut = false;
  const handled = new Set();
  while (true) {
    // Approve the gate's own probe command, every time it asks. With the repair loop on, each attempt is a new probe, and
    // without this the second one waits for a human and the run ends with the repair never tested (run 47888466935).
    try {
      const j = await page.evaluate(async () => await Forge.helper.call('/approvals'));
      const pending = Array.isArray(j) ? j : (j && (j.pending || j.approvals || j.items)) || [];
      for (const a of pending) {
        if (handled.has(a.id)) continue;
        handled.add(a.id);
        const okCmd = a.program === 'node' && Array.isArray(a.args) && /forge-probe-socks5\.cjs$/.test(String(a.args[0] || ''));
        const cmdText = String(a.command || '');
        if (okCmd || /^node\s+forge-probe-socks5\.cjs\b/.test(cmdText)) await page.evaluate(async (id) => { await Forge.helper.approve(id, true); }, a.id);
      }
    } catch (e) { /* page busy */ }
    const t = await page.evaluate(() => { const n = document.querySelector('#log'); return n ? n.innerText : ''; });
    if (t !== last) { last = t; lastChange = Date.now(); }
    const quiet = Date.now() - lastChange;
    // A gate failure now starts a repair round, so a "Gate:" line alone is not the end: while the log says the model is
    // being asked to fix the change, the run is still going. "Not written after N attempts" is the loop's own end.
    const lastAsk = t.lastIndexOf('Asking the model to fix it');
    const lastVerdict = Math.max(t.lastIndexOf('Gate:'), t.lastIndexOf('Gate passed'), t.lastIndexOf('Not written after'));
    const repairing = lastAsk > lastVerdict;
    const done = !repairing && /Files changed|had an error|had no files|this reply had no files|Gate passed|Gate:|Not written after/i.test(t);
    if (done && quiet > 25000) break;
    if (!done && quiet > 600000 && Date.now() - t0 > 120000) break;
    if (Date.now() - t0 > WAIT_MS) { timedOut = true; break; }
    await page.waitForTimeout(1500);
  }

  // 8. take the files the model wrote and check them
  const dump = await page.evaluate(() => {
    const log = (document.querySelector('#log') || {}).innerText || '';
    const all = (typeof files === 'object' && files) || {};
    const list = Object.entries(all).map(([p, c]) => ({ path: p, content: String(c == null ? '' : c) }));
    return { log, files: list };
  });
  const map = {};
  for (const f of dump.files) map[f.path] = f.content;
  const filesNote = dump.files.map((f) => f.path + ' ' + f.content.length + 'B').join(', ') || 'none';
  const tail = String(dump.log || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean).slice(-12).join('\n');
  const modelErr = String(dump.log || '').split(/\r?\n/).map((s) => s.trim()).find((l) => /had an error/i.test(l));
  try {
    fs.writeFileSync(path.join(REPO, 'bench-out.txt'), ['TASK ' + TASK_ID + ' MODEL ' + MODEL, 'LOG_TAIL_BEGIN', tail, 'LOG_TAIL_END'].concat(dump.files.map((f) => 'FILE_BEGIN ' + f.path + '\n' + f.content.slice(0, 8000) + '\nFILE_END ' + f.path)).join('\n'), 'utf8');
  } catch (e) { /* the dump is a diagnostic, not a verdict */ }
  try { await browser.close(); } catch (e) { /* ignore */ }
  try { srv.close(); await h.close(); } catch (e) { /* ignore */ }
  try { fs.rmSync(proj, { recursive: true, force: true }); } catch (e) { /* ignore */ }

  if (timedOut && !dump.files.length) fail('no result in ' + Math.round(WAIT_MS / 60000) + ' minutes: the model did not finish', { model: MODEL, files: filesNote });
  if (modelErr && !dump.files.length) fail('the model had an error: ' + modelErr, { model: MODEL, files: filesNote });
  const res = bench.check(TASK_ID, map);
  finish(res.pass ? 'pass' : 'fail', res.reason, { model: MODEL, files: filesNote });
})();
