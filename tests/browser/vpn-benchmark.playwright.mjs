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

const browser = await chromium.launch(CHANNEL ? { channel: CHANNEL, headless: true } : { headless: true });
console.log('BROWSER ' + (CHANNEL || 'chromium') + ' ' + browser.version());
const context = await browser.newContext({ locale: 'ar-EG', viewport: { width: 1200, height: 800 } });
// One fixed seed for every row, so a row that moves means the code moved. Without it a sampling difference reads as a
// regression: the same 7b on the same task wrote three files in one run and one file in the next, with an identical request.
// The seed is put on the request here, in the harness, and not in the app: the app has no seed knob and a person's chat should
// not get one, so the harness makes the row repeatable and the REQ line shows the seed the daemon actually received.
const SEED = Number(process.env.FORGE_SEED || 4242);
console.log('SEED ' + SEED);
await context.addInitScript(() => { try { localStorage.setItem('forge.ui.lang', 'ar'); localStorage.setItem('forge.seen', '1'); } catch { /* none */ } });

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
      const words = /^(موافق|سماح|تشغيل|السماح|approve|allow|run)$/i;
      for (const b of document.querySelectorAll('button')) {
        if (b.disabled || b.offsetParent === null) continue;
        const t = (b.textContent || '').trim();
        if (words.test(t)) { b.click(); window.__approved.push(t); }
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
  const approved = await page.evaluate(() => { try { clearInterval(window.__approveTimer); } catch { /* none */ } return window.__approved || []; });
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
