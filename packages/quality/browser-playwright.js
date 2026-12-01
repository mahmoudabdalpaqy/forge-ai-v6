// @ts-nocheck - Node-only harness file: the app tsconfig has no node types, and this file is never part of the app.
/* global document */
// P6 slice 4: the REAL browser adapter. Node harness ONLY: it loads playwright-core (a devDependency, no browser download) and
// drives an INSTALLED Chrome/Chromium. The app never imports this file. A missing playwright-core or browser is an unavailable
// adapter (not-run / tool-missing), never a pass. Proven here by tests/quality/browser.test.js against headless Chrome.
import fs from 'node:fs';
import { createUnavailableAdapter } from './browser.js';

export const CHROME_CANDIDATES = Object.freeze(['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']);

/** @returns {Promise<any>} an adapter; `available:false` with a reason when playwright-core or a browser is missing */
export async function createPlaywrightAdapter(opts = {}) {
  let chromium;
  try { ({ chromium } = await import(/* @vite-ignore */ 'playwright-core')); } catch (e) { return createUnavailableAdapter(`playwright-core is not installed (${String(e && e.code || e).slice(0, 60)})`); }
  // --no-sandbox below disables Chrome's renderer sandbox: fine in a container, a reduced guard on a user machine; only loopback URLs are allowed.
  const exe = opts.executablePath || CHROME_CANDIDATES.find((p) => fs.existsSync(p));
  if (!exe) return createUnavailableAdapter('no installed Chrome or Chromium was found; no browser is downloaded');
  if (opts.executablePath && !fs.existsSync(opts.executablePath)) return createUnavailableAdapter(`the given browser path does not exist: ${opts.executablePath}`);
  let browser = null; let page = null;
  const consoleMsgs = []; const pageErrors = []; const failed = [];
  const timeout = opts.timeoutMs || 10000;
  return {
    available: true,
    async open(url) {
      browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--no-sandbox'] });
      const ctx = await browser.newContext({ viewport: { width: 1000, height: 700 } });
      page = await ctx.newPage();
      page.setDefaultTimeout(timeout);
      page.on('console', (m) => consoleMsgs.push({ type: m.type(), text: m.text().slice(0, 500) }));
      page.on('pageerror', (e) => pageErrors.push(String(e && e.message || e).slice(0, 500)));
      page.on('requestfailed', (r) => failed.push(`${r.method()} ${r.url().slice(0, 200)}: ${r.failure() && r.failure().errorText}`));
      page.on('response', (r) => { if (r.status() >= 400) failed.push(`${r.request().method()} ${r.url().slice(0, 200)}: HTTP ${r.status()}`); });
      await page.goto(url, { waitUntil: 'load' });
    },
    async act(step) {
      if (step.action === 'goto') await page.goto(step.value || step.url, { waitUntil: 'load' });
      else if (step.action === 'click') await page.click(step.selector);
      else if (step.action === 'fill') await page.fill(step.selector, step.value);
      else if (step.action === 'press') await page.press(step.selector, step.value);
      else if (step.action === 'wait') await page.waitForTimeout(Math.min(Number(step.value) || 100, 2000));
    },
    async capture() {
      const screenshot = new Uint8Array(await page.screenshot({ type: 'png' }));
      const visibleText = await page.evaluate(() => (document.body ? document.body.innerText : ''));
      return { screenshot, console: consoleMsgs.splice(0), pageErrors: pageErrors.splice(0), failedRequests: failed.splice(0), visibleText, url: page.url() };
    },
    async close() { if (browser) await browser.close(); browser = null; },
  };
}
