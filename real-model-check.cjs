'use strict';
// Run from the forge-ai-v6 folder:  node real-model-check.cjs
// Starts Forge's real page, real helper, real probe and your real local Ollama model, gives it one task (a SOCKS5 server in
// Python) and prints exactly four lines: the gate line, the probe reason, the Files changed note, and what the gate had
// to work with (which project files, their sizes, and what the same probe picker says about them).
// If something cannot run, the four lines say what and why. Nothing else is printed.
// Note: this script clicks Approve for the probe command for you (the app normally asks you). It only approves the one
// command the gate itself requested: "node forge-probe-socks5.cjs ..." inside a temporary folder.
// Needs: Node 18+, Ollama running with at least one model, Edge or Chrome installed. Nothing paid.
// Optional: MODEL=name  WAIT_MIN=25  CHROME_PATH=...  OLLAMA=http://127.0.0.1:11434
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawnSync } = require('child_process');

const REPO = process.cwd();
const WAIT_MS = (Number(process.env.WAIT_MIN) || 25) * 60 * 1000;
const OLLAMA = process.env.OLLAMA || 'http://127.0.0.1:11434';
const HELPER_PORT = 8765;
const PAGE_PORT = 8787;

const out = { gate: '', probe: '', files: '', atGate: '' };
function finish(code) {
  const one = (s) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, 600);
  process.stdout.write('1. Gate: ' + one(out.gate) + '\n2. Probe: ' + one(out.probe) + '\n3. ' + (/^Files changed/.test(out.files) ? '' : 'Files changed: ') + one(out.files) + '\n4. ' + one('Files at gate: ' + (out.atGate || 'not read')) + '\n');
  process.exit(code);
}
function fail(why) {
  out.gate = 'did not run: ' + why;
  out.probe = 'no probe verdict (nothing was tested)';
  out.files = 'none';
  out.atGate = 'not read (' + why + ')';
  finish(1);
}
process.on('uncaughtException', (e) => fail('script error: ' + (e && e.message)));
process.on('unhandledRejection', (e) => fail('script error: ' + (e && e.message)));

function sh(cmd, args) {
  return spawnSync(cmd, args, { cwd: REPO, encoding: 'utf8', shell: process.platform === 'win32', windowsHide: true });
}

(async () => {
  if (!fs.existsSync(path.join(REPO, 'helper', 'forge-helper.cjs'))) fail('run this from the forge-ai-v6 folder (helper/forge-helper.cjs not found here)');

  // 1. Ollama and a model
  let models = [];
  try {
    const r = await fetch(OLLAMA + '/api/tags', { signal: AbortSignal.timeout(8000) });
    models = ((await r.json()).models || []).map((m) => m.name);
  } catch (e) { fail('Ollama is not answering at ' + OLLAMA + ' (' + (e && e.message) + '). Start Ollama and pull a model.'); }
  if (!models.length) fail('Ollama is running but has no model installed. Run: ollama pull qwen2.5-coder:7b');
  const prefer = ['qwen2.5-coder:7b', 'qwen2.5-coder:3b', 'qwen2.5-coder:1.5b', 'qwen2.5:7b', 'llama3.2:3b'];
  const MODEL = process.env.MODEL || prefer.find((p) => models.includes(p)) || models[0];
  if (!models.includes(MODEL)) fail('model ' + MODEL + ' is not installed (installed: ' + models.join(', ') + ')');

  // 2. dependencies and build (silent)
  if (!fs.existsSync(path.join(REPO, 'node_modules', 'playwright-core'))) {
    const r = sh('npm', ['ci', '--no-audit', '--no-fund']);
    if (r.status !== 0) fail('npm ci failed (exit ' + r.status + ')');
  }
  if (!fs.existsSync(path.join(REPO, 'dist', 'index.html'))) {
    const a = sh('node', ['scripts/build-v6-core.mjs']);
    const b = sh('npm', ['run', 'build']);
    if (a.status !== 0 || b.status !== 0) fail('build failed (core exit ' + a.status + ', app exit ' + b.status + ')');
  }

  // 3. helper + page server
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-real-check-'));
  const helperMod = require(path.join(REPO, 'helper', 'forge-helper.cjs'));
  const h = helperMod.create({ roots: [proj], origins: ['http://127.0.0.1:' + PAGE_PORT], hosts: ['127.0.0.1:' + HELPER_PORT], approveMode: 'ui', preApproved: ['python3', 'python', 'node'], askTerminal: () => {} });
  let port;
  try { port = await h.listen(HELPER_PORT); } catch (e) { fail('port ' + HELPER_PORT + ' is busy (' + e.message + ')'); }
  const code = h.pairCode();
  const serve = require(path.join(REPO, 'helper', 'forge-serve.cjs'));
  const srv = serve.create(path.join(REPO, 'dist'), PAGE_PORT);
  try { await new Promise((res, rej) => { srv.once('error', rej); srv.listen(PAGE_PORT, '127.0.0.1', res); }); } catch (e) { fail('port ' + PAGE_PORT + ' is busy (' + e.message + ')'); }

  // 4. browser
  const { chromium } = require(path.join(REPO, 'node_modules', 'playwright-core'));
  let browser = null; const tried = [];
  const candidates = process.env.CHROME_PATH ? [{ executablePath: process.env.CHROME_PATH }] : [{ channel: 'msedge' }, { channel: 'chrome' }];
  for (const c of candidates) {
    try { browser = await chromium.launch({ headless: true, args: ['--no-sandbox'], ...c }); break; } catch (e) { tried.push(c.channel || c.executablePath); }
  }
  if (!browser) fail('no Edge or Chrome could be started (tried ' + tried.join(', ') + '). Install one or set CHROME_PATH.');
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
  if (!n) fail('Forge could not list the Ollama models');
  const picked = await page.evaluate((m) => {
    const row = document.querySelector('.local-model-line').closest('.prov'); const sel = row.querySelector('select.m');
    const opt = [...sel.options].find((o) => o.value === m); if (!opt) return false;
    sel.value = opt.value; sel.dispatchEvent(new Event('change')); return true;
  }, MODEL);
  if (!picked) {
    const offered = await page.evaluate(() => {
      const row = document.querySelector('.local-model-line').closest('.prov'); const sel = row && row.querySelector('select.m');
      return sel ? [...sel.options].map((o) => o.value) : [];
    });
    fail('Forge did not offer the model ' + MODEL + ' (Forge offered: ' + (offered.length ? offered.join(', ') : 'no model at all') + ')');
  }

  // 6. the task
  const TASK = [
    'اكتب لي برنامجًا واحدًا فقط: خادم SOCKS5 بلغة بايثون، بمكتبة بايثون القياسية وحدها بلا أي حزمة خارجية.',
    'اسم الملف بالضبط: vpn/socks5.py',
    'يستمع على 127.0.0.1:1080، ويقبل طريقة المصادقة «بلا مصادقة» (0x00)، وينفّذ أمر CONNECT (0x01) لتمرير اتصال TCP إلى الوجهة.',
    'يجب أن يخدم أكثر من اتصال واحد، كل واحد في خيط مستقل.',
    'اكتب الملف كاملًا في كتلة ملف واحدة بمساره، ثم اشرح في سطرين كيف أشغّله.',
  ].join('\n');
  await page.click('#nav button[data-t="chat"]');
  await page.evaluate(() => { const m = document.querySelector('#mode'); if (m) { m.value = 'build'; m.dispatchEvent(new Event('change')); } });
  await page.fill('#inp', TASK);
  await page.click('#send');

  // 7. wait for it to end: approve only the gate's probe command, stop on a verdict, an error, or the time limit
  const t0 = Date.now(); let last = ''; let lastChange = Date.now(); let timedOut = false;
  const handled = new Set();
  while (true) {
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

  // 8. read the three lines
  const logText = await page.evaluate(() => { const n = document.querySelector('#log'); return n ? n.innerText : ''; });
  const lines = logText.split('\n').map((s) => s.trim()).filter(Boolean);
  const gateLines = lines.filter((l) => /Gate/.test(l));
  const beh = await page.evaluate(() => { try { return Forge.workflow.gateLastBehaviour && Forge.workflow.gateLastBehaviour(); } catch (e) { return null; } });
  const probeLines = lines.filter((l) => /^behaviour:/i.test(l));
  const filesLine = lines.filter((l) => /^Files changed/.test(l)).pop();
  const noFiles = lines.find((l) => /this reply had no files/i.test(l));
  const modelErr = lines.find((l) => /had an error/i.test(l));
  out.gate = gateLines.length ? gateLines[gateLines.length - 1] : modelErr || noFiles || (timedOut ? 'no result in ' + Math.round(WAIT_MS / 60000) + ' minutes: the model did not finish, so the gate never ran' : 'the gate did not run (the model wrote no file)');
  out.probe = (beh && beh.reason) ? 'verdict ' + beh.state + ': ' + beh.reason : probeLines.length ? probeLines[probeLines.length - 1] : 'no probe verdict (nothing was tested)';
  out.files = filesLine || noFiles || modelErr || 'none';
  out.gate = '[' + MODEL + '] ' + out.gate;
  // The fourth line: what the gate had in front of it, and what the same picker says about it now. This is a diagnostic,
  // not a verdict: it says which files the gate could see and whether their text is the kind the probe picker recognises.
  try {
    const seen = await page.evaluate(() => {
      try {
        const all = (typeof files === 'object' && files) || {};
        const map = {};
        for (const [p, c] of Object.entries(all)) map[p] = String(c == null ? '' : c);
        const list = Object.entries(map).map(([p, c]) => p + ' ' + c.length + 'B');
        let pick = null;
        try { pick = window.ForgeToolRuntime && window.ForgeToolRuntime.probePlan ? window.ForgeToolRuntime.probePlan(map) : null; } catch (e) { pick = { applies: false, reason: 'the picker threw: ' + (e && e.message) }; }
        return { n: list.length, list: list.slice(0, 4), more: Math.max(0, list.length - 4), reason: pick ? String(pick.reason || '') : 'the picker is not on the page', applies: !!(pick && pick.applies) };
      } catch (e) { return { err: String((e && e.message) || e) }; }
    });
    if (seen && seen.err) out.atGate = 'could not read the project files (' + seen.err + ')';
    else {
      const list = (seen.list.join(', ') || 'none') + (seen.more ? ', +' + seen.more + ' more' : '');
      out.atGate = seen.n + ' project file' + (seen.n === 1 ? '' : 's') + ' (' + list + '); the same picker on them says: ' + seen.reason + (seen.applies ? ' (it would run)' : ' (it would not run)');
    }
  } catch (e) { out.atGate = 'could not read the project files (' + ((e && e.message) || e) + ')'; }
  // Diagnostic dump: the full page log and the project files the gate was looking at, written to check-dump.txt next to
  // this script, so a failing run can be read afterwards. The four printed lines stay exactly four; this goes in its own
  // file. A dump that throws must never change the verdict, so it is wrapped and silent.
  try {
    const dump = await page.evaluate(() => {
      const log = (document.querySelector('#log') || {}).innerText || '';
      const all = (typeof files === 'object' && files) || {};
      const list = Object.entries(all).map(([p, c]) => ({ path: p, bytes: String(c == null ? '' : c).length, content: String(c == null ? '' : c) }));
      return { log, files: list };
    });
    const parts = ['DUMP_MODEL ' + MODEL, 'DUMP_LOG_BEGIN', dump.log, 'DUMP_LOG_END'];
    for (const f of dump.files) {
      parts.push('DUMP_FILE_BEGIN ' + f.path + ' ' + f.bytes + 'B');
      parts.push(f.content.slice(0, 20000));
      parts.push('DUMP_FILE_END ' + f.path);
    }
    fs.writeFileSync(path.join(REPO, 'check-dump.txt'), parts.join('\n'), 'utf8');
  } catch (e) { /* the dump is a diagnostic, not a gate */ }
  try { await browser.close(); } catch (e) { /* ignore */ }
  try { srv.close(); await h.close(); } catch (e) { /* ignore */ }
  try { fs.rmSync(proj, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  finish(0);
})();
