import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const ctx = { Forge: { modules: { register() {} } } };
ctx.globalThis = ctx;
vm.runInNewContext(fs.readFileSync('core/forge-engine.js', 'utf8'), ctx);
const E = ctx.Forge.engine;
const F = '```';
const J = x => JSON.parse(JSON.stringify(x));

test('mode: planning stays planning', () => {
  for (const t of ['I want a VPN program', 'let us plan the idea first', 'what is the best language for this?', 'أريد برنامج VPN', 'نخطط الأول']) {
    assert.equal(E.detectMode(t, 'discuss', {}).mode, 'discuss', t);
  }
});
test('mode: start writing code switches to build (English + Arabic)', () => {
  for (const t of ['start writing the code', 'ok write the code now', 'Build it', "let's build", 'ابدأ كتابة الكود', 'ابدا اكتب الكود', 'اكتب الملفات', 'يلا نبرمج', 'اعمل لي برنامج كامل']) {
    assert.equal(E.detectMode(t, 'discuss', {}).mode, 'build', t);
  }
});
test('mode: do not write code yet wins over build words', () => {
  assert.equal(E.detectMode("don't write code yet, just plan", 'build', {}).mode, 'discuss');
  assert.equal(E.detectMode('لا تكتب كود لسه', 'build', {}).mode, 'discuss');
  assert.equal(E.detectMode('قبل ما نبدأ كتابة الكود نقاش', 'discuss', {}).mode, 'discuss');
});
test('mode: yes after "want to start building?" builds; yes alone does not', () => {
  const asked = 'This is the plan. Do you want to start building?';
  assert.equal(E.detectMode('yes', 'discuss', { lastAssistant: asked }).mode, 'build');
  assert.equal(E.detectMode('تمام', 'discuss', { lastAssistant: 'هل تحب نبدأ البناء؟' }).mode, 'build');
  assert.equal(E.detectMode('yes', 'discuss', { lastAssistant: 'Which country will it run in?' }).mode, 'discuss');
});
test('mode: after files exist, a fix request stays in build; architect asked by name', () => {
  assert.equal(E.detectMode('make the button red', 'build', { hasFiles: true }).mode, 'build');
  assert.equal(E.detectMode('I want architecture piece by piece', 'discuss', {}).mode, 'architect');
});
test('mode: manual spec mode is never changed', () => {
  assert.equal(E.detectMode('start writing the code', 'spec', {}).mode, null);
});

test('reply: proper file block stays', () => {
  const r = E.normalizeReply('hi\n' + F + 'file:vpn/server.py\nprint(1)\nprint(2)\n' + F + '\nok');
  assert.deepEqual(J(E.parseFileBlocks(r.text).map(f => f.path)), ['vpn/server.py']);
  assert.equal(r.truncated, false);
});
test('reply: plain code box with file name in a comment or above becomes a file', () => {
  const a = E.normalizeReply(F + 'python\n# server.py\nprint(1)\nprint(2)\n' + F);
  assert.deepEqual(J(E.parseFileBlocks(a.text).map(f => f.path)), ['server.py']);
  const b = E.normalizeReply('**client.js**\n' + F + 'javascript\nconsole.log(1)\nconsole.log(2)\n' + F);
  assert.deepEqual(J(E.parseFileBlocks(b.text).map(f => f.path)), ['client.js']);
  const c = E.normalizeReply('File: `config/wg0.conf`\n' + F + 'ini\n[Interface]\nPrivateKey = x\n' + F);
  assert.deepEqual(J(E.parseFileBlocks(c.text).map(f => f.path)), ['config/wg0.conf']);
});
test('reply: plain code box with no name is reported, not guessed into the project', () => {
  const r = E.normalizeReply('try:\n' + F + 'python\nprint(1)\nprint(2)\nprint(3)\n' + F);
  assert.equal(E.parseFileBlocks(r.text).length, 0);
  assert.equal(r.plain.length, 1);
  assert.deepEqual(J(Object.keys(E.filesFromPlain(r.plain, {}))), ['main.py']);
  assert.deepEqual(J(Object.keys(E.filesFromPlain(r.plain, { 'main.py': 'x' }))), ['main2.py']);
});
test('reply: cut-off last file is closed and flagged, earlier files kept', () => {
  const r = E.normalizeReply(F + 'file:a.py\nx=1\ny=2\n' + F + '\n' + F + 'file:b.py\nlong code\nmore');
  assert.deepEqual(J(E.parseFileBlocks(r.text).map(f => f.path)), ['a.py', 'b.py']);
  assert.equal(r.truncated, true);
  assert.equal(r.incomplete, 'b.py');
  assert.match(r.text, /cut off/);
});
test('reply: normalizing twice changes nothing more', () => {
  const once = E.normalizeReply(F + 'python\n# s.py\na=1\nb=2\n' + F);
  assert.equal(E.normalizeReply(once.text).text, once.text);
});
