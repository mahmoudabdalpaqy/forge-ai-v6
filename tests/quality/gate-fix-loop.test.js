// The fix loop is what turns a failing check into a working program: when the gate's verdict comes back, the model is
// given the gate's own words, what the program did when Forge ran it, and the file it wrote, and it may try again - three
// times, inside the same change - before Forge holds the patch. The benchmark runs on qwen2.5-coder:3b showed a single
// repair round was not enough: the same change was offered once and then held, with the reason never repeated back.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createForgeRuntime } from '../helpers/fixtures.js';

const BAD = 'Broken:\n```file:vpn/bad.js\nfunction broken( {\n```';
const GOOD = 'Fixed:\n```file:vpn/bad.js\nconst ok = 1;\n```';

function page(replies) {
  const rt = createForgeRuntime();
  rt.run(`var __n = 0, __replies = ${JSON.stringify(replies)};`);
  rt.run(`stream = async function (e, msgs, on) { const t = __replies[Math.min(__n, __replies.length - 1)]; __n++; on(t); };`);
  // The behaviour probe is a separate question (it needs a helper); off, so this test is about the loop itself.
  rt.run(`try { if (window.ForgeToolRuntime) window.ForgeToolRuntime.behaviourCheck = undefined; } catch (e) {}`);
  rt.run(`files = {};`);
  rt.run(`setApiKey(cfg.eps[0], 'AIzaSyFakeKey_ForMockTest_123456')`);
  rt.run(`cfg.eps[0].model = 'gemini-3.8-flash'`);
  rt.run(`$('#mode').value = 'build'`);
  rt.run(`ctl = new AbortController()`);
  rt.run(`add('a', '...')`);
  return rt;
}

const ASK = `ask([{role:'system',content:SYS},{role:'user',content:'write the socks5 server'}], document.querySelector('#log').children[0])`;

test('a change that keeps failing is retried three times inside the same change, then held', async () => {
  const rt = page([BAD]);
  try {
    await rt.run(ASK);
    assert.equal(rt.run('__n'), 4, 'one attempt plus three repairs, got: ' + rt.run('__n'));
    assert.equal(rt.run('Object.keys(files).length'), 0, 'nothing is written while the check never passes');
    const log = rt.run(`$('#log').innerText`);
    assert.ok(/Not written/.test(log), 'the hold is stated plainly: ' + log);
  } finally { rt.destroy(); }
});

test('a change that fails once and then passes is written after one repair', async () => {
  const rt = page([BAD, GOOD]);
  try {
    const reply = await rt.run(ASK);
    assert.equal(rt.run('__n'), 2, 'one attempt plus one repair, got: ' + rt.run('__n'));
    assert.ok(reply && reply.ok, 'the repaired reply is returned to the caller');
    assert.ok(reply.out.indexOf('```file:vpn/bad.js') >= 0, 'the repaired reply carries a file block, so send() writes it: ' + reply.out);
    assert.ok(reply.out.indexOf('const ok = 1;') >= 0, 'the repaired content is the one that passed the check: ' + reply.out);
  } finally { rt.destroy(); }
});

test('the repair prompt carries the gate verdict, the program output and the attempt number', () => {
  const rt = page([BAD]);
  try {
    rt.run(`gateBeh = { state: 'fail', applies: true, reason: 'the program never accepted a connection on 127.0.0.1:1080 (it printed: Traceback (most recent call last): ValueError: port is a string)' }`);
    const p = rt.run(`fixPrompt(['behaviour: the program never accepted a connection'], 2, 3)`);
    assert.match(p, /Attempt 2 of 3/, 'the attempt is named: ' + p);
    assert.match(p, /Gate: the program ran and did not do what you asked/, 'the gate speaks in its own words: ' + p);
    assert.match(p, /ValueError: port is a string/, 'the program output reaches the model: ' + p);
    assert.match(p, /COMPLETE corrected file/, 'it asks for the whole file, not a diff: ' + p);
  } finally { rt.destroy(); }
});

// The live 14b on 2026-12-07 wrote a relay that accepted every connection and then dropped it: the gate's probe came back
// "3 of 3 tunneled requests did not come back: read ECONNRESET". A probe verdict is the most actionable feedback there is,
// so the loop must hand the probe's own words back with the file that produced them, take the model's next file, and write
// nothing unless the probe then passes. These tests script the probe on file content: the same wiring the page uses.
const DROP = 'Broken relay:\n```file:vpn/socks5.py\nimport socket\nDROPS_EVERY_CONNECTION = True\n```';
const RELAY = 'Fixed relay:\n```file:vpn/socks5.py\nimport socket\nDROPS_EVERY_CONNECTION = False\n```';
const RESET = '3 of 3 tunneled requests did not come back: read ECONNRESET';

function probePage(replies) {
  const rt = page(replies);
  rt.run(`__msgs = []; stream = async function (e, msgs, on) { __msgs.push(msgs.map(m => String(m.content || ''))); const t = __replies[Math.min(__n, __replies.length - 1)]; __n++; on(t); };`);
  rt.run(`runCheck = async function () { return [] };`);
  rt.run(`window.ForgeToolRuntime = Object.freeze(Object.assign({}, window.ForgeToolRuntime, { behaviourCheck: async function (cand) {
    const t = String((cand && cand['vpn/socks5.py']) || '');
    return t.indexOf('DROPS_EVERY_CONNECTION = True') >= 0
      ? { state: 'fail', applies: true, ran: true, reason: ${JSON.stringify(RESET)} }
      : { state: 'pass', applies: true, ran: true, reason: 'a SOCKS5 greeting and CONNECT came back through it' };
  } }));`);
  return rt;
}

test('a probe that ran and failed is not reported as an error before anything was written', async () => {
  const rt = probePage([DROP]);
  try {
    await rt.run(ASK);
    const log = rt.run(`$('#log').innerText`);
    assert.ok(log.indexOf('before anything was written') < 0, 'the program did run, so the gate may not say nothing was run: ' + log);
    assert.match(log, /did not do what you asked/, 'the probe verdict is the gate line: ' + log);
    assert.match(log, new RegExp('read ECONNRESET'), 'the probe speaks in its own words: ' + log);
  } finally { rt.destroy(); }
});

test('a relay that resets every connection is repaired from the probe verdict, and the working file is the one written', async () => {
  const rt = probePage([DROP, RELAY]);
  try {
    const reply = await rt.run(ASK);
    assert.equal(rt.run('__n'), 2, 'one attempt plus one repair, got: ' + rt.run('__n'));
    assert.equal(rt.run('Forge.workflow.gateLastBehaviour().state'), 'pass', 'the repaired file passed the probe');
    assert.ok(reply && reply.ok, 'the repaired reply is the one returned to the caller');
    assert.ok(reply.out.indexOf('DROPS_EVERY_CONNECTION = False') >= 0, 'the working file is what send() writes: ' + reply.out);
    const log = rt.run(`$('#log').innerText`);
    assert.ok(/Not written/.test(log) === false, 'nothing is held when the repair passed: ' + log);
    const sent = rt.run('__msgs[1]');
    const repair = JSON.stringify(sent);
    assert.match(repair, /Attempt 1 of 3/, 'the repair is numbered: ' + repair.slice(0, 400));
    assert.match(repair, /read ECONNRESET/, 'the probe verdict reaches the model: ' + repair.slice(0, 600));
    assert.match(repair, /DROPS_EVERY_CONNECTION = True/, 'the file that failed travels with the verdict: ' + repair.slice(0, 900));
  } finally { rt.destroy(); }
});

test('a model that never repairs ends in one plain sentence with the probe finding, the attempts, and what to do next', async () => {
  const rt = probePage([DROP]);
  try {
    await rt.run(ASK);
    assert.equal(rt.run('__n'), 4, 'one attempt plus three repairs, got: ' + rt.run('__n'));
    assert.equal(rt.run('Object.keys(files).length'), 0, 'a file that never passed is not written');
    const log = rt.run(`$('#log').innerText`);
    const held = log.split('\n').filter((l) => /Not written/.test(l)).pop() || '';
    assert.match(held, /3 attempts/, 'the sentence says how many attempts: ' + held);
    assert.match(held, /read ECONNRESET/, 'the sentence carries the probe finding: ' + held);
    assert.match(held, /Next:/, 'the sentence says what to do next: ' + held);
  } finally { rt.destroy(); }
});

test('a probe failure on a file the page cannot run is not called an error before anything was written', async () => {
  const rt = probePage([DROP]);
  rt.run(`runCheck = async function () { return null };`); // a nested .py matches neither the page check nor a root main.py
  try {
    await rt.run(ASK);
    const log = rt.run(`$('#log').innerText`);
    assert.ok(log.indexOf('before anything was written') < 0, 'the program did run, so the gate may not say nothing was run: ' + log);
    assert.equal(rt.run('Forge.workflow.gateLastRan()'), 'runtime', 'the probe ran the program, so the gate says it ran');
    assert.match(log, /read ECONNRESET/, 'the probe verdict is in the log: ' + log);
  } finally { rt.destroy(); }
});
