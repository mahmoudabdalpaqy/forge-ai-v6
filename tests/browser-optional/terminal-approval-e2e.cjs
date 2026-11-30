// Optional real-browser test: terminal approval is the DEFAULT. The page shows guidance instead of
// Approve buttons, a page-side approve call is refused, and answering y in the helper terminal runs the command.
//   CHROME=/usr/bin/google-chrome node tests/browser-optional/terminal-approval-e2e.cjs   (needs playwright-core)
const { chromium } = require('playwright-core');
const http = require('http'), fs = require('fs'), path = require('path'), os = require('os'), cp = require('child_process');
const ROOT = path.resolve(__dirname, '../..');
const MIME = { '.js': 'text/javascript', '.html': 'text/html', '.css': 'text/css', '.json': 'application/json' };
const SHOTS = process.env.SHOTS || os.tmpdir();
const srv = http.createServer((q, r) => { const f = path.join(ROOT, q.url.split('?')[0] === '/' ? 'index.html' : decodeURIComponent(q.url.split('?')[0])); fs.readFile(f, (e, d) => { if (e) { r.writeHead(404); r.end(); } else { r.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'text/plain' }); r.end(d); } }); }).listen(8164);
const mock = cp.spawn('node', [path.join(__dirname, 'mock-model.cjs')]);
const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'forgeproj-')); fs.writeFileSync(path.join(proj, 'hello.js'), 'console.log("hello from the laptop", 6*7)'); fs.writeFileSync(path.join(proj, 'notes.txt'), 'x');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'fhome-'));
// NO --approve flag on purpose: this test pins the default mode (terminal).
const helper = cp.spawn('node', [path.join(ROOT, 'helper/forge-helper.cjs'), '--root', proj, '--origin', 'http://127.0.0.1:8164', '--port', '8765'], { env: { ...process.env, HOME: home, USERPROFILE: home } });
let hout = ''; helper.stdout.on('data', d => { hout += d; });
let fails = 0; const ok = (n, c, x) => { console.log((c ? 'PASS ' : 'FAIL ') + n + (x ? '  ' + x : '')); if (!c) fails++; };
(async () => {
  await new Promise(r => setTimeout(r, 1200));
  const code = (hout.match(/code[^:]*: (\d{6})/) || [])[1]; ok('helper printed a pairing code', !!code);
  ok('helper announces terminal as the approval mode', /Approval mode: terminal/.test(hout), (hout.match(/Approval mode:.*$/m) || [''])[0].slice(0, 90));
  const b = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
  const p = await ctx.newPage(); await ctx.addInitScript(() => { try { localStorage.setItem('forge.seen', '1'); } catch (e) {} }); const errs = []; p.on('pageerror', e => errs.push(String(e).slice(0, 140)));
  await p.goto('http://127.0.0.1:8164/?fx=off');
  await p.evaluate(() => { cfg.eps = [{ kind: 'ollama', url: 'http://127.0.0.1:8181/v1', model: 'openai', on: true, until: 0 }]; cfg.review = false; save(); localStorage.setItem('forge.agent', 'on'); });
  await p.click('#toolsbtn'); await p.waitForTimeout(500);
  await p.fill('input[aria-label="Pairing code"]', code); await p.click('#toolspanel button.go'); await p.waitForTimeout(1500);
  ok('pairs in default (terminal) mode', /Connected/.test(await p.locator('#toolspanel main').innerText()));
  await p.click('#toolspanel .tp-top button'); await p.waitForTimeout(200);
  await p.evaluate(() => localStorage.setItem('forge.toolmode', 'act'));
  const send = async t => { await p.fill('#inp', t); await p.click('#send'); for (let i = 0; i < 40; i++) { await p.waitForTimeout(500); if (await p.evaluate(() => !busy)) break; } await p.waitForTimeout(500); };
  const sendP = send('TOOLTEST2 run hello.js');
  await p.waitForFunction(() => document.querySelector('#toolsbtn .dot.a'), null, { timeout: 15000 }).catch(() => {});
  await p.evaluate(() => Forge.toolsUI.open('approvals')); await p.waitForTimeout(700);
  const appr = await p.locator('#toolspanel main').innerText();
  ok('approvals tab shows the exact command', /node hello\.js/.test(appr), appr.slice(0, 100).replace(/\n/g, ' '));
  ok('approvals tab points to the helper window', /helper window/.test(appr));
  ok('no Approve/Deny buttons render in terminal mode', (await p.locator('#toolspanel main button.go').count()) === 0);
  await p.screenshot({ path: path.join(SHOTS, 'ui-approval-terminal-default.png') });
  const refused = await p.evaluate(async () => { const l = await Forge.helper.call('/approvals'); if (!l.pending.length) return 'NOTHING-PENDING'; try { await Forge.helper.approve(l.pending[0].id, true); return 'NOT-REFUSED'; } catch (e) { return e.message; } });
  ok('page-side approve call is refused', /helper terminal/.test(String(refused)), String(refused).slice(0, 80));
  helper.stdin.write('y\n');
  await sendP; await p.waitForTimeout(1200);
  const logB = await p.locator('#log').innerText();
  ok('after terminal approval the command ran and the model saw its output', /hello from the laptop 42/.test(logB), logB.slice(-200).replace(/\n/g, ' '));
  ok('amber waiting dot clears after terminal approval', await p.evaluate(() => !document.querySelector('#toolsbtn .dot.a') && !!document.querySelector('#toolsbtn .dot.g')));
  ok('no stale waiting-for-approval banner remains', !/is waiting for your approval:/.test(logB));
  ok('chat shows the terminal approval outcome', /Approved in the helper window: node hello\.js\. It ran\./.test(logB), logB.slice(-160).replace(/\n/g, ' '));
  const hlog = fs.readFileSync(path.join(home, '.forge-helper', 'log.jsonl'), 'utf8');
  ok('helper log records terminal as the approver', /"by":"terminal"/.test(hlog));
  await p.click('#toolspanel .tp-top button.ghost, #toolspanel button:has-text("Close")').catch(() => p.click('#toolsbtn'));
  await p.waitForTimeout(600);
  await p.screenshot({ path: path.join(SHOTS, 'ui-terminal-approved.png') });
  ok('no page errors', errs.length === 0, errs.join(' | '));
  await b.close(); srv.close(); mock.kill(); helper.kill();
  console.log(fails ? 'FAILURES: ' + fails : 'ALL PASSED'); process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); mock.kill(); helper.kill(); process.exit(2); });
