// Regression tests for the 2026-11-30 safety pass: terminal approval default,
// repository-controlled git execution defenses, and lockout scope.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const { create } = createRequire(import.meta.url)('../../helper/forge-helper.cjs');

const ORIGIN = 'https://mahmoudabdalpaqy.github.io';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fhs-'));
const root = path.join(tmp, 'proj'); fs.mkdirSync(path.join(root, 'src'), { recursive: true });
const logFile = path.join(tmp, 'log.jsonl');

async function setup(tc, extra) {
  const h = create({ origins: [ORIGIN], roots: [root], logFile, trashDir: path.join(tmp, 'trash'), ...(extra || {}) });
  await h.listen(0);
  tc.after(() => h.close());
  const base = `http://127.0.0.1:${h.state.port}`;
  const call = async (p, body, token) => {
    const r = await fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json', origin: ORIGIN, ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: JSON.stringify(body || {}) });
    return { s: r.status, j: await r.json().catch(() => null) };
  };
  const t = (await call('/pair', { code: h.pairCode() })).j.token;
  const get = async p => { const r = await fetch(base + p, { headers: { authorization: 'Bearer ' + t, origin: ORIGIN } }); return { s: r.status, j: await r.json().catch(() => null) }; };
  return { h, call: (p, b) => call(p, b, t), get, raw: call, t };
}

function makeRepo(name, configText, hooks) {
  const d = path.join(tmp, name);
  fs.mkdirSync(path.join(d, '.git', 'hooks'), { recursive: true });
  fs.writeFileSync(path.join(d, '.git', 'config'), configText);
  for (const hk of hooks || []) fs.writeFileSync(path.join(d, '.git', 'hooks', hk), '#!/bin/sh\ntrue\n');
  // roots must include the repo: add it to the helper's roots by using a shared parent
  return d;
}

test('approval defaults to terminal: page cannot approve, terminal callback can', async t => {
  let asked = null;
  const { call, get } = await setup(t, { askTerminal: (rec, cb) => { asked = rec; cb(true); } });
  const info = await get('/info');
  assert.equal(info.j.approveMode, 'terminal', 'no approveMode option must mean terminal');
  const r = await call('/run', { program: 'node', args: ['-v'] });
  assert.equal(r.s, 200);
  assert.equal((await call('/approve', { id: r.j.id, approve: true })).s, 403, 'page approval must be refused in terminal mode');
  assert.ok(asked, 'terminal callback must have been consulted');
  let st;
  for (let i = 0; i < 40; i++) { st = await call('/run/status', { id: r.j.id }); if (st.j.status === 'done') break; await new Promise(x => setTimeout(x, 100)); }
  assert.equal(st.j.status, 'done');
});

test('explicit ui mode still works, and it is a choice the caller makes', async t => {
  const { call, get } = await setup(t, { approveMode: 'ui' });
  assert.equal((await get('/info')).j.approveMode, 'ui');
  const r = await call('/run', { program: 'node', args: ['-v'] });
  assert.equal((await call('/approve', { id: r.j.id, approve: true })).s, 200);
});

test('wrong tokens never lock the helper; wrong pairing codes still do', async t => {
  const h = create({ origins: [ORIGIN], roots: [root], logFile, trashDir: path.join(tmp, 'trash2') });
  await h.listen(0);
  t.after(() => h.close());
  const base = `http://127.0.0.1:${h.state.port}`;
  const badToken = '0'.repeat(64);
  for (let i = 0; i < 6; i++) {
    const r = await fetch(base + '/info', { headers: { authorization: 'Bearer ' + badToken } });
    assert.equal(r.status, 401, 'each wrong token is simply refused');
  }
  let health = await (await fetch(base + '/health')).json();
  assert.equal(health.locked, false, 'token failures must not lock the helper (local denial of service)');
  // pairing is the path that locks
  for (let i = 0; i < 5; i++) await fetch(base + '/pair', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: '000000' }) });
  health = await (await fetch(base + '/health')).json();
  assert.equal(health.locked, true, 'pairing failures still lock');
});

test('hostile repo configs are refused before any git process starts', async t => {
  const cases = {
    'alias': '[alias]\n  status = !touch ' + path.join(tmp, 'PWNED-alias') + '\n',
    'fsmonitor': '[core]\n  fsmonitor = touch ' + path.join(tmp, 'PWNED-fsm') + '\n',
    'pager': '[core]\n  pager = touch ' + path.join(tmp, 'PWNED-pager') + '\n',
    'textconv': '[diff "x"]\n  textconv = touch ' + path.join(tmp, 'PWNED-tc') + '\n',
    'filter': '[filter "x"]\n  clean = touch ' + path.join(tmp, 'PWNED-filter') + '\n',
    'include': '[include]\n  path = ' + path.join(tmp, 'other.cfg') + '\n',
    'hooksPath': '[core]\n  hooksPath = ' + path.join(tmp, 'evil-hooks') + '\n',
  };
  for (const name of Object.keys(cases)) makeRepo('repo-' + name, cases[name]);
  const subs = { alias: 'status', fsmonitor: 'status', pager: 'log', textconv: 'diff', filter: 'add', include: 'status', hooksPath: 'commit' };
  // helper rooted at tmp so every crafted repo is inside the allowed folders
  const h2 = create({ origins: [ORIGIN], roots: [tmp], logFile, trashDir: path.join(tmp, 'trash3'), askTerminal: (rec, cb) => cb(true) });
  await h2.listen(0);
  t.after(() => h2.close());
  const base2 = `http://127.0.0.1:${h2.state.port}`;
  const tok = (await (await fetch(base2 + '/pair', { method: 'POST', headers: { 'content-type': 'application/json', origin: ORIGIN }, body: JSON.stringify({ code: h2.pairCode() }) })).json()).token;
  for (const name of Object.keys(cases)) {
    const resp = await fetch(base2 + '/run', { method: 'POST', headers: { 'content-type': 'application/json', origin: ORIGIN, authorization: 'Bearer ' + tok }, body: JSON.stringify({ program: 'git', args: [subs[name]], cwd: path.join(tmp, 'repo-' + name) }) });
    assert.equal(resp.status, 403, name + ' config must be refused');
  }
  assert.equal(fs.existsSync(path.join(tmp, 'PWNED-alias')), false);
  assert.equal(fs.existsSync(path.join(tmp, 'PWNED-fsm')), false);
  assert.equal(fs.existsSync(path.join(tmp, 'PWNED-pager')), false);
  assert.equal(fs.existsSync(path.join(tmp, 'PWNED-tc')), false);
  assert.equal(fs.existsSync(path.join(tmp, 'PWNED-filter')), false);
});

test('git inline-config and trust-changing options are refused even in a clean repo', async t => {
  makeRepo('repo-clean', '[core]\n  repositoryformatversion = 0\n');
  const h = create({ origins: [ORIGIN], roots: [tmp], logFile, trashDir: path.join(tmp, 'trash4'), askTerminal: (rec, cb) => cb(true) });
  await h.listen(0);
  t.after(() => h.close());
  const base = `http://127.0.0.1:${h.state.port}`;
  const tok = (await (await fetch(base + '/pair', { method: 'POST', headers: { 'content-type': 'application/json', origin: ORIGIN }, body: JSON.stringify({ code: h.pairCode() }) })).json()).token;
  const run = args => fetch(base + '/run', { method: 'POST', headers: { 'content-type': 'application/json', origin: ORIGIN, authorization: 'Bearer ' + tok }, body: JSON.stringify({ program: 'git', args, cwd: path.join(tmp, 'repo-clean') }) });
  assert.equal((await run(['-c', 'alias.status=!echo hi', 'status'])).status, 403);
  assert.equal((await run(['--git-dir=' + path.join(tmp, 'repo-clean', '.git'), 'status'])).status, 403);
  assert.equal((await run(['status', '--short'])).status, 200, 'clean repo: status proceeds to approval');
});

test('active hooks are surfaced as an approval warning, not hidden', async t => {
  makeRepo('repo-hooks', '[core]\n  repositoryformatversion = 0\n', ['pre-commit']);
  const h = create({ origins: [ORIGIN], roots: [tmp], logFile, trashDir: path.join(tmp, 'trash5'), askTerminal: (rec, cb) => cb(false) });
  await h.listen(0);
  t.after(() => h.close());
  const base = `http://127.0.0.1:${h.state.port}`;
  const tok = (await (await fetch(base + '/pair', { method: 'POST', headers: { 'content-type': 'application/json', origin: ORIGIN }, body: JSON.stringify({ code: h.pairCode() }) })).json()).token;
  const r = await fetch(base + '/run', { method: 'POST', headers: { 'content-type': 'application/json', origin: ORIGIN, authorization: 'Bearer ' + tok }, body: JSON.stringify({ program: 'git', args: ['commit', '-m', 'x'], cwd: path.join(tmp, 'repo-hooks') }) });
  const j = await r.json();
  assert.equal(r.status, 200);
  assert.ok(j.flags.some(f => /active git hooks/.test(f) && /pre-commit/.test(f)), 'hook warning must be visible: ' + JSON.stringify(j.flags));
});

// ---- Round 2 (2026-11-30 review): approval lifecycle races ----

test('terminal mode admits one pending command at a time; the next is accepted after an answer', async t => {
  const answers = [];
  const { call } = await setup(t, { askTerminal: (rec, cb) => answers.push(cb) });
  const a = await call('/run', { program: 'node', args: ['--version'] });
  assert.equal(a.s, 200);
  const b = await call('/run', { program: 'git', args: ['--version'] });
  assert.equal(b.s, 409, 'second /run while one waits for approval must be refused');
  assert.match(b.j.error, /waiting for your approval/);
  answers[0](true); // approve A
  await new Promise(r => setTimeout(r, 400));
  const b2 = await call('/run', { program: 'git', args: ['--version'] });
  assert.equal(b2.s, 200, 'after A is answered a new command is admitted');
  answers[1](true);
  await new Promise(r => setTimeout(r, 400));
});

test('deny: a no answer marks the command denied and frees the queue', async t => {
  const answers = [];
  const { call } = await setup(t, { askTerminal: (rec, cb) => answers.push(cb) });
  const a = await call('/run', { program: 'node', args: ['--version'] });
  answers[0](false);
  await new Promise(r => setTimeout(r, 200));
  assert.equal((await call('/run/status', { id: a.j.id })).j.status, 'denied');
  const b = await call('/run', { program: 'node', args: ['--version'] });
  assert.equal(b.s, 200, 'a new command is admitted after a denial');
  answers[1](false);
});

test('cancel: a killed command cannot be executed by a stale terminal answer', async t => {
  const answers = []; const marker = path.join(root, 'stale-ran.txt');
  try { fs.unlinkSync(marker); } catch (e) {}
  const { call } = await setup(t, { askTerminal: (rec, cb) => answers.push(cb) });
  const a = await call('/run', { program: 'node', args: ['-e', 'require("fs").writeFileSync("stale-ran.txt","x")'] });
  assert.equal(a.s, 200);
  await call('/run/kill', { id: a.j.id });
  assert.equal((await call('/run/status', { id: a.j.id })).j.status, 'denied');
  answers[0](true); // stale yes arrives after the cancel
  await new Promise(r => setTimeout(r, 400));
  assert.equal(fs.existsSync(marker), false, 'a stale answer must never run a cancelled command');
  const b = await call('/run', { program: 'node', args: ['--version'] });
  assert.equal(b.s, 200, 'the queue is free after a cancel');
  answers[1](false);
});

test('expiry: an unanswered approval expires and a late answer cannot execute it', async t => {
  const answers = []; const marker = path.join(root, 'expired-ran.txt');
  try { fs.unlinkSync(marker); } catch (e) {}
  const { call } = await setup(t, { pendingTtlMs: 400, askTerminal: (rec, cb) => answers.push(cb) });
  const a = await call('/run', { program: 'node', args: ['-e', 'require("fs").writeFileSync("expired-ran.txt","x")'] });
  assert.equal(a.s, 200);
  await new Promise(r => setTimeout(r, 1200));
  assert.equal((await call('/run/status', { id: a.j.id })).j.status, 'denied', 'unanswered approvals expire');
  answers[0](true); // very late yes
  await new Promise(r => setTimeout(r, 300));
  assert.equal(fs.existsSync(marker), false, 'a late answer must never run an expired command');
  const b = await call('/run', { program: 'node', args: ['--version'] });
  assert.equal(b.s, 200, 'expiry frees the queue');
  answers[1](false);
});

test('ui mode: simultaneous approve requests run exactly one command', async t => {
  const { call } = await setup(t, { approveMode: 'ui' });
  const a = await call('/run', { program: 'node', args: ['-e', 'setTimeout(()=>{},900)'] });
  const b = await call('/run', { program: 'node', args: ['--version'] });
  assert.equal(a.s, 200); assert.equal(b.s, 200);
  const [ra, rb] = await Promise.all([call('/approve', { id: a.j.id, approve: true }), call('/approve', { id: b.j.id, approve: true })]);
  const oks = [ra, rb].filter(r => r.s === 200).length, conflicts = [ra, rb].filter(r => r.s === 409).length;
  assert.equal(oks, 1, 'exactly one approval starts');
  assert.equal(conflicts, 1, 'the other gets a conflict');
  // Wait for the condition, not the clock. This used to be a fixed 1500 ms sleep on the theory that a command told to take
  // 900 ms is always finished by then. It is not: with the machine loaded, starting a node process and letting it exit took
  // 3.5 s here, so the retry hit a 409 and the test failed while the helper was behaving exactly as it should (refusing a
  // second command while one runs). Measured 2026-12-24 by running this same sequence under 64 CPU burners: at the fixed
  // 1500 ms the first command was still running, and it finished 100 ms later. The bound below is what keeps the test able
  // to fail: a lock that is never released still fails it, just with a clear message instead of a race.
  const started = Date.now();
  let again;
  for (;;) {
    again = await call('/approve', { id: rb.s === 409 ? b.j.id : a.j.id, approve: true });
    if (again.s === 200) break;
    assert.equal(again.s, 409, 'a retry either starts the command or is still refused as running: ' + JSON.stringify(again.j));
    assert.ok(Date.now() - started < 20000, 'the first command never finished, so the lock is not being released');
    await new Promise(r => setTimeout(r, 100));
  }
  assert.equal(again.s, 200, 'after the first finishes, the waiting one can be approved');
});

test('project-script runners are flagged, plain commands are not, and --allow cannot skip the warning', async t => {
  const answers = [];
  const { call } = await setup(t, { preApproved: ['npm test'], askTerminal: (rec, cb) => answers.push(cb) });
  for (const [program, args] of [['npm', ['test']], ['npm', ['run', 'build']], ['make', []], ['cargo', ['build']], ['pytest', []], ['dotnet', ['build']], ['python', ['-m', 'pytest']]]) {
    const r = await call('/run', { program, args });
    assert.equal(r.s, 200, program);
    assert.ok(r.j.flags.length >= 1, program + ' ' + args.join(' ') + ' should carry a warning flag');
    assert.equal(r.j.status, 'pending', program + ' must still wait for approval even when --allow lists it');
    answers[answers.length - 1](false); // deny so the next command is admitted
    await new Promise(r2 => setTimeout(r2, 120));
  }
  const plain = await call('/run', { program: 'node', args: ['--version'] });
  assert.equal(plain.j.flags.length, 0, 'a plain version check stays unflagged');
  answers[answers.length - 1](false);
  const fc = await call('/run', { program: 'node', args: ['--version'], fromContent: 'notes.txt' });
  assert.ok(fc.j.flags.some(f => /found in a page or file/.test(f)), 'any truthy fromContent is flagged');
  answers[answers.length - 1](false);
});

test('real helper window: one typed y can never approve two commands', async t => {
  const { spawn } = await import('node:child_process');
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-proj-'));
  fs.writeFileSync(path.join(proj, 'a.js'), 'require("fs").writeFileSync("ran-a.txt","a")');
  fs.writeFileSync(path.join(proj, 'b.js'), 'require("fs").writeFileSync("ran-b.txt","b")');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-home-'));
  const port = 8900 + Math.floor(Math.random() * 900);
  // The origin is now required: the helper has no built-in one, so the command line that starts it has to say which page it serves.
  const helper = spawn(process.execPath, [path.join(import.meta.dirname, '..', '..', 'helper', 'forge-helper.cjs'), '--root', proj, '--port', String(port), '--origin', 'http://127.0.0.1:' + port], { env: { ...process.env, HOME: home, USERPROFILE: home } });
  t.after(() => helper.kill());
  let out = ''; helper.stdout.on('data', d => { out += d; });
  await new Promise(r => setTimeout(r, 1500));
  const code = (out.match(/code[^:]*: (\d{6})/) || [])[1];
  assert.ok(code, 'CLI prints a pairing code');
  const post = async (p, body, tok) => {
    const r = await fetch(`http://127.0.0.1:${port}${p}`, { method: 'POST', headers: { 'content-type': 'application/json', ...(tok ? { authorization: 'Bearer ' + tok } : {}) }, body: JSON.stringify(body || {}) });
    return { s: r.status, j: await r.json().catch(() => null) };
  };
  const tok = (await post('/pair', { code })).j.token;
  const [a, b] = await Promise.all([post('/run', { program: 'node', args: ['a.js'] }, tok), post('/run', { program: 'node', args: ['b.js'] }, tok)]);
  assert.equal(a.s + b.s, 609, 'one command is admitted, the other is refused (200+409)');
  helper.stdin.write('y\n');
  await new Promise(r => setTimeout(r, 2500));
  const ran = ['ran-a.txt', 'ran-b.txt'].filter(f => fs.existsSync(path.join(proj, f)));
  assert.ok(ran.length <= 1, 'one y approved at most one command, ran: ' + ran.join(','));
}, { timeout: 30000 });
