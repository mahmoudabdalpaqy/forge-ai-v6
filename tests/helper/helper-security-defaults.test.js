// The three things the review asked for, each one written so it fails on the old code: no built-in origin, command text that
// says what it will actually run, and a static server that cannot reach outside the built app.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { create } = require('../../helper/forge-helper.cjs');
const serve = require('../../helper/forge-serve.cjs');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fs-sec-'));
const root = path.join(tmp, 'app');
fs.mkdirSync(root, { recursive: true });
fs.writeFileSync(path.join(root, 'index.html'), '<!doctype html><title>forge</title>');
const ORIGIN = 'http://127.0.0.1:8787';

function mk(extra = {}) {
  return create({ roots: [root], logFile: path.join(tmp, 'log-' + Math.random() + '.jsonl'), trashDir: path.join(tmp, 'trash'), origins: [ORIGIN], ...extra });
}
async function listen(h) {
  await h.listen(0);
  return `http://127.0.0.1:${h.state.port}`;
}
async function paired(h, base) {
  const r = await fetch(base + '/pair', { method: 'POST', headers: { 'content-type': 'application/json', origin: ORIGIN }, body: JSON.stringify({ code: h.pairCode() }) });
  return (await r.json()).token;
}
const post = async (base, p, body, tok, origin = ORIGIN) => {
  const r = await fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json', origin, ...(tok ? { authorization: 'Bearer ' + tok } : {}) }, body: JSON.stringify(body || {}) });
  return { s: r.status, j: await r.json().catch(() => null) };
};

test('the helper refuses to start without an origin instead of falling back to one', () => {
  assert.throws(() => create({ roots: [root], logFile: path.join(tmp, 'l.jsonl'), trashDir: path.join(tmp, 't0') }), /--origin is required/);
  assert.throws(() => create({ roots: [root], logFile: path.join(tmp, 'l.jsonl'), trashDir: path.join(tmp, 't0'), origins: [] }), /--origin is required/);
});

test('the old github.io origin is refused unless it is passed in', async t => {
  const h = mk();
  const base = await listen(h);
  t.after(() => h.close());
  const tok = await paired(h, base);
  const r = await post(base, '/run', { program: 'node', args: ['-v'], cwd: root }, tok, 'https://mahmoudabdalpaqy.github.io');
  assert.equal(r.s, 403, 'a page on that host is not an allowed origin any more');
  const ok = await post(base, '/run', { program: 'node', args: ['-v'], cwd: root }, tok);
  assert.notEqual(ok.s, 403, 'the origin the launcher passes still works');
});

test('inline code flags are named in the approval prompt', async t => {
  const seen = [];
  // Answered immediately: the helper admits one pending command at a time in terminal mode, so holding these open would make the
  // second case a 409 instead of a prompt. What the person would see is the flags, and the response carries them.
  const h = mk({ askTerminal: (rec, cb) => { seen.push(rec); cb(false); } });
  const base = await listen(h);
  t.after(() => h.close());
  const tok = await paired(h, base);
  const cases = [
    ['node', ['-e', 'console.log(1)']],
    ['node', ['--eval=console.log(1)']],
    ['node', ['-p', '1+1']],
    ['python3', ['-c', 'print(1)']],
    ['python', ['-c', 'print(1)']],
    ['perl', ['-e', 'print 1']],
  ];
  for (const [program, args] of cases) {
    const r = await post(base, '/run', { program, args, cwd: root }, tok);
    assert.equal(r.s, 200, program + ' ' + args.join(' ') + ' should reach the approval step');
    assert.match(String((r.j.flags || []).join('; ')), /inline code given on the command line/, program + ' ' + args.join(' ') + ' must warn');
  }
  assert.equal(seen.length, cases.length);
});

test('an npm script shows its body in the approval record', async t => {
  const project = path.join(tmp, 'proj');
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ name: 'p', scripts: { build: 'node build.js --minify', test: 'node --test' } }));
  const h = create({ roots: [project], logFile: path.join(tmp, 'l2.jsonl'), trashDir: path.join(tmp, 't2'), origins: [ORIGIN], askTerminal: () => {} });
  const base = await listen(h);
  t.after(() => h.close());
  const tok = await paired(h, base);
  const r = await post(base, '/run', { program: 'npm', args: ['run', 'build'], cwd: project }, tok);
  assert.equal(r.s, 200);
  assert.match(String(r.j.flags.join('; ')), /package\.json/, 'the warning is still there');
  const pending = await (await fetch(base + '/approvals', { headers: { authorization: 'Bearer ' + tok, origin: ORIGIN } })).json();
  assert.equal(pending.pending.length, 1);
  assert.equal(pending.pending[0].script, 'build: node build.js --minify', 'the prompt carries the body, not just the script name');
});

test('a stored allow entry cannot be widened with extra arguments', async t => {
  assert.throws(() => mk({ preApproved: ['node'] }), /whole command line/, 'a bare program name is refused at construction');
  assert.throws(() => mk({ preApproved: ['npm', 'test'] }), /whole command line/);
  const h = mk({ preApproved: ['npm test'], askTerminal: (rec, cb) => cb(false) });
  const base = await listen(h);
  t.after(() => h.close());
  const tok = await paired(h, base);
  const widened = await post(base, '/run', { program: 'npm', args: ['test', '--script=evil'], cwd: root }, tok);
  assert.equal(widened.j.status, 'pending', 'extra arguments are a different command line: it waits for the person instead of running');
  const exact = await post(base, '/run', { program: 'npm', args: ['test'], cwd: root }, tok);
  assert.equal(exact.j.status, 'pending', 'the exact line that was allowed is still asked, because running a package.json script is a flagged kind');
  assert.match(String(exact.j.flags.join('; ')), /stored allow entry matches/, 'and the prompt says why the entry did not apply');
  // A plain command line that carries no warning is still pre-approved, so the allow list keeps working for what it can cover.
  const plain = mk({ preApproved: ['node -v'] });
  const pbase = await listen(plain);
  t.after(() => plain.close());
  const ptok = await paired(plain, pbase);
  const ran = await post(pbase, '/run', { program: 'node', args: ['-v'], cwd: root }, ptok);
  assert.equal(ran.j.status, 'running', 'the exact line that was allowed runs without asking');
});

test('the static server refuses dotfiles, escapes and symlinks out of the folder', async t => {
  const app = path.join(tmp, 'site');
  fs.mkdirSync(path.join(app, '.git'), { recursive: true });
  fs.writeFileSync(path.join(app, 'index.html'), '<!doctype html><title>site</title>');
  fs.writeFileSync(path.join(app, '.env'), 'SECRET=1');
  fs.writeFileSync(path.join(app, '.git', 'config'), '[core]');
  const outside = path.join(tmp, 'outside.txt');
  fs.writeFileSync(outside, 'outside');
  try { fs.symlinkSync(outside, path.join(app, 'leak.txt')); } catch (e) {}
  const probe = http.createServer();
  await new Promise((r) => probe.listen(0, '127.0.0.1', r));
  const port = probe.address().port;
  await new Promise((r) => probe.close(r));
  const server = serve.create(app, port);
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  t.after(() => server.close());
  // Raw requests: fetch normalises "../" out of the path before sending it, so a fetch here would test the client, not the server.
  const get = (p) => new Promise((done) => {
    const req = http.request({ host: '127.0.0.1', port, path: p, method: 'GET' }, (res) => { res.resume(); done(res.statusCode); });
    req.on('error', () => done(-1));
    req.end();
  });
  assert.equal(await get('/index.html'), 200);
  assert.equal(await get('/.env'), 403);
  assert.equal(await get('/.git/config'), 403);
  // The URL parser folds a literal "../" away before the server sees it, so that request arrives as /outside.txt and is a plain
  // 404; the encoded form survives the parser and hits the containment check. Neither returns the file, which is the point.
  assert.notEqual(await get('/../outside.txt'), 200);
  assert.equal(await get('/..%2foutside.txt'), 403);
  assert.notEqual(await get('/%2e%2e/outside.txt'), 200);
  assert.equal(await get('/leak.txt'), 403, 'a symlink that points outside is outside');
});

test('the server exits with a message when there is nothing to serve', () => {
  const r = spawnSync(process.execPath, [path.join(path.dirname(new URL(import.meta.url).pathname), '..', '..', 'helper', 'forge-serve.cjs'), path.join(tmp, 'nope'), '0'], { encoding: 'utf8' });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /npm run build/);
});
