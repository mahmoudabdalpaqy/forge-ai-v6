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
const MODEL = process.env.FORGE_MODEL || 'qwen2.5-coder:3b';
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
} catch (e) { check('probe ran', false, String(e && e.stack || e).slice(0, 400)); }
await browser.close();
console.log(failed ? 'REAL_PAGE_OLLAMA: FAIL' : 'REAL_PAGE_OLLAMA: PASS');
process.exit(failed ? 1 : 0);
