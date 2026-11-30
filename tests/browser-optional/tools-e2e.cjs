// Optional real-browser test of the Desktop helper + tools panel + tool loop.
//   CHROME=/usr/bin/google-chrome node tests/browser-optional/tools-e2e.cjs   (needs playwright-core)
// Starts: static server (8164), fake model (8181), the real helper (8765) on a temp folder.
const { chromium } = require('playwright-core');
const http = require('http'), fs = require('fs'), path = require('path'), os = require('os'), cp = require('child_process');
const ROOT = path.resolve(__dirname, '../..');
const MIME = { '.js': 'text/javascript', '.html': 'text/html', '.css': 'text/css', '.json': 'application/json' };
const SHOTS = process.env.SHOTS || os.tmpdir();
const srv = http.createServer((q, r) => { const f = path.join(ROOT, q.url.split('?')[0] === '/' ? 'index.html' : decodeURIComponent(q.url.split('?')[0])); fs.readFile(f, (e, d) => { if (e) { r.writeHead(404); r.end(); } else { r.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'text/plain' }); r.end(d); } }); }).listen(8164);
const mock = cp.spawn('node', [path.join(__dirname, 'mock-model.cjs')]);
const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'forgeproj-')); fs.writeFileSync(path.join(proj, 'hello.js'), 'console.log("hello from the laptop", 6*7)'); fs.writeFileSync(path.join(proj, 'notes.txt'), 'x');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'fhome-'));
  // --approve ui is explicit here on purpose: this test exercises the page-approval UX, which is the opt-in weaker mode.
  const helper = cp.spawn('node', [path.join(ROOT, 'helper/forge-helper.cjs'), '--root', proj, '--origin', 'http://127.0.0.1:8164', '--port', '8765', '--approve', 'ui'], { env: { ...process.env, HOME: home, USERPROFILE: home } });
let hout = ''; helper.stdout.on('data', d => { hout += d; });
let fails = 0; const ok = (n, c, x) => { console.log((c ? 'PASS ' : 'FAIL ') + n + (x ? '  ' + x : '')); if (!c) fails++; };
(async () => {
  await new Promise(r => setTimeout(r, 1200));
  const code = (hout.match(/code[^:]*: (\d{6})/) || [])[1]; ok('helper printed a pairing code', !!code);
  const b = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
  const p = await ctx.newPage(); const errs = []; p.on('pageerror', e => errs.push(String(e).slice(0, 140)));
  await p.goto('http://127.0.0.1:8164/?fx=off'); await p.evaluate(() => { const h = document.querySelector('#howx'); h && h.click(); });
  await p.evaluate(() => { cfg.eps = [{ kind: 'ollama', url: 'http://127.0.0.1:8181/v1', model: 'openai', on: true, until: 0 }]; cfg.review = false; save(); localStorage.setItem('forge.agent', 'on'); });
  ok('Tools button exists', await p.locator('#toolsbtn').count() === 1);
  await p.click('#toolsbtn'); await p.waitForTimeout(500);
  await p.screenshot({ path: path.join(SHOTS, 'ui-connect-desktop.png') });
  // wrong code first
  await p.fill('input[aria-label="Pairing code"]', '000000'); await p.click('text=Connect >> nth=-1'); await p.waitForTimeout(600);
  ok('wrong code is refused with a clear message', /wrong code/i.test(await p.locator('#toolspanel main').innerText()));
  await p.fill('input[aria-label="Pairing code"]', code); await p.click('#toolspanel button.go'); await p.waitForTimeout(1500);
  const txt = await p.locator('#toolspanel main').innerText();
  ok('pairs and shows Connected + allowed folder', /Connected/.test(txt) && txt.includes(path.basename(proj)), txt.slice(0, 80).replace(/\n/g, ' '));
  await p.waitForTimeout(800); await p.screenshot({ path: path.join(SHOTS, 'ui-connected-desktop.png') });
  await p.click('#toolspanel .tp-top button'); await p.waitForTimeout(200);
  // tool loop: read tool
  const send = async t => { await p.fill('#inp', t); await p.click('#send'); for (let i = 0; i < 40; i++) { await p.waitForTimeout(500); if (await p.evaluate(() => !busy)) break; } await p.waitForTimeout(500); };
  await send('TOOLTEST list the files in the project');
  const log1 = await p.locator('#log').innerText();
  ok('model asked for fs.list, helper answered, model saw the file names', /TOOLDONE/.test(log1) && /hello\.js/.test(log1) && /notes\.txt/.test(log1), log1.slice(-200).replace(/\n/g, ' '));
  // run tool needs Act + approval
  await send('TOOLTEST2 run hello.js');
  const logA = await p.locator('#log').innerText();
  ok('in Ask mode a run tool is refused', /Act mode/.test(logA) || /changes things/.test(logA), logA.slice(-160).replace(/\n/g, ' '));
  await p.evaluate(() => localStorage.setItem('forge.toolmode', 'act'));
  const sendP = send('TOOLTEST2 run hello.js again');
  await p.waitForFunction(() => document.querySelector('#toolsbtn .dot.a'), null, { timeout: 15000 }).catch(() => {});
  ok('button shows the amber waiting dot', await p.evaluate(() => !!document.querySelector('#toolsbtn .dot.a')));
  await p.evaluate(() => Forge.toolsUI.open('approvals')); await p.waitForTimeout(500);
  await p.screenshot({ path: path.join(SHOTS, 'ui-approval-desktop.png') });
  const appr = await p.locator('#toolspanel main').innerText();
  ok('approval card shows the exact command', /node hello\.js/.test(appr), appr.slice(0, 120).replace(/\n/g, ' '));
  const before = fs.existsSync(path.join(proj, 'ran.txt'));
  await p.click('#toolspanel button.go'); await sendP; await p.waitForTimeout(800);
  const logB = await p.locator('#log').innerText();
  ok('after Approve the command ran and the model saw its output', /hello from the laptop 42/.test(logB), logB.slice(-220).replace(/\n/g, ' '));
  // files changed + log + tools + team views
  for (const [tab, shot] of [['log', 'ui-log-desktop.png'], ['tools', 'ui-tools-desktop.png'], ['team', 'ui-team-desktop.png'], ['changes', 'ui-changes-desktop.png']]) { await p.evaluate(t => Forge.toolsUI.open(t), tab); await p.waitForTimeout(700); await p.screenshot({ path: path.join(SHOTS, shot) }); }
  await p.evaluate(() => Forge.toolsUI.open('log')); await p.waitForTimeout(700);
  const lg = await p.locator('#toolspanel main').innerText(); ok('log lists run-start and approval', /run-start/.test(lg) && /run-end/.test(lg));
  // tool health (helper-based and local)
  const hl = await p.evaluate(async () => Forge.tools.health({ group: 'files' })); ok('health check passes for file tools', hl['fs.read'] === 'ok' && hl['fs.list'] === 'ok', JSON.stringify(hl));
  const hu = await p.evaluate(async () => Forge.tools.health({ group: 'utils' })); ok('health check for local utils', Object.values(hu).every(v => v === 'ok' || v === 'untested'), JSON.stringify(hu));
  // kill switch
  await p.evaluate(() => { document.querySelector('#toolspanel').className = ''; localStorage.setItem('forge.agent', 'off'); });
  await send('TOOLTEST list the files again'); const log3 = await p.locator('#log').innerText();
  ok('forge.agent=off: the tool loop does not run', !/TOOLDONE/.test(log3.split('TOOLTEST list the files again').pop()));
  // phone width
  await p.setViewportSize({ width: 390, height: 844 }); await p.evaluate(() => Forge.toolsUI.open('connect')); await p.waitForTimeout(600);
  await p.screenshot({ path: path.join(SHOTS, 'ui-connected-phone.png') });
  await p.evaluate(() => Forge.toolsUI.open('tools')); await p.waitForTimeout(500); await p.screenshot({ path: path.join(SHOTS, 'ui-tools-phone.png') });
  ok('no page errors', errs.length === 0, JSON.stringify(errs));
  // master kill switch
  const p2 = await ctx.newPage(); await p2.addInitScript(() => localStorage.setItem('forge.tools', 'off')); await p2.goto('http://127.0.0.1:8164/?fx=off');
  ok('forge.tools=off hides the Tools button', await p2.locator('#toolsbtn').count() === 0);
  await b.close(); srv.close(); mock.kill(); helper.kill();
  console.log(fails ? fails + ' FAILED' : 'ALL PASSED'); process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); mock.kill(); helper.kill(); process.exit(2); });
