// Optional real-browser checks (not part of `npm test`). Needs: playwright-core + a Chrome binary.
//   CHROME=/usr/bin/google-chrome node tests/browser-optional/run.cjs
// Starts a static server for this repo and the fake model server, then checks the safety layer in a real page.
const { chromium } = require('playwright-core');
const http = require('http'), fs = require('fs'), path = require('path'), cp = require('child_process');
const ROOT = path.resolve(__dirname, '../..');
const MIME = { '.js': 'text/javascript', '.html': 'text/html', '.css': 'text/css', '.json': 'application/json' };
const srv = http.createServer((q, r) => { const f = path.join(ROOT, q.url.split('?')[0] === '/' ? 'index.html' : decodeURIComponent(q.url.split('?')[0])); fs.readFile(f, (e, d) => { if (e) { r.writeHead(404); r.end(); } else { r.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'text/plain' }); r.end(d); } }); }).listen(8164);
const mock = cp.spawn('node', [path.join(__dirname, 'mock-model.cjs')]);
let fails = 0; const ok = (n, c, x) => { console.log((c ? 'PASS ' : 'FAIL ') + n + (x ? '  ' + x : '')); if (!c) fails++; };
(async () => {
  await new Promise(r => setTimeout(r, 600));
  const b = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const ctxb = await b.newContext({ acceptDownloads: true, viewport: { width: 390, height: 844 } });
  await ctxb.addInitScript(() => { const o = Storage.prototype.setItem; Storage.prototype.setItem = function (k, v) { if (window.__fillStorage && k === 'forge.hist') { const e = new Error('full'); e.name = 'QuotaExceededError'; throw e; } return o.call(this, k, v); }; });
  const p = await ctxb.newPage(); const errs = []; p.on('pageerror', e => errs.push(String(e).slice(0, 120)));
  const gem = []; await p.route('https://generativelanguage.googleapis.com/**', r => { gem.push({ url: r.request().url(), key: r.request().headers()['x-goog-api-key'] }); r.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }, contentType: 'application/json', body: '{"models":[]}' }); });
  await p.goto('http://127.0.0.1:8164/?fx=off'); await p.evaluate(() => { const h = document.querySelector('#howx'); h && h.click(); });
  await p.evaluate(() => { cfg.eps = [{ kind: 'ollama', url: 'http://127.0.0.1:8181/v1', model: 'openai', on: true, until: 0 }]; cfg.review = false; save(); });
  const send = async t => { await p.fill('#inp', t); await p.click('#send'); for (let i = 0; i < 30; i++) { await p.waitForTimeout(500); if (await p.evaluate(() => !busy)) break; } await p.waitForTimeout(500); };

  // 4 unsafe path + 7 diff note + undo
  await send('EVIL PATH please');
  const f1 = await p.evaluate(() => Object.keys(files));
  ok('#4 ../ path never reaches the files map', !f1.some(k => k.includes('..')), JSON.stringify(f1));
  ok('#4 the safe file in the same reply is kept', f1.includes('app/ok.py'));
  const note = await p.evaluate(() => (document.querySelector('.diffnote') || {}).innerText || '');
  ok('#7 "files changed" note with Undo shown', /Files changed/.test(note) && /Undo/.test(note), note.replace(/\n/g, ' | ').slice(0, 100));
  await p.click('.diffnote button'); await p.waitForTimeout(400);
  ok('#7 Undo removes the change', (await p.evaluate(() => Object.keys(files))).length === 0);

  // 1 Python isolation
  const py = await p.evaluate(async () => {
    const a = await runPy('print(6*7)', { 'main.py': 'print(6*7)' });
    const b2 = await runPy('import js\ntry:\n    print("LEAK", js.parent.Forge)\nexcept Exception as e:\n    print("BLOCKED", type(e).__name__)\ntry:\n    print("LEAK", js.localStorage.getItem("forge.cfg"))\nexcept Exception as e:\n    print("BLOCKED2", type(e).__name__)', {});
    return { a, b2, frames: document.querySelectorAll('iframe[sandbox="allow-scripts"]').length };
  });
  ok('#1 Python runs in the sandbox frame', py.a.ok && /42/.test(py.a.out), JSON.stringify(py.a).slice(0, 80));
  ok('#1 Python cannot reach window.Forge or localStorage', /BLOCKED/.test(py.b2.out) && !/LEAK/.test(py.b2.out), py.b2.out.replace(/\n/g, ' ').slice(0, 120));
  const loop = await p.evaluate(() => Forge.hardeningState.pyIsolated());
  ok('#1 isolation switch is on', loop === true);

  // 5 Gemini key in header
  await p.evaluate(() => fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=200&key=FAKEKEY123').then(r => r.json()));
  ok('#5 key not in URL, sent as x-goog-api-key', gem.length === 1 && !/FAKEKEY123/.test(gem[0].url) && gem[0].key === 'FAKEKEY123', JSON.stringify({ url: gem[0] && gem[0].url, hdr: gem[0] && !!gem[0].key }));

  // 3 vendored JSZip + zip content
  const hasZip = await p.evaluate(() => typeof window.JSZip);
  ok('#3 JSZip is loaded from our own repo file', hasZip === 'function');
  await p.evaluate(() => { files['a/b.txt'] = 'hi'; save(); });
  await p.click('nav button[data-t=prev]');
  const [dl] = await Promise.all([p.waitForEvent('download', { timeout: 15000 }), p.click('#dl')]);
  ok('#3 zip download works with the vendored library', /\.zip$/.test(dl.suggestedFilename()), dl.suggestedFilename());

  // 6 CSP in preview
  await p.evaluate(() => { files['index.html'] = '<html><head><title>t</title></head><body><form action="https://example.com/x"><button>go</button></form></body></html>'; save(); render(); });
  await p.waitForTimeout(600);
  const csp = await p.evaluate(() => ($('#frame').srcdoc || '').includes('Content-Security-Policy'));
  ok('#6 preview page carries a CSP meta tag', csp);

  // 10 storage full notice
  await p.click('nav button[data-t=chat]');
  await p.evaluate(() => { window.__fillStorage = true; });
  await send('hello');
  const stat = await p.evaluate(() => document.querySelector('#stat').textContent + ' ' + document.querySelector('#log').innerText);
  ok('#10 full storage is reported to the user', /storage is (FULL|full)/.test(stat));
  ok('no page errors from the new layer', !errs.some(e => /app15|forge-hardening|app14|forge-engine/.test(e)), JSON.stringify(errs).slice(0, 160));
  // kill switch: with forge.addons=off the app is exactly the base
  const p2 = await (await b.newContext()).newPage(); await p2.addInitScript(() => localStorage.setItem('forge.addons', 'off'));
  await p2.goto('http://127.0.0.1:8164/?fx=off');
  const off = await p2.evaluate(() => ({ badge: !!document.querySelector('#modebadge'), hard: typeof Forge.hardeningState, mode: document.querySelector('#mode').value }));
  ok('kill switch: no badge, no safety layer, base mode select untouched', !off.badge && off.hard === 'undefined' && off.mode === 'discuss', JSON.stringify(off));
  await b.close(); srv.close(); mock.kill();
  console.log(fails ? fails + ' check(s) failed' : 'all browser checks passed'); process.exit(fails ? 1 : 0);
})();
