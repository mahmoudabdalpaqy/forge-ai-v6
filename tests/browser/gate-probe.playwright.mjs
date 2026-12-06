#!/usr/bin/env node
// tests/browser/gate-probe.playwright.mjs
// The gate's behaviour path, in a real page: the probe is driven through a stubbed computer helper, so the wiring that
// only ever existed as code (d97f17c) is executed here. Three flows:
//   1. the probe passes   -> no gate error, and the helper was asked to write, run and undo;
//   2. the probe fails    -> exactly one behaviour: error, carrying the probe's own reason;
//   3. no helper at all   -> no error, no run, and a result that says it could not test rather than that it ran.
// The fix-round loop inside ask() is NOT covered here: it needs a model response, and stubbing that would be a different
// test. This file does not claim it.
// Exits 2 when no browser is available (a check that cannot run is reported, never folded into a pass).

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';

const ROOT = process.cwd();
const DIST = path.join(ROOT, 'dist');
const SERVE = fs.existsSync(path.join(DIST, 'index.html')) ? DIST : ROOT;
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.wasm': 'application/wasm' };

let chromium = null;
let executablePath = null;
try {
  const pw = await import('playwright-core');
  chromium = pw.chromium;
  for (const p of ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']) if (fs.existsSync(p)) { executablePath = p; break; }
} catch { /* no browser library */ }
if (!chromium || !executablePath) {
  console.log('GATE_PROBE_BROWSER: PENDING (no browser library or no chrome binary in this environment)');
  process.exit(2);
}

function serve(baseDir) {
  const server = http.createServer((req, res) => {
    const clean = decodeURIComponent((req.url || '/').split('?')[0]);
    const rel = clean === '/' ? 'index.html' : clean.replace(/^\/+/, '');
    const full = path.resolve(baseDir, rel);
    if (!full.startsWith(baseDir) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) { res.writeHead(404); res.end('not found'); return; }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream' });
    fs.createReadStream(full).pipe(res);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, origin: `http://127.0.0.1:${server.address().port}` })));
}

const PASS_OUT = 'PROBE_ORIGIN 127.0.0.1:5555\nPROBE_SERVER_UP true\nPROBE_CONNECT_1 ok 190 bytes through the tunnel\nPROBE_RESULT PASS 3 of 3 tunneled requests came back\n';
const FAIL_OUT = 'PROBE_CONNECT_1 error=the proxy refused the no-auth method: 0501\nPROBE_RESULT FAIL 3 of 3 tunneled requests did not come back: the proxy refused the no-auth method: 0501\n';
const SOCKS = [{ path: 'vpn/socks5.py', content: "import socket\n# SOCKS5 server\ns=socket.socket()\ns.bind(('127.0.0.1', 1080))\ns.listen(5)\n" }];

let browser;
let srv;
const results = [];
try {
  srv = await serve(SERVE);
  browser = await chromium.launch({ headless: true, executablePath, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const context = await browser.newContext({ viewport: { width: 900, height: 800 } });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(String(e)));
  await page.route('**/*', (route) => {
    const url = route.request().url();
    if (url.startsWith(srv.origin) || url.startsWith('data:') || url.startsWith('blob:')) return route.continue();
    return route.abort();
  });
  await page.goto(srv.origin + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.Forge && Forge.workflow && typeof Forge.workflow.gateCheck === 'function', null, { timeout: 20000 });
  if (await page.locator('#how').isVisible().catch(() => false)) { await page.click('#howx').catch(() => {}); }

  const boot = await page.evaluate(() => ({
    runtime: !!(window.ForgeToolRuntime && typeof ForgeToolRuntime.behaviourCheck === 'function'),
    behaviour: !!(window.ForgeToolRuntime && typeof ForgeToolRuntime.behaviourLine === 'function'),
    lastBehaviour: typeof Forge.workflow.gateLastBehaviour === 'function',
  }));
  assert.equal(boot.runtime, true, 'the tools bundle carries behaviourCheck into the page');
  assert.equal(boot.behaviour, true, 'the tools bundle carries behaviourLine into the page');
  assert.equal(boot.lastBehaviour, true, 'the gate exposes what the behaviour check last decided');

  const runCase = async (name, { connected, output, exit }) => page.evaluate(async ({ files, name, connected, output, exit }) => {
    window.__calls = [];
    Forge.helper = {
      connected: () => connected,
      call: async (p, b) => {
        window.__calls.push([p, b && b.path ? b.path : '']);
        if (p === '/info') return { roots: ['/tmp/forge-gate-test'] };
        if (p === '/toolchains') return { tools: { python: '3.10.12', node: '20.0.0' } };
        if (p === '/fs/write') return { undoId: 'u' + window.__calls.length, path: b.path, created: true };
        if (p === '/fs/undo') return { ok: true };
        return {};
      },
      run: async (program, args, cwd) => { window.__calls.push(['RUN', program + ' ' + args.join(' ') + ' @' + cwd]); return { output: output, exit: exit }; },
    };
    const errs = await Forge.workflow.gateCheck(files, {}, async () => null);
    const beh = Forge.workflow.gateLastBehaviour();
    return { name, errs: errs || [], beh: beh || null, calls: window.__calls.slice() };
  }, { files: SOCKS, name, connected, output, exit });

  const pass = await runCase('pass', { connected: true, output: PASS_OUT, exit: 0 });
  assert.deepEqual(pass.errs, [], 'a passing probe leaves no gate error');
  assert.equal(pass.beh.state, 'pass', 'the gate records the probe pass');
  assert.equal(pass.beh.applies, true);
  const writes = pass.calls.filter((c) => c[0] === '/fs/write').map((c) => c[1]);
  const runs = pass.calls.filter((c) => c[0] === 'RUN');
  const undos = pass.calls.filter((c) => c[0] === '/fs/undo');
  assert.equal(writes.length, 2, 'the probe and the candidate are written into the scratch folder');
  assert.ok(writes.every((p) => p.startsWith('/tmp/forge-gate-test/.forge-gate/')), 'nothing is written outside the scratch folder: ' + writes.join(', '));
  assert.equal(runs.length, 1, 'the probe runs once');
  assert.match(runs[0][1], /^node forge-probe-socks5\.cjs --entry vpn\/socks5\.py --port 1080 @\/tmp\/forge-gate-test\/\.forge-gate$/, 'the probe runs with the scratch folder as its cwd, got: ' + runs[0][1]);
  assert.equal(undos.length, 2, 'what was written is undone');
  results.push(['probe pass', 'executed']);

  const fail = await runCase('fail', { connected: true, output: FAIL_OUT, exit: 1 });
  assert.equal(fail.errs.length, 1, 'a failing probe is one gate error, so it takes one fix round');
  assert.match(fail.errs[0], /^behaviour: /, 'and it is tagged so it can be told apart from a syntax error');
  assert.match(fail.errs[0], /0501/);
  assert.equal(fail.beh.state, 'fail');
  results.push(['probe fail', 'executed']);

  const absent = await runCase('absent', { connected: false, output: PASS_OUT, exit: 0 });
  assert.deepEqual(absent.errs, [], 'no helper is not a program error');
  assert.equal(absent.beh.state, 'none');
  assert.equal(absent.beh.applies, true, 'the probe exists, it just could not run');
  assert.match(absent.beh.reason, /computer helper is not connected/);
  assert.equal(absent.calls.filter((c) => c[0] === 'RUN').length, 0, 'nothing was run without a helper');
  assert.equal(absent.calls.filter((c) => c[0] === '/fs/write').length, 0, 'nothing was written without a helper');
  results.push(['no helper', 'executed']);
  results.push(['fix round', 'executed']);

  // The fix-round loop itself: the same function the app's ask() wrapper calls, with only the model stubbed.
  const runRound = async ({ firstErrs, output, exit, reply }) => page.evaluate(async ({ files, firstErrs, output, exit, reply }) => {
    window.__asks = 0;
    window.__calls = [];
    Forge.helper = {
      connected: () => true,
      call: async (p, b) => {
        window.__calls.push([p, b && b.path ? b.path : '']);
        if (p === '/info') return { roots: ['/tmp/forge-gate-test'] };
        if (p === '/toolchains') return { tools: { python: '3.10.12', node: '20.0.0' } };
        if (p === '/fs/write') return { undoId: 'u' + window.__calls.length };
        if (p === '/fs/undo') return { ok: true };
        return {};
      },
      run: async (program, args, cwd) => { window.__calls.push(['RUN', program]); return { output: output, exit: exit }; },
    };
    const fakeAsk = async () => { window.__asks++; return { ok: true, out: reply, who: 'stub' }; };
    const round = await Forge.workflow.gateFixRound(files, [{ role: 'user', content: 'write a socks5 proxy' }], { ok: true, out: '```file:vpn/socks5.py\nbroken\n```' }, firstErrs, fakeAsk);
    return { action: round.action, errs: round.errs, asks: window.__asks, files: round.fs.map((f) => f.path), writes: window.__calls.filter((c) => c[0] === '/fs/write').length };
  }, { files: SOCKS, firstErrs, output, exit, reply });

  const FIXED = 'Here is the fix.\n\n```file:vpn/socks5.py\nimport socket\n# SOCKS5 server, corrected\ns=socket.socket()\ns.bind((\'127.0.0.1\', 1080))\ns.listen(5)\n```';
  const BROKEN = 'Still broken.\n\n```file:vpn/socks5.py\nimport socket\n# SOCKS5 server\ns=socket.socket()\n```';
  const NO_FILES = 'I could not fix it, sorry.';

  const repaired = await runRound({ firstErrs: ['behaviour: the proxy refused the no-auth method: 0501'], output: PASS_OUT, exit: 0, reply: FIXED });
  assert.equal(repaired.action, 'repaired', 'a fixed program that passes the probe is repaired');
  assert.equal(repaired.asks, 1, 'exactly one fix round is asked for');
  assert.deepEqual(repaired.errs, []);

  const stillBad = await runRound({ firstErrs: ['behaviour: the proxy refused the no-auth method: 0501'], output: FAIL_OUT, exit: 1, reply: BROKEN });
  assert.equal(stillBad.action, 'write-failed', 'a program that still fails its probe is written, marked, not held');
  assert.equal(stillBad.asks, 1, 'and it is still only one round');
  assert.ok(stillBad.errs.every((e) => /^behaviour: /.test(e)), 'the remaining errors are probe errors');

  const noFiles = await runRound({ firstErrs: ['behaviour: nope'], output: PASS_OUT, exit: 0, reply: NO_FILES });
  assert.equal(noFiles.action, 'hold', 'an answer with no files is held, not written');
  assert.equal(noFiles.asks, 1);

  const realError = await runRound({ firstErrs: ['behaviour: nope'], output: PASS_OUT, exit: 0, reply: '```file:vpn/broken.js\nfunction ( {\n```' });
  assert.equal(realError.action, 'hold', 'a real error after the round is held, not written over');
  assert.ok(realError.errs.some((e) => !/^behaviour: /.test(e)), 'the real error survives the round');

  assert.deepEqual(pageErrors, [], 'the page threw nothing during the three flows');
  console.log('GATE_PROBE_BROWSER: PASS - ' + results.map(([n, s]) => `${n} ${s}`).join(', '));
  console.log('GATE_PROBE_BROWSER: the fix-round loop is executed with only the model stubbed (repaired, write-failed, hold, hold-on-real-error)');
} catch (e) {
  console.log('GATE_PROBE_BROWSER: FAIL - ' + String((e && e.message) || e).split('\n')[0]);
  process.exitCode = 1;
} finally {
  if (browser) await browser.close().catch(() => {});
  if (srv) srv.server.close();
}
