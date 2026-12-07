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
