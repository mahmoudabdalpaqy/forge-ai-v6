// Real-browser E2E (Playwright + system Chrome). Run: npm i playwright-core; node tests/e2e/editor.e2e.cjs <url>
// Not part of the node:test suite (needs a browser). Dismisses the first-run panel, creates a TS file, types in Monaco, checks TS diagnostics.
const { chromium } = require('playwright-core');
(async () => {
  const url = process.argv[2];
  const b = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const p = await b.newPage({ viewport: { width: 1280, height: 800 } });
  const errs = [], bad = [];
  p.on('pageerror', e => errs.push('PAGEERR ' + String(e).slice(0, 160)));
  p.on('console', m => { if (m.type() === 'error') errs.push('CONSOLE ' + m.text().slice(0, 160)); });
  p.on('response', r => { if (r.status() >= 400) bad.push(r.status() + ' ' + r.url().replace(url, '')); });
  await p.goto(url, { waitUntil: 'load' });
  const res = {};
  const step = async (n, f) => { try { res[n] = await f(); } catch (e) { res[n] = 'FAIL ' + String(e).slice(0, 200); } };
  await step('tabs', () => p.$$eval('#nav button', bs => bs.map(x => x.dataset.t).join(',')));
  await p.click('#howx'); await p.click('#nav button[data-t=code]'); await p.waitForTimeout(5000);
  await step('monacoDom', () => p.$$eval('.monaco-editor', e => e.length));
  await step('mode', () => p.evaluate(() => Forge.ide.editor.getMode()));
  await step('loaded', () => p.evaluate(() => Forge.ide.editor.isMonacoLoaded()));
  await step('create', () => p.evaluate(() => { const w = Forge.ide.workspace; const r = w.createFile('e2e/hello.ts', 'const a: number = 1;\n'); const o = w.openFile('e2e/hello.ts'); return JSON.stringify([r.ok, o && o.ok]); }));
  await p.waitForTimeout(3000);
  await step('monacoDomAfterOpen', () => p.$$eval('.monaco-editor', e => e.length));
  await step('currentFile', () => p.evaluate(() => Forge.ide.editor.getCurrentFile()));
  await step('type', async () => { await p.click('.monaco-editor .view-lines'); await p.keyboard.press('Control+End'); await p.keyboard.type('const b: string = 5; // e2e-marker'); await p.waitForTimeout(800); return (await p.$eval('.monaco-editor .view-lines', e => e.innerText)).includes('e2e-marker'); });
  await step('draftSynced', () => p.evaluate(() => Forge.ide.workspace.getContent('e2e/hello.ts').includes('e2e-marker')));
  await step('dirty', () => p.evaluate(() => Forge.ide.workspace.isDirty('e2e/hello.ts')));
  await step('save', () => p.evaluate(() => { const r = Forge.ide.workspace.saveFile('e2e/hello.ts'); return JSON.stringify(r) + ' dirty=' + Forge.ide.workspace.isDirty('e2e/hello.ts'); }));
  await step('realTsMarkersOnFile', () => p.evaluate(() => { const ms = monaco.editor.getModels().filter(m => String(m.uri).includes('hello.ts')); return ms.map(m => monaco.editor.getModelMarkers({ resource: m.uri }).map(x => x.message.slice(0, 60))); }));
  await step('tsDiagnostics', () => p.evaluate(async () => { if (!window.monaco) return 'nomonaco'; const m = monaco.editor.createModel('const x: number = "str";', 'typescript'); await new Promise(r => setTimeout(r, 6000)); const k = monaco.editor.getModelMarkers({ resource: m.uri }).length; return 'markers=' + k; }));
  await p.screenshot({ path: '/tmp/pw/code.png' });
  console.log(JSON.stringify(res, null, 1)); console.log('errors', JSON.stringify(errs.slice(0, 6))); console.log('http>=400', JSON.stringify(bad.slice(0, 8)));
  await b.close();
})();
