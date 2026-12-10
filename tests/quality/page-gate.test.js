// D2: the gate called after an execution, and what the page is allowed to say about it. The gate's own sentences are not
// changed here; what is pinned is that nothing claims the site works unless a runner ran it and came back clean.
import test from 'node:test';
import assert from 'node:assert/strict';
import { pageGate } from '../../packages/quality/page-gate.js';

const SITE = { 'index.html': '<!doctype html><title>Bakery</title><p>menu</p>', 'styles.css': 'body{}', 'app.js': 'console.log(1)' };
// The gate's only behavioural probe today is the socket probe, so a program that opens one is what "runnable" means here.
const SOCKET = { 'proxy.py': 'import socket\n# a SOCKS5 server\ns = socket.socket()\ns.bind(("127.0.0.1", 1080))\n' };
const NOTHING_RUNNABLE = { 'notes.txt': 'hello' };

test('page gate: files nothing can run say so, and never claim the site works', async () => {
  for (const lang of ['en', 'ar']) {
    const r = await pageGate(NOTHING_RUNNABLE, { lang });
    assert.equal(r.state, 'none');
    assert.equal(/works|يعمل/.test(r.line), true, `${lang}: the sentence says what is not established`);
    assert.equal(/passed|نجح/i.test(r.line), false, `${lang}: nothing here is a pass`);
    assert.equal(/\(/.test(r.line), false, `${lang}: no parenthetical about sockets or probes on the card`);
  }
});

test('a website the gate has no probe for says nothing could be run, and does not claim it works', async () => {
  for (const lang of ['en', 'ar']) {
    const r = await pageGate(SITE, { lang });
    assert.equal(r.state, 'none', `${lang}: no probe applies to a plain website`);
    assert.match(r.line, lang === 'ar' ? /لا شيء قابل للتشغيل/ : /nothing could be run/);
    assert.equal(/passed|نجح/i.test(r.line), false, `${lang}: nothing here is a pass`);
    assert.match(r.reason || '', /socket|program/, `${lang}: the reason is still carried, in the object`);
  }
});

test('page gate: a runnable program with no runner connected is a stated gap, not a pass', async () => {
  const r = await pageGate(SOCKET, {});
  assert.equal(r.state, 'unavailable');
  assert.match(r.line, /no runner is connected/);
  assert.equal(/passed/i.test(r.line), false);
  const ar = await pageGate(SOCKET, { lang: 'ar' });
  assert.equal(ar.state, 'unavailable');
  assert.match(ar.line, /لا يوجد مشغّل/);
});

test('page gate: the runner\'s own result decides the sentence, and the gate\'s words are used as they are', async () => {
  const ranClean = await pageGate(SOCKET, { runner: () => ({ errs: [], ran: 'runtime' }) });
  assert.equal(ranClean.state, 'ran');
  assert.match(ranClean.line, /ran on a temporary copy and reported no error/);
  assert.match(ranClean.line, /not a check that it does what you asked/, 'the pass sentence keeps its own caveat');

  const failed = await pageGate(SOCKET, { runner: () => ({ errs: ['boom'], ran: 'runtime' }) });
  assert.equal(failed.state, 'none');
  assert.match(failed.line, /fails on a temporary copy/);

  const syntaxOnly = await pageGate(SOCKET, { runner: () => ({ errs: [], ran: 'none' }) });
  assert.equal(syntaxOnly.state, 'none');
  assert.match(syntaxOnly.line, /syntax checked only/);
});

test('page gate: a runner that throws is a stated gap, not a silent pass', async () => {
  const r = await pageGate(SOCKET, { runner: () => { throw new Error('the helper died'); } });
  assert.equal(r.state, 'error');
  assert.match(r.reason || '', /the helper died/, 'the reason is carried for the log');
  assert.equal(/\(/.test(r.line), false, 'and kept off the card');
  assert.equal(/passed/i.test(r.line), false);
});
