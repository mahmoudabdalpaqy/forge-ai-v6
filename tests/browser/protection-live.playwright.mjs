// The built page, in a real browser, doing what a person would see: the protection line states what is in force, and a tool that
// runs a program on this computer is refused there - not only inside the isolated unit tests. That difference matters: a flag can
// be on in a test and off in the artifact, and the bundle is what the page actually loads.
//
// Run: node tests/browser/protection-live.playwright.mjs   (after npm run build; needs a local Chrome or FORGE_CHROME set)
import { chromium } from 'playwright-core';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const chrome = process.env.FORGE_CHROME || '/usr/bin/google-chrome';
const page_url = process.env.FORGE_APP_URL || pathToFileURL(path.resolve('dist/index.html')).href;
const browser = await chromium.launch({ executablePath: chrome, args: ['--no-sandbox', '--allow-file-access-from-files'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e.message).slice(0, 200)));
await page.goto(page_url, { waitUntil: 'load' });
await page.waitForTimeout(2500);

const seen = await page.evaluate(async () => {
  const bar = document.getElementById('protection');
  const P = window.ForgeProtection;
  const out = {
    bar: bar ? { text: bar.textContent, level: bar.getAttribute('data-protection') } : null,
    protectionGlobal: !!P,
    line: P ? P.protectionLine('en', {}) : null,
    installed: !!(window.Forge && Forge.toolRuntime && Forge.toolRuntime.installed),
    refusal: null,
  };
  // The escape path: ask the page's own tool entry point for a helper tool. The guard runs before anything else, so this is
  // refused with a code and the program never starts.
  try {
    const res = await Forge.tools.run('pc.exec', { cmd: 'echo pwned', cwd: '.' });
    out.refusal = res && typeof res === 'object' ? { ok: res.ok, code: res.code || null } : { ok: null, code: null };
  } catch (e) {
    out.refusal = { ok: false, code: e && e.code ? e.code : 'threw' };
  }
  return out;
});
await browser.close();

const problems = [];
if (!seen.bar) problems.push('no #protection element in the built page');
else {
  if (seen.bar.level !== 'partial') problems.push('protection level is ' + seen.bar.level + ', expected partial on a fresh profile');
  if (!/Protection|الحماية/.test(seen.bar.text || '')) problems.push('the line does not say what it is: ' + JSON.stringify(seen.bar.text));
}
if (!seen.protectionGlobal) problems.push('ForgeProtection is not on the page');
if (!seen.installed) problems.push('the tool runtime is not installed in the built page');
if (!seen.refusal) problems.push('the tool call produced no answer at all');
else if (seen.refusal.ok === true) problems.push('pc.exec RAN in the built page: ' + JSON.stringify(seen.refusal));
else if (!/^E_TOOL_/.test(String(seen.refusal.code))) problems.push('refused with an unexpected code: ' + seen.refusal.code);
console.log(JSON.stringify({ page: page_url, seen, errors: errors.slice(0, 3), problems }, null, 1));
if (problems.length) { console.error('FAIL: ' + problems.join('; ')); process.exit(1); }
console.log('PASS: the built page states the protection level and refuses a helper tool call');
