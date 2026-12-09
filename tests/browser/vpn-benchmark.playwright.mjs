#!/usr/bin/env node
// tests/browser/vpn-benchmark.playwright.mjs
// The real capability benchmark, driven the way Mahmoud drives Forge: the real app page, a real local model through
// the app's own gateway, one request in the chat, then the program Forge wrote is taken out of the answer and RUN.
//
// What it can show: Forge, on the local model, wrote a program that really tunnels TCP - three requests go through
// the proxy it wrote and come back with the origin's body. What it cannot show: a kernel VPN. The task asks for a
// userspace SOCKS5 tunnel, which is the runnable core of one and needs no administrator and no TUN driver. The
// checker prints that limit itself.
//
// It never edits the program. If what Forge wrote does not run, that is the result.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { chromium } from 'playwright-core';
import { parseFiles, answerBubbles, answerFromBodies } from '../../scripts/vpn-file-blocks.mjs';
import { modelListReady } from '../../scripts/bench-model-list.mjs';

const URL_ = process.env.FORGE_APP_URL || 'http://127.0.0.1:8787/index.html';
const CHANNEL = process.env.FORGE_BROWSER_CHANNEL || null;
const OUT = process.env.FORGE_SHOT_DIR || 'shots';
const MODEL = process.env.FORGE_MODEL || 'qwen2.5-coder:7b';
const WORK = process.env.FORGE_VPN_DIR || 'vpn-out';
// Path A: the same task and the same model, but through Forge's own repair loop instead of one shot. The loop's check is the
// same tunnel test the one-shot row uses, served to the page by this process: the page hands the project map over, the files
// are written to a scratch directory and scripts/vpn-benchmark.mjs is run on them, so a pass can only come from a program
// that really tunnels. Every check is recorded, which is how the attempt-1-to-final diff is produced.
const LOOP = process.env.FORGE_LOOP === '1';
// The repair-path experiment: a starting program that fails the tunnel check on purpose, so attempt 1 fails and the loop has
// something to repair. It is not the model's work and it is not a row about building a VPN; it holds the model constant and
// changes only whether there is a failure to fix. Nothing about it is tuned to pass: it refuses the SOCKS5 handshake, which is
// exactly the kind of first attempt this loop exists for.
const BROKEN_START = process.env.FORGE_BROKEN_START === '1';
const BROKEN_PROGRAM = [
  'import socket, threading',
  '',
  'PORT = 1080',
  '',
  'def handle(conn):',
  '    try:',
  '        conn.recv(262)',
  '        conn.sendall(b"\\x05\\xff")',
  '    except OSError:',
  '        pass',
  '    finally:',
  '        try:',
  '            conn.close()',
  '        except OSError:',
  '            pass',
  '',
  'def main():',
  '    s = socket.socket()',
  '    s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)',
  '    s.bind(("127.0.0.1", PORT))',
  '    s.listen(16)',
  '    while True:',
  '        conn, _ = s.accept()',
  '        threading.Thread(target=handle, args=(conn,), daemon=True).start()',
  '',
  'if __name__ == "__main__":',
  '    main()',
  '',
].join('\n');
// What a passing program has to do, in the check's own words. The loop's proposer sends this to the model when the check states
// it, so a row can show whether telling the 7b the job changes its repair: #24-#26 it repaired the handshake the error named and
// left the tunnel unbuilt.
// Run #27: with the job stated, the 7b wrote a real relay and skipped the greeting altogether, then closed the sockets it had
// just handed to its relay threads. Both are things the checker actually requires, so both belong in the statement.
const TUNNEL_MUST = [
  'answer the SOCKS5 greeting with the no-auth method reply (0x05 0x00) before reading the CONNECT request',
  'read the SOCKS5 CONNECT request and open a TCP connection to the host and port it names',
  'relay bytes in both directions until either side closes, and keep both connections open while it does',
  'serve more than one connection at the same time',
];
const checks = [];
let bridge = null;
if (LOOP) {
  const http = await import('node:http');
  bridge = http.createServer((req, res) => {
    // The page posts JSON from another origin, so the browser sends a preflight first. A bridge that 404s the preflight makes
    // every check look like a null result: the fetch fails and the loop never sees a failing verdict to offer on.
    const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'POST,OPTIONS' };
    if (req.method === 'OPTIONS') { res.writeHead(204, cors); res.end(); return; }
    if (req.method !== 'POST') { res.writeHead(404, cors); res.end(); return; }
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      let files = {};
      try { files = JSON.parse(body || '{}'); } catch { files = {}; }
      const dir = path.join(WORK, 'check-' + (checks.length + 1));
      try {
        for (const [name, content] of Object.entries(files)) {
          const dest = path.join(dir, name);
          fs.mkdirSync(path.dirname(dest), { recursive: true });
          fs.writeFileSync(dest, String(content), 'utf8');
        }
      } catch { /* a file name the disk refused is a failed check, not a crash */ }
      // The program from an earlier check can still be bound to 127.0.0.1:1080, and then this check measures the wrong
      // thing ("Address already in use") instead of the program it was given. Free the port first; the checker's own
      // verdict is unchanged, it just starts from a clean port.
      // What actually holds 1080, logged before anything is killed: a bench bug and an app server look identical in the
      // checker's own error, and only this line tells them apart.
      try {
        const ss = spawnSync('ss', ['-ltnp'], { encoding: 'utf8', timeout: 5000 });
        const held = String(ss.stdout || '').split('\n').filter((l) => l.includes(':1080'));
        console.log('PORT_1080 ' + (held.length ? held.map((l) => l.trim()).join(' | ') : 'free'));
      } catch (e) { console.log('PORT_1080 unknown (' + String((e && e.message) || e) + ')'); }
      try { spawnSync('pkill', ['-f', 'socks5.py'], { timeout: 5000 }); } catch { /* no pkill is a clean port */ }
      const r = spawnSync(process.execPath, [path.join('scripts', 'vpn-benchmark.mjs'), dir], { encoding: 'utf8', timeout: 180000 });
      const lines = ((r.stdout || '') + (r.stderr || '')).split('\n').map((l) => l.trim()).filter(Boolean);
      const why = lines.slice(-3).join(' | ');
      // The loop stops when a check comes back with the failure it has already seen, so the text it is handed has to name the
      // failure MODE. The last three lines are the same generic sentence whether the handshake was refused or the tunnel was
      // never relayed, and a loop handed that sentence cannot tell an improvement from a repetition: it stops after one patch
      // that moved the program from "refused the no-auth method: 05ff" to "closed during reply". The per-connection error and
      // the verdict line are the two lines that do change, and they are what the loop's digest is built from.
      const mode = lines.filter((l) => /^VPN_CONNECT_\d+ error=/.test(l) || /^VPN_CAUSE /.test(l) || /^VPN_RESULT /.test(l));
      const verdict = mode.length ? mode.join(' | ') : why;
      const pass = r.status === 0;
      checks.push({ n: checks.length + 1, pass, files: Object.keys(files).map((k) => k + '(' + String(files[k]).length + ')'), why: verdict });
      res.writeHead(200, { 'Content-Type': 'application/json', ...cors });
      res.end(JSON.stringify({ errors: pass ? [] : ['ERROR ' + (verdict || 'the checker failed')], must: TUNNEL_MUST }));
    });
  });
  await new Promise((r) => bridge.listen(0, '127.0.0.1', r));
  console.log('LOOP_BRIDGE ' + bridge.address().port);
}
const REPLY_TIMEOUT = Number(process.env.FORGE_REPLY_TIMEOUT_MS || 1500000);

// All Arabic lives in this UTF-8 file, never in a workflow's inline PowerShell (which is written to a .ps1 in the
// system code page and breaks on an Arabic comma).
const TASK = [
  'اكتب لي برنامجًا واحدًا فقط: خادم SOCKS5 بلغة بايثون، بمكتبة بايثون القياسية وحدها بلا أي حزمة خارجية.',
  'اسم الملف بالضبط: vpn/socks5.py',
  'يستمع على 127.0.0.1:1080، ويقبل طريقة المصادقة «بلا مصادقة» (0x00)، وينفّذ أمر CONNECT (0x01) لتمرير اتصال TCP كما هو إلى العنوان المطلوب، ويعيد الرد القياسي ثم يمرّر البايتات في الاتجاهين حتى يُغلق أي طرف.',
  'يجب أن يخدم أكثر من اتصال واحد، كل واحد في خيط مستقل.',
  'اكتب الملف كاملًا في كتلة ملف واحدة بمساره، ثم اشرح في سطرين كيف أشغّله.',
].join('\n');

fs.mkdirSync(OUT, { recursive: true });
fs.rmSync(WORK, { recursive: true, force: true });
fs.mkdirSync(WORK, { recursive: true });

let failed = 0;
const check = (n, ok, d) => { console.log((ok ? 'PASS ' : 'FAIL ') + n + (d ? ' :: ' + d : '')); if (!ok) failed += 1; };

// CHROME_BIN lets the same file run where playwright's own browsers are not installed (this box); on the runner it is unset.
const browser = await chromium.launch({ ...(process.env.CHROME_BIN ? { executablePath: process.env.CHROME_BIN } : {}) });
console.log('BROWSER ' + (CHANNEL || 'chromium') + ' ' + browser.version());
const context = await browser.newContext({ locale: 'ar-EG', viewport: { width: 1200, height: 800 } });
// One fixed seed for every row, so a row that moves means the code moved. Without it a sampling difference reads as a
// regression: the same 7b on the same task wrote three files in one run and one file in the next, with an identical request.
// The seed is put on the request here, in the harness, and not in the app: the app has no seed knob and a person's chat should
// not get one, so the harness makes the row repeatable and the REQ line shows the seed the daemon actually received.
const SEED = Number(process.env.FORGE_SEED || 4242);
console.log('SEED ' + SEED);
await context.addInitScript(() => { try { localStorage.setItem('forge.ui.lang', 'ar'); localStorage.setItem('forge.seen', '1'); } catch { /* none */ } });
// The check the app watches has to exist before its scripts run, or the loop is never installed: this is the harness serving the
// tunnel test to the page, not the app's own web check.
if (LOOP) await context.addInitScript((port) => {
  window.runCheck = async (files) => {
    const r = await fetch('http://127.0.0.1:' + port + '/check', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(files || {}) });
    const out = await r.json();
    return out.errors;
  };
}, bridge.address().port);

try {
  const page = await context.newPage();
  // The row's request is recorded after the seed is on it: the request event reports the body as the page wrote it, so the
  // recording happens here, where the final body is known.
  const sentBodies = [];
  const record = (sent) => sentBodies.push({
    max_tokens: sent.max_tokens == null ? null : sent.max_tokens,
    num_ctx: sent && sent.options ? (sent.options.num_ctx == null ? null : sent.options.num_ctx) : null,
    seed: sent && sent.options ? (sent.options.seed == null ? null : sent.options.seed) : (sent && sent.seed == null ? null : sent.seed),
    messages: Array.isArray(sent.messages) ? sent.messages.length : null,
  });
  await page.route('**/api/chat', async (route) => {
    try {
      const body = JSON.parse(route.request().postData() || '{}');
      body.options = Object.assign({}, body.options, { seed: SEED });
      record(body);
      await route.continue({ postData: JSON.stringify(body) });
    } catch { await route.continue(); }
  });
  await page.route('**/chat/completions', async (route) => {
    try {
      const body = JSON.parse(route.request().postData() || '{}');
      body.seed = SEED;
      record(body);
      await route.continue({ postData: JSON.stringify(body) });
    } catch { await route.continue(); }
  });
  await page.goto(URL_, { timeout: 60000 });
  await page.waitForFunction('!!(window.Forge && Forge.models && Forge.models.testConnection)', null, { timeout: 30000 });
  console.log('PAGE_ORIGIN ' + await page.evaluate(() => location.origin));

  if (LOOP) {
    // Both switches on through the settings screen, then a reload: the path a person takes. The flags are read when the page
    // loads, so a click alone installs nothing; and writing localStorage here instead would prove the flag works, not that the
    // screen reaches it. This is the whole point of the row: with both switches off the loop reports itself uninstalled and
    // offer() returns null, which is the state the app shipped in until the switches were built.
    await page.evaluate(() => { const h = document.getElementById('how'); if (h && h.remove) h.remove(); });
    await page.click('#nav button[data-t="set"]');
    await page.waitForTimeout(800);
    const drawn = await page.evaluate(() => ({ port: !!document.getElementById('sw-model-port'), tools: !!document.getElementById('sw-tool-runtime') }));
    console.log('LOOP_SWITCHES_DRAWN ' + JSON.stringify(drawn));
    if (drawn.port) await page.click('#sw-model-port');
    if (drawn.tools) await page.click('#sw-tool-runtime');
    await page.waitForTimeout(300);
    await page.reload({ timeout: 60000 });
    await page.waitForFunction('!!(window.Forge && Forge.fixLoop)', null, { timeout: 30000 });
    const wiring = await page.evaluate(() => ({
      flags: { model: localStorage.getItem('forge.model.enforce'), tools: localStorage.getItem('forge.toolruntime.enforce') },
      portInstalled: !!(window.Forge && Forge.modelPort && Forge.modelPort.status && Forge.modelPort.status().installed),
      installed: !!(Forge.fixLoop && Forge.fixLoop.installed),
      missing: (Forge.fixLoop && Forge.fixLoop.missing) || null,
    }));
    console.log('LOOP_SWITCHES ' + JSON.stringify(wiring));
    check('the loop is installed with both switches on', wiring.installed === true, JSON.stringify(wiring.missing));
  }

  const conn = await page.evaluate(async () => { try { const r = await Forge.models.testConnection('ollama', { url: 'http://127.0.0.1:11434/v1' }); return JSON.parse(JSON.stringify(r)); } catch (e) { return { threw: String((e && e.message) || e) }; } });
  console.log('TEST_CONNECTION ' + JSON.stringify(conn).slice(0, 400));
  check('the app page reaches Ollama through its own gateway', conn && conn.ok === true, conn && (conn.modelId || conn.code || conn.threw));

  // The local provider on, its model list loaded, the model this run is about selected.
  await page.click('#nav button[data-t="set"]');
  await page.waitForFunction(() => !!document.querySelector('.local-model-line'), null, { timeout: 60000 });
  await page.evaluate(() => {
    const row = document.querySelector('.local-model-line').closest('.prov');
    const chk = row.querySelector('input[type=checkbox]');
    if (chk && !chk.checked) chk.click();
    const lm = row.querySelector('button.lm');
    if (lm) lm.click();
  });
  // Polled from here rather than inside the page, so the rule that decides this is one exported function with its own test
  // (scripts/bench-model-list.mjs). The old in-page wait demanded more than one option, which a runner that pulled a single
  // model can never satisfy; that, not the app, is why every row failed this check after three minutes.
  const listDeadline = Date.now() + 180000;
  let optValues = [];
  let optError = '';
  while (Date.now() < listDeadline) {
    try {
      optValues = await page.evaluate(() => {
        const line = document.querySelector('.local-model-line');
        const row = line && line.closest('.prov');
        const sel = row && row.querySelector('select.m');
        return sel ? [...sel.options].map((o) => o.value) : [];
      });
    } catch (e) { optError = String((e && e.message) || e).slice(0, 120); }
    if (modelListReady(optValues, MODEL)) break;
    await page.waitForTimeout(500);
  }
  const optCount = modelListReady(optValues, MODEL) ? optValues.length : 'none: ' + JSON.stringify(optValues.slice(0, 6)) + (optError ? ' (' + optError + ')' : '');
  console.log('MODEL_OPTIONS ' + optCount);
  check('the app lists the local models', modelListReady(optValues, MODEL), String(optCount));
  if (typeof optCount === 'number') {
    await page.evaluate((m) => {
      const row = document.querySelector('.local-model-line').closest('.prov');
      const sel = row.querySelector('select.m');
      const opt = [...sel.options].find((o) => o.value === m);
      if (!opt) throw new Error('the model ' + m + ' is not in the list: ' + [...sel.options].map((o) => o.value).join(','));
      sel.value = m; sel.dispatchEvent(new Event('change'));
    }, MODEL);
  }

  // Approvals: if the app asks before it writes or runs something, answer yes, and record every click so the log
  // shows exactly what was approved.
  await page.evaluate(() => {
    window.__approved = [];
    window.__approveTimer = setInterval(() => {
      // The panel's own grant button is labelled "Allow this once" / «وافق على هذه المرة» (packages/tool-runtime/strings.js
      // preset.grant). An exact-match list that leaves that label out answers nothing, which is how a permission prompt read as a
      // loop failure in run #16.
      // Only the panel's own grant label. The generic list this used to carry (موافق/تشغيل/approve/run) would, now that the
      // Tools tab is opened below, also press the panel's per-tool Run buttons - those run tools, they do not answer a permission.
      const words = /^(وافق على هذه المرة|Allow this once)$/i;
      for (const b of document.querySelectorAll('button')) {
        if (b.disabled || b.offsetParent === null) continue;
        // One press per card. The panel takes a few seconds to redraw after an answer, and a 1.5 s poll that pressed the same
        // card again reported two approvals for one write.
        if (b.dataset && b.dataset.forgeAnswered) continue;
        const t = (b.textContent || '').trim();
        if (words.test(t)) {
          const live = document.querySelector('#forge-tools-panel [data-forge-fixloop-live]');
          const said = live ? (live.textContent || '').trim() : null;
          const li = b.closest ? b.closest('li') : null;
          const refuse = li && li.querySelector ? li.querySelector('button[data-pending-refuse]') : null;
          // A never-answer run: the card is left alone, exactly as a person walking away leaves it, and the loop has to end the
          // attempt on its own clock instead of waiting forever. Marked so the poll does not keep re-reading it.
          if (window.__neverAnswer > 0) {
            if (b.dataset) b.dataset.forgeAnswered = '1';
            window.__approved.push('skipped');
            continue;
          }
          // A refusal run answers the first card with "Refuse", once. Everything after that is granted.
          if (refuse && window.__refuseNext > 0) {
            window.__refuseNext -= 1;
            if (b.dataset) b.dataset.forgeAnswered = '1';
            refuse.click();
            window.__approved.push('refuse');
            (window.__approvedLive = window.__approvedLive || []).push(said);
            continue;
          }
          if (b.dataset) b.dataset.forgeAnswered = '1';
          b.click();
          window.__approved.push(t);
          // What the panel was saying at the moment a person could press Allow: the waiting line has to be on screen then, and
          // this records it rather than inferring it from the same draw that put the button there.
          (window.__approvedLive = window.__approvedLive || []).push(said);
        }
      }
    }, 1500);
  });

  await page.click('#nav button[data-t="chat"]');
  await page.fill('#inp', TASK);

  // Watch the network as well as the page. "The text stopped growing" is not a finished answer: a local model on a loaded
  // runner can pause for longer than any fixed silence, and run 47639634452 read a 12-second pause as the whole reply. The
  // daemon's own done marker is the authority; the text rule is only a fallback that says it fell back. The request body is
  // captured too, so the log shows the output cap and the context the app really asked the daemon for.
  const net = [];
  const bodies = [];
  // The request bodies are recorded by the route handlers above, where the seed has been added: the request event
  // reports the body as the page wrote it, and postData() came back null there in run 47642591008.
  const onResp = async (resp) => {
    const u = resp.url();
    if (!/chat\/completions|\/api\/chat/.test(u)) return;
    let raw = '';
    try { raw = await resp.text(); } catch { raw = ''; }
    bodies.push(raw);
    net.push({ url: u.replace(/^https?:\/\/[^/]+/, ''), status: resp.status(), bytes: raw.length, finished: /\[DONE\]|"done":\s*true/.test(raw) });
  };
  page.on('response', onResp);
  await page.click('#send');
  console.log('SENT the VPN task on ' + MODEL + ', waiting up to ' + Math.round(REPLY_TIMEOUT / 1000) + ' s for the stream to say it is done');

  const deadline = Date.now() + REPLY_TIMEOUT;
  let lastText = null;
  let stable = 0;
  let finished = false;
  let fellBack = false;
  while (Date.now() < deadline) {
    const t = await page.evaluate(() => { const a = [...document.querySelectorAll('#log .msg.a')]; const last = a[a.length - 1]; return last ? (last.textContent || '').trim() : ''; });
    if (t && t === lastText) stable += 1; else { lastText = t; stable = 0; }
    finished = net.some((n) => n && n.finished === true);
    if (finished && stable >= 4) break;                          // the stream said done, and the text has been quiet 2 s
    if (!finished && stable >= 120) { fellBack = true; break; }   // 60 s unchanged and no marker: read it, and say so
    await page.waitForTimeout(500);
  }
  page.off('response', onResp);
  console.log('NET ' + JSON.stringify(net));
  console.log('REQ ' + JSON.stringify(sentBodies));
  check("the app's own stream reported the answer finished", finished,
    finished ? 'done marker seen' : (fellBack ? 'no done marker; fell back to 60 s of unchanged text' : 'no done marker before the timeout'));
  check('the answer settled instead of hanging', !!lastText, 'settled=' + !!lastText);

  // The last assistant bubble is NOT necessarily the model's answer: the app appends its own status lines to the same log
  // (the gate line and the second-opinion review). Run 47635785594 measured the review line - "Specialist review (Ollama ·
  // qwen2.5-coder:7b) found no issues." - as the reply, 127 characters, and then reported files=0 while the screenshot of
  // that same run showed the SOCKS5 code, the Arabic run instructions and "Files changed: 1 new (vpn/socks5.py)". So the
  // probe looked at the wrong node. Drop the app's own lines, keep what the model wrote, and print every bubble's tail so
  // the next run shows what the log actually held.
  const bubbles = await page.evaluate(() => [...document.querySelectorAll('#log .msg.a')].map((n) => (n.textContent || '').trim()).filter(Boolean));
  for (const [i, t] of bubbles.entries()) console.log('BUBBLE ' + i + ' len=' + t.length + ' tail=' + JSON.stringify(t.slice(-60)));
  const reply = answerBubbles(bubbles).join('\n\n');
  // The clicker is NOT stopped here any more: the repair loop's write asks the same question a person would be asked, and a
  // harness that stops answering at this line reports a permission prompt as a loop failure. It is stopped at the end of the
  // loop block, and every click it made is logged there.
  const approved = await page.evaluate(() => window.__approved || []);
  console.log('APPROVED ' + JSON.stringify(approved));
  console.log('REPLY_BEGIN\n' + reply + '\nREPLY_END');
  fs.writeFileSync(path.join(OUT, 'vpn-reply.txt'), reply, 'utf8');
  check('the answer is not empty', reply.length > 40, 'chars=' + reply.length);

  // Where the files come from. The app renders a file block as a card ("vpn/socks5.py Copy Save Run" then the code), so the
  // DOM text has no fence left: run 47642591008 read 3711 characters of a complete answer and found files=0 because of that,
  // while the app itself showed the file and wrote it. The model's own streamed text is the honest source, so the files are
  // parsed from the response bodies and the DOM reply is only the fallback.
  const streamText = answerFromBodies(bodies);
  const fromStream = parseFiles(streamText);
  const fromDom = parseFiles(reply);
  const files = fromStream.length ? fromStream : fromDom;
  console.log('STREAM_TEXT chars=' + streamText.length + ' files=' + fromStream.length);
  // Why the stream is printed and not only measured: run 47922796340 showed the app rendering a vpn/socks5.py card while
  // this parser found no file in the same answer (3b: STREAM_TEXT chars=2687 files=0, FILES_SOURCE none), and the log held
  // only the length, so the difference could not be settled without the artifact. These lines make the next run say what
  // the stream actually held: whether the fence prefix is there at all, every fence line it saw, and the head and tail of
  // the text with newlines made visible.
  const fences = streamText.split(/\r?\n/).filter((l) => /```/.test(l)).slice(0, 6);
  console.log('STREAM_HAS_FILE_FENCE ' + /```\s*file:/i.test(streamText) + ' HAS_ANY_FENCE ' + /```/.test(streamText) + ' FENCES ' + JSON.stringify(fences));
  console.log('STREAM_HEAD ' + JSON.stringify(streamText.slice(0, 300)));
  console.log('STREAM_TAIL ' + JSON.stringify(streamText.slice(-300)));
  console.log('FILES_SOURCE ' + (fromStream.length ? 'stream' : (fromDom.length ? 'dom' : 'none')));
  fs.writeFileSync(path.join(OUT, 'vpn-stream.txt'), streamText, 'utf8');
  console.log('FILES ' + files.map((f) => f.path + '(' + f.content.length + (f.closed ? '' : ' CUT') + ')').join(' '));
  check('the answer carries a file with a path', files.length > 0, 'files=' + files.length);
  for (const f of files) {
    const dest = path.join(WORK, f.path);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, f.content + '\n', 'utf8');
  }

  if (files.length) {
    console.log('=== running the checker on what Forge wrote');
    const r = spawnSync(process.execPath, [path.join('scripts', 'vpn-benchmark.mjs'), WORK], { encoding: 'utf8', timeout: 180000 });
    console.log(r.stdout || '');
    if (r.stderr) console.log('CHECKER_STDERR ' + r.stderr.slice(0, 2000));
    check('the program Forge wrote really tunnels TCP', r.status === 0, 'checker exit=' + r.status);
  }

  if (LOOP) {
    // The loop, driven the way the panel drives it: the same run() the Fix it button calls. What is recorded is the loop's own
    // verdict, not a verdict this harness invents: attempts used, the stop reason from the closed set, and every check it made.
    // The offer's producer is the app's own check: the loop watches runCheck and offers only after a check comes back failing
    // (core/forge-tools-ui.js, watchCheck). So the row runs the check the app would run, then asks for the offer.
    // What the guarded model port actually returns inside this page, called the same way the proposer calls it. The loop's
    // "no model available" is the port refusing, and the code it refuses with is the measurement, not the sentence.
    // The approval card is drawn into the Tools panel, and that panel is a hidden section until its tab is pressed: a button
    // inside a hidden section has no offsetParent, so the clicker above skipped every permission card in runs #15-#17 and the
    // loop's write stayed refused. A person presses Fix it in that panel, so the panel is where this row works from.
    await page.click('#nav button[data-forge-tools-tab]');
    await page.waitForTimeout(1200);
    const panelOpen = await page.evaluate(() => {
      const p = document.getElementById('forge-tools-panel');
      return { present: !!p, visible: !!(p && p.offsetParent !== null), buttons: p ? [...p.querySelectorAll('button')].map((b) => (b.textContent || '').trim()).filter(Boolean).slice(0, 20) : [] };
    });
    console.log('LOOP_PANEL ' + JSON.stringify(panelOpen));
    const port = await page.evaluate(async () => {
      try {
        const r = await Forge.modelInvoke({ intent: 'Reply with the single word OK.' });
        return { state: r && r.state, code: r && r.code, content: String((r && r.content) || '').slice(0, 40) };
      } catch (e) { return { threw: String((e && e.message) || e) }; }
    });
    console.log('LOOP_PORT ' + JSON.stringify(port));
    // The proposer's own kind of call: the failure plus every project file in one prompt, which is far larger and slower
    // than the tiny probe above. The port has a 120 s default deadline, so this measures whether a real fix-sized call is
    // served or refused, and how long it took.
    const heavy = await page.evaluate(async () => {
      const files = (Forge.state && typeof Forge.state.getFiles === 'function') ? Forge.state.getFiles() : {};
      const body = Object.keys(files).map((n) => '```file:' + n + '\n' + String(files[n]) + '\n```').join('\n');
      const intent = 'The program below failed its check with: OSError: [Errno 98] Address already in use. Send the whole corrected file in one ```file: block.\nProject files:\n' + body;
      const t0 = Date.now();
      // The app's own default for a model call is 120 s, which on a loaded runner is shorter than one honest 7b answer: run
      // 48030390808 served this probe in 105.7 s on one job and timed out at 120.0 s on the other two, same code. The probe is
      // asking how long the port takes, not whether it beats a stopwatch, so it gets a cap long enough to answer the question.
      const HEAVY_CAP_MS = 300000;
      try {
        const r = await Forge.modelInvoke({ intent, timeoutMs: HEAVY_CAP_MS });
        return { state: r && r.state, code: r && r.code, cap: HEAVY_CAP_MS, ms: Date.now() - t0, chars: intent.length, content: String((r && r.content) || '').slice(0, 60) };
      } catch (e) { return { threw: String((e && e.message) || e), cap: HEAVY_CAP_MS, ms: Date.now() - t0, chars: intent.length }; }
    });
    console.log('LOOP_PORT_HEAVY ' + JSON.stringify(heavy));
    if (BROKEN_START) {
      const wrote = await page.evaluate(async (broken) => {
        // A write can come back queued for a permission; the clicker above answers it, and granting RUNS the queued call. So the
        // honest report is whether the project map ends up holding the broken program, and how long that took - not the return
        // value of a call that was only queued.
        try { await Forge.tools.run('project.write', { path: 'vpn/socks5.py', content: broken }); } catch (e) { /* the wait below is the answer */ }
        // A queued write is only drawn when the panel redraws, and the clicker can only press what is drawn: redraw first,
        // then wait for the grant to land in the project map.
        try { if (Forge.fixLoop && typeof Forge.fixLoop.redraw === 'function') Forge.fixLoop.redraw(); } catch (e) { /* the wait below is the answer */ }
        const get = () => (Forge.state && typeof Forge.state.getFiles === 'function') ? Forge.state.getFiles() : {};
        const t0 = Date.now();
        while (Date.now() - t0 < 10000) {
          const held = String((get()['vpn/socks5.py']) || '');
          if (held === broken) return { ok: true, chars: held.length, ms: Date.now() - t0 };
          await new Promise((r) => setTimeout(r, 250));
        }
        return { ok: false, chars: String((get()['vpn/socks5.py']) || '').length };
      }, BROKEN_PROGRAM);
      console.log('LOOP_BROKEN_START ' + JSON.stringify(wrote));
    }
    const checked = await page.evaluate(async (bridgePort) => {
      try {
        // The loop's check producer is the app's own runCheck (core/forge-tools-ui.js reads root.runCheck), not a global the
        // harness drops in: so the harness hands its tunnel test to the app, runs it on the project map, and reports the
        // verdict the same way a V5 build does. Without this the loop is installed but never sees a failure, so it never offers.
        // The app's scripts define their own window.runCheck after the init script, so the harness cannot rely on that global:
        // it installs the tunnel test on the app object itself, which is the function core/forge-tools-ui.js calls.
        // The check returns the errors AND what a passing program has to do: the loop's check wrapper carries the statement to
        // the proposer, which is the thing these rows are measuring.
        const bridgeCheck = async () => {
          const r = await fetch('http://127.0.0.1:' + bridgePort + '/check', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify((Forge.state && typeof Forge.state.getFiles === 'function') ? Forge.state.getFiles() : {}) });
          const out = await r.json();
          return { errors: out.errors, must: out.must };
        };
        // core/forge-tools-ui.js is an IIFE over window: the loop calls window.runCheck, not Forge.runCheck.
        window.runCheck = bridgeCheck;
        Forge.runCheck = bridgeCheck;
        const out = await bridgeCheck();
        const after = Forge.fixLoop.afterCheck(out.errors);
        return { ok: true, errors: out.errors, must: out.must, afterCheck: after, offer: Forge.fixLoop.offer() };
      } catch (e) { return { ok: false, why: String((e && e.message) || e) }; }
    }, bridge.address().port);
    console.log('LOOP_CHECK ' + JSON.stringify(checked).slice(0, 400));
    await page.waitForTimeout(1500);
    const offer = await page.evaluate(() => { try { return Forge.fixLoop ? Forge.fixLoop.offer() : null; } catch (e) { return 'threw: ' + String(e && e.message || e); } });
    console.log('LOOP_OFFER ' + JSON.stringify(offer));
    // A refusal run: the first card is answered with "Refuse", so the loop's stop-on-refusal path is exercised by a row.
    if (process.env.FORGE_REFUSE_FIRST === '1') {
      await page.evaluate(() => { window.__refuseNext = 1; });
      console.log('LOOP_REFUSE_NEXT 1');
    }
    // Set AFTER the broken start is written: the harness's own write has to be granted, the loop's card is the one left alone.
    if (process.env.FORGE_NEVER_ANSWER === '1') {
      await page.evaluate(() => { window.__neverAnswer = 1; });
      console.log('LOOP_NEVER_ANSWER 1');
    }
    const ran = await page.evaluate(async () => {
      try {
        const out = await Forge.fixLoop.run();
        const last = Forge.fixLoop.last() || {};
        const files = (Forge.state && typeof Forge.state.getFiles === 'function') ? Forge.state.getFiles() : {};
        const r = (out && out.result) || {};
        // The milliseconds travel with each attempt: a refusal nobody can time is a cause nobody can name.
        // The milliseconds travel with each attempt: a refusal nobody can time is a cause nobody can name. proposeMs is the
        // proposer's own share of that time, null when the attempt never asked, so a slow model port can be told from a wrong patch.
        const attemptsDetail = (r.attempts || []).map((a) => ({ n: a.attempt, state: a.state, ms: a.ms, proposeMs: typeof a.proposeMs === 'number' ? a.proposeMs : null, wrote: Array.isArray(a.written) ? a.written.length : 0, reason: a.result && a.result.reason }));
        return {
          started: true,
          stop: r.stopped || null,
          stopWhy: r.reason || null,
          attemptCount: (r.attempts || []).length,
          attemptsDetail: attemptsDetail,
          lines: (last.lines || []).slice(-8),
          // What the panel was showing when the run stopped: the grant control has to be on screen for a person to press it.
          panelButtons: (() => { const p = document.getElementById('forge-tools-panel'); return p ? [...p.querySelectorAll('button')].filter((b) => b.offsetParent !== null).map((b) => (b.textContent || '').trim()).filter(Boolean).slice(0, 12) : []; })(),
          files: Object.keys(files).map((k) => k + '(' + String(files[k]).length + ')'),
          map: files,
        };
      } catch (e) { return { started: false, why: String(e && e.message || e) }; }
    });
    // The loop's own verdict, read from the run result the loop returns (stop reason from the closed set, the reason line,
    // and one entry per attempt with the check's state), not from a panel field that may lag.
    console.log('LOOP_RUN ' + JSON.stringify({ started: ran.started, stopped: ran.stop, attempts: ran.attemptCount, files: ran.files, why: ran.stopWhy, attemptsDetail: ran.attemptsDetail, panelButtons: ran.panelButtons }));
    for (const l of (ran.lines || [])) console.log('LOOP_LINE ' + JSON.stringify(l));
    // A run that stopped waiting for a permission has a second half: the person presses Allow, the queued write runs, and then
    // they press Fix it again. That second run's first check IS the re-check of the patched project - the evidence this
    // experiment exists for. Only attempted when the first run stopped on the permission, so no other row is affected.
    if (ran.stop === 'error' && /permission/.test(String(ran.stopWhy || ''))) {
      const again = await page.evaluate(async () => {
        // The clicker grants within 1.5 s; give it room, then look at what the project holds before the second press.
        await new Promise((r) => setTimeout(r, 4000));
        const get = () => (Forge.state && typeof Forge.state.getFiles === 'function') ? Forge.state.getFiles() : {};
        const before = String((get()['vpn/socks5.py']) || '');
        let out = null;
        try { out = await Forge.fixLoop.run(); } catch (e) { return { threw: String((e && e.message) || e) }; }
        const r = (out && out.result) || {};
        const after = String((get()['vpn/socks5.py']) || '');
        return {
          stopped: r.stopped || null,
          why: r.reason || null,
          attempts: (r.attempts || []).length,
          attemptsDetail: (r.attempts || []).map((a) => ({ n: a.attempt, state: a.state, ms: a.ms, wrote: Array.isArray(a.written) ? a.written.length : 0 })),
          beforeChars: before.length,
          afterChars: after.length,
          changed: before !== after,
        };
      });
      console.log('LOOP_RERUN ' + JSON.stringify(again));
    }
    console.log('LOOP_CHECKS ' + JSON.stringify(checks));
    // The patch itself. Character counts say a file changed; a diff says what changed, and a person can judge it.
    // BROKEN_PROGRAM is already one joined string (it is written into the map as text), so it is not an array of lines.
    // A diff that throws must not take the rest of the row with it: the checker verdict below is the row's verdict.
    try {
      const beforeProgram = String(BROKEN_PROGRAM);
      const afterProgram = String((ran.map && ran.map['vpn/socks5.py']) || '');
      if (afterProgram && afterProgram !== beforeProgram) {
        console.log('LOOP_PATCH_DIFF_BEGIN');
        for (const line of unifiedDiff(beforeProgram, afterProgram).slice(0, 140)) console.log('DIFF ' + line);
        console.log('LOOP_PATCH_DIFF_END');
      } else {
        console.log('LOOP_PATCH_DIFF none (the program is unchanged from the broken start)');
      }
    } catch (e) {
      console.log('LOOP_PATCH_DIFF failed (' + String((e && e.message) || e) + ')');
    }
    // The final program, judged by the same checker the row has always used.
    if (ran.map && Object.keys(ran.map).length) {
      const dir = path.join(WORK, 'loop-final');
      for (const [name, content] of Object.entries(ran.map)) {
        const dest = path.join(dir, name);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, String(content), 'utf8');
      }
      const f = spawnSync(process.execPath, [path.join('scripts', 'vpn-benchmark.mjs'), dir], { encoding: 'utf8', timeout: 180000 });
      console.log('LOOP_FINAL_TUNNEL exit=' + f.status + ' ' + String(f.stdout || '').split('\n').filter(Boolean).slice(-3).join(' | '));
      check('the loop ended with a program that tunnels', f.status === 0, 'checker exit=' + f.status);
    } else {
      console.log('LOOP_FINAL_TUNNEL none (the project map was empty after the loop)');
      check('the loop ended with a program that tunnels', false, 'no files in the project map');
    }
    const loopApproved = await page.evaluate(() => { try { clearInterval(window.__approveTimer); } catch { /* none */ } return window.__approved || []; });
    const loopLive = await page.evaluate(() => window.__approvedLive || []);
    console.log('LOOP_WAIT_LINES ' + JSON.stringify(loopLive));
    console.log('LOOP_APPROVED ' + JSON.stringify(loopApproved));
    try { bridge.close(); } catch { /* none */ }
  }

  // Evidence last, and never able to abort the run. Run 47639634452 died on "page.screenshot: Timeout 30000ms exceeded"
  // placed before the file extraction, so a cosmetic step threw away the result the run existed to produce: no FILES line,
  // no checker, nothing written.
  try {
    await page.screenshot({ path: path.join(OUT, 'vpn-chat.png'), timeout: 60000, animations: 'disabled' });
    console.log('SHOT ' + path.join(OUT, 'vpn-chat.png'));
  } catch (e) {
    console.log('SHOT_FAILED ' + String((e && e.message) || e).slice(0, 160));
  }
} catch (e) {
  check('the benchmark ran', false, String((e && e.stack) || e).slice(0, 600));
}
await browser.close();
console.log(failed ? 'VPN_BENCHMARK: FAIL' : 'VPN_BENCHMARK: PASS');
process.exit(failed ? 1 : 0);

// A line diff for the program the loop wrote, so a row carries what changed and not only how many characters did. LCS over
// lines, then every changed line with three lines of context around it, separated by @@ where the changes are apart. It is a
// harness's diff, not a merge tool: no headers, no hunk ranges, bounded by the caller.
function unifiedDiff(a, b, context = 3) {
  const A = String(a).split('\n');
  const B = String(b).split('\n');
  const n = A.length;
  const m = B.length;
  const lcs = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      lcs[i][j] = A[i] === B[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }
  const ops = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (A[i] === B[j]) { ops.push([' ', A[i]]); i += 1; j += 1; }
    else if (lcs[i + 1][j] >= lcs[i][j + 1]) { ops.push(['-', A[i]]); i += 1; }
    else { ops.push(['+', B[j]]); j += 1; }
  }
  while (i < n) { ops.push(['-', A[i]]); i += 1; }
  while (j < m) { ops.push(['+', B[j]]); j += 1; }
  const keep = new Array(ops.length).fill(false);
  ops.forEach((op, k) => {
    if (op[0] === ' ') return;
    for (let d = Math.max(0, k - context); d <= Math.min(ops.length - 1, k + context); d += 1) keep[d] = true;
  });
  const out = [];
  let lastShown = -1;
  ops.forEach((op, k) => {
    if (!keep[k]) return;
    if (lastShown !== -1 && k > lastShown + 1) out.push('@@');
    out.push(op[0] + op[1]);
    lastShown = k;
  });
  return out;
            }
