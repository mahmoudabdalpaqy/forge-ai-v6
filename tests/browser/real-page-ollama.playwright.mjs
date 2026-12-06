#!/usr/bin/env node
// tests/browser/real-page-ollama.playwright.mjs
// The REAL app page (index.html served by helper/forge-serve.cjs at FORGE_APP_URL) talks to a REAL Ollama (127.0.0.1:11434) from a real browser.
// Steps: (1) the app's own Forge.models.testConnection('ollama') (GET /v1/models, then POST /v1/chat/completions) from the page,
// (2) an Arabic question sent from the page, the reply printed in full, (3) a screenshot of the app with the Arabic UI.
// What it can show: the page's origin is accepted by Ollama and the model answers. What it can NOT show: that the Arabic answer is good (read the printed text),
// his machine, his fonts, his Ollama.
import fs from 'node:fs';
import { chromium } from 'playwright-core';
const URL_ = process.env.FORGE_APP_URL || 'http://127.0.0.1:8787/index.html';
const CHANNEL = process.env.FORGE_BROWSER_CHANNEL || null;
const OUT = process.env.FORGE_SHOT_DIR || 'shots';
const MODEL = process.env.FORGE_MODEL || 'qwen2.5-coder:7b';
fs.mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch(CHANNEL ? { channel: CHANNEL, headless: true } : { headless: true });
console.log('BROWSER ' + (CHANNEL || 'chromium') + ' ' + browser.version());
const context = await browser.newContext({ locale: 'ar-EG', viewport: { width: 1100, height: 700 } });
await context.addInitScript(() => { try { localStorage.setItem('forge.ui.lang', 'ar'); localStorage.setItem('forge.seen', '1'); } catch { /* none */ } });
let failed = 0; const check = (n, ok, d) => { console.log((ok ? 'PASS ' : 'FAIL ') + n + (d ? ' :: ' + d : '')); if (!ok) failed += 1; };
try {
  const page = await context.newPage();
  await page.goto(URL_, { timeout: 60000 });
  await page.waitForFunction('!!(window.Forge && Forge.models && Forge.models.testConnection)', null, { timeout: 30000 });
  console.log('PAGE_ORIGIN ' + await page.evaluate(() => location.origin));
  const conn = await page.evaluate(async () => { try { const r = await Forge.models.testConnection('ollama', { url: 'http://127.0.0.1:11434/v1' }); return JSON.parse(JSON.stringify(r)); } catch (e) { return { threw: String(e && e.message || e) }; } });
  console.log('TEST_CONNECTION ' + JSON.stringify(conn).slice(0, 600));
  check('the app page tests Ollama through its own gateway', conn && conn.ok === true, conn && (conn.modelId || conn.code || conn.threw));
  const ans = await page.evaluate(async (model) => {
    try {
      const r = await fetch('http://127.0.0.1:11434/v1/chat/completions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model, stream: false, temperature: 0, max_tokens: 120, messages: [{ role: 'user', content: 'اكتب جملتين قصيرتين بالعربية الفصحى تشرحان ما هي البرمجة.' }] }) });
      const j = await r.json(); return { status: r.status, text: j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content };
    } catch (e) { return { threw: String(e && e.message || e) }; }
  }, MODEL);
  console.log('ARABIC_REPLY_STATUS ' + ans.status + (ans.threw ? ' threw ' + ans.threw : ''));
  console.log('ARABIC_REPLY_TEXT_BEGIN\n' + (ans.text || '') + '\nARABIC_REPLY_TEXT_END');
  const arLetters = ((ans.text || '').match(/[\u0600-\u06FF]/g) || []).length;
  check('an Arabic question gets an answer containing Arabic letters', ans.status === 200 && arLetters >= 10, 'arabic letters=' + arLetters);
  await page.screenshot({ path: OUT + '/app-from-8787.png' });
  console.log('SHOT ' + OUT + '/app-from-8787.png');

  // The settings panel must say, in Arabic, which local model runs and how big it is.
  await page.click('#nav button[data-t="set"]');
  await page.waitForFunction(() => { const el = document.querySelector('.local-model-line'); return !!el && el.textContent.trim().length > 0; }, null, { timeout: 60000 });
  const line = await page.evaluate(() => document.querySelector('.local-model-line').textContent.trim());
  console.log('LOCAL_MODEL_LINE ' + line);
  check('the settings panel names the running local model and its size in Arabic', line.includes(MODEL) && /جيجابايت/.test(line), line);
  await page.screenshot({ path: OUT + '/settings-local-model.png' });
  console.log('SHOT ' + OUT + '/settings-local-model.png');

  // The app's own chat, twice: the light model and the large one, same question, so the two replies can be compared by eye.
  // The settings row is found by its .local-model-line, not by its title text, so a translated title cannot break it.
  const runChat = async (model, shot) => {
    try {
      // Watch the network, not just the page: a reply that stops mid-sentence is a streaming defect in the app,
      // and it must not look like a short answer.
      const net = [];
      const onResp = async (resp) => {
        const u = resp.url();
        if (!/chat\/completions|\/api\/chat/.test(u)) return;
        try {
          const body = await resp.text();
          net.push({ url: u.replace(/^https?:\/\/[^/]+/, ''), status: resp.status(), bytes: body.length, finished: /\[DONE\]|"done":\s*true/.test(body), tail: body.slice(-60) });
        } catch (e) { net.push({ url: u, err: String((e && e.message) || e).slice(0, 80) }); }
      };
      page.on('response', onResp);
      await page.click('#nav button[data-t="set"]');
      await page.waitForFunction(() => !!document.querySelector('.local-model-line'), null, { timeout: 60000 });
      await page.evaluate(() => {
        const row = document.querySelector('.local-model-line').closest('.prov');
        if (!row) throw new Error('the local-model line has no provider row');
        const chk = row.querySelector('input[type=checkbox]');
        if (chk && !chk.checked) chk.click();
        const lm = row.querySelector('button.lm');
        if (lm) lm.click();
      });
      const optCount = await page.waitForFunction(() => {
        const row = document.querySelector('.local-model-line').closest('.prov');
        const sel = row && row.querySelector('select.m');
        return sel && sel.options.length > 1 ? sel.options.length : false;
      }, null, { timeout: 120000 }).then((h) => h.jsonValue()).catch((e) => 'none: ' + String(e.message || e).slice(0, 120));
      console.log('MODEL_OPTIONS ' + model + ' -> ' + optCount);
      if (typeof optCount === 'string') {
        const err = await page.evaluate(() => { const m = document.querySelector('.prov .msg2'); return m ? m.textContent.trim().slice(0, 200) : '(no .msg2 text)'; });
        console.log('MODEL_LOAD_MESSAGE ' + err);
      }
      await page.evaluate((m) => {
        const row = document.querySelector('.local-model-line').closest('.prov');
        const sel = row.querySelector('select.m');
        const opt = [...sel.options].find((o) => o.value === m);
        if (!opt) throw new Error('the model ' + m + ' is not in the list: ' + [...sel.options].map((o) => o.value).join(','));
        sel.value = m; sel.dispatchEvent(new Event('change'));
      }, model);
      // Why the app would refuse to send: its own provider list and its own chain, read from the page.
      const cfgDump = await page.evaluate(() => { try { return JSON.stringify(cfg.eps.map((e) => ({ kind: e.kind, on: e.on, model: e.model, untilInMs: (e.until || 0) - Date.now(), mc: e.mc || null, pinned: !!e.pinned, ready: ready(e) }))); } catch (e) { return 'ERR ' + e.message; } });
      console.log('CFG_STATE_' + model + ' ' + cfgDump);
      const chainDump = await page.evaluate(async () => { try { const L = await chainList(); return JSON.stringify(L.map((x) => x.e.kind + ':' + x.m)); } catch (e) { return 'ERR ' + e.message; } });
      console.log('CHAIN_' + model + ' ' + chainDump);
      console.log('STAT_BEFORE_' + model + ' ' + await page.evaluate(() => { const s = document.querySelector('#stat'); return s ? s.textContent.trim() : ''; }));
      console.log('SEND_LABEL_BEFORE_' + model + ' ' + await page.evaluate(() => document.querySelector('#send').textContent.trim()));
      await page.click('#nav button[data-t="chat"]');
      await page.fill('#inp', 'اكتب جملتين قصيرتين بالعربية الفصحى تشرحان ما هي البرمجة.');
      await page.click('#send');
      await page.waitForTimeout(4000);
      console.log('STAT_AFTER_' + model + ' ' + await page.evaluate(() => { const s = document.querySelector('#stat'); return s ? s.textContent.trim() : ''; }) + ' | send_label=' + await page.evaluate(() => document.querySelector('#send').textContent.trim()));
      // Wait for the reply to stop growing, not just to start: 8 polls of 500 ms with unchanged text means it settled.
      await page.waitForFunction(() => {
        const a = [...document.querySelectorAll('#log .msg.a')];
        const last = a[a.length - 1];
        if (!last) return false;
        const t = last.textContent || '';
        if (window.__lastT === t) { window.__stable = (window.__stable || 0) + 1; } else { window.__lastT = t; window.__stable = 0; }
        return window.__stable >= 8;
      }, null, { timeout: 420000, polling: 500 });
      await page.waitForTimeout(1500);
      page.off('response', onResp);
      console.log('NET_' + model + ' ' + JSON.stringify(net));
      const uiReply = await page.evaluate(() => { const a = [...document.querySelectorAll('#log .msg.a')]; return a.length ? a[a.length - 1].textContent.trim() : ''; });
      console.log('UI_REPLY_' + model + '_BEGIN\n' + uiReply + '\nUI_REPLY_' + model + '_END');
      const letters = (uiReply.match(/[\u0600-\u06FF]/g) || []).length;
      const finished = net.some((n) => n && n.finished === true);
      check('the app chat answers in Arabic on ' + model + ' and the reply is whole', letters >= 40 && finished, 'letters=' + letters + ' stream_finished=' + finished);
      await page.screenshot({ path: OUT + '/' + shot });
      console.log('SHOT ' + OUT + '/' + shot);
      // A message left queued keeps the button in Stop mode, which would make the next run's click a Stop.
      const wasBusy = await page.evaluate(() => { try { return !!busy; } catch (e) { return null; } });
      if (wasBusy) {
        await page.click('#send');
        await page.waitForFunction(() => { try { return !busy; } catch (e) { return true; } }, null, { timeout: 20000 }).catch(() => {});
        console.log('QUEUE_STOPPED_' + model);
      }
    } catch (e) {
      console.log('UI_CHAT_FAILED ' + model + ' ' + String((e && e.message) || e).slice(0, 300));
    }
  };
  await runChat('qwen2.5-coder:3b', 'app-chat-light.png');
  await runChat('qwen2.5-coder:7b', 'app-chat-large.png');
} catch (e) { check('probe ran', false, String(e && e.stack || e).slice(0, 400)); }
await browser.close();
console.log(failed ? 'REAL_PAGE_OLLAMA: FAIL' : 'REAL_PAGE_OLLAMA: PASS');
process.exit(failed ? 1 : 0);
