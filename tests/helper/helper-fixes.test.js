// Regression tests for the issues found in the 2026-11-30 review of the desktop helper.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const { create, resolveSpawn, maskDeep } = createRequire(import.meta.url)('../../helper/forge-helper.cjs');

const ORIGIN = 'https://mahmoudabdalpaqy.github.io';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fhx-'));
const root = path.join(tmp, 'proj'); fs.mkdirSync(path.join(root, '.git', 'hooks'), { recursive: true });
fs.writeFileSync(path.join(root, '..notes.txt'), 'dots in a name are legal');
const logFile = path.join(tmp, 'log.jsonl');

async function setup(tc) {
  const h = create({ origins: [ORIGIN], roots: [root], logFile, trashDir: path.join(tmp, 'trash'), askTerminal: (rec, cb) => cb(false) }); // auto-deny: terminal mode admits one pending command at a time
  await h.listen(0);
  tc.after(() => h.close());
  const base = `http://127.0.0.1:${h.state.port}`;
  const call = async (p, body, token) => {
    const r = await fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json', origin: ORIGIN, ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: JSON.stringify(body || {}) });
    return { s: r.status, j: await r.json().catch(() => null) };
  };
  const t = (await call('/pair', { code: h.pairCode() })).j.token;
  return { h, call: (p, b) => call(p, b, t) };
}

test('a file whose name starts with two dots is readable (it is not a parent-folder escape)', async t => {
  const { call } = await setup(t);
  const r = await call('/fs/read', { path: '..notes.txt' });
  assert.equal(r.s, 200); assert.match(r.j.content, /legal/);
  assert.equal((await call('/fs/read', { path: '../x' })).s, 403, 'a missing path outside the folder must answer 403, not 404 (no existence probing)');
  assert.equal((await call('/fs/read', { path: 'missing-inside.txt' })).s, 404);
});

test('writing inside .git is blocked; ordinary writes still work', async t => {
  const { call } = await setup(t);
  assert.equal((await call('/fs/write', { path: '.git/hooks/pre-commit', content: '#!/bin/sh\necho x' })).s, 403);
  assert.equal((await call('/fs/write', { path: '.GIT/hooks/post-commit', content: 'x' })).s, 403);
  assert.equal((await call('/fs/write', { path: 'src/ok.txt', content: 'fine' })).s, 200);
  assert.equal(fs.existsSync(path.join(root, '.git', 'hooks', 'pre-commit')), false);
});

test('command arguments: backslash/UNC paths and --option=/path values outside the folder are refused', async t => {
  const { call } = await setup(t);
  for (const bad of [String.raw`\\evilhost\share\x.js`, '--require=/etc/passwd', '--out=//host/share/f', ...(process.platform === 'win32' ? ['-o=C:\\Windows\\x'] : [])]) {
    const r = await call('/run', { program: 'node', args: [bad] });
    assert.equal(r.s, 403, 'should refuse ' + bad);
  }
  const ok = await call('/run', { program: 'node', args: ['--check', 'a.js'] });
  assert.equal(ok.s, 200); assert.equal(ok.j.status, 'pending');
  await new Promise(r => setTimeout(r, 200)); // the auto-deny frees the single pending slot
  const inside = await call('/run', { program: 'node', args: ['--require=' + path.join(root, 'a.js')] });
  assert.equal(inside.s, 200);
});

test('log: a secret-looking field never makes the whole log line disappear', async t => {
  const { h } = await setup(t);
  h.log('probe-token-key', { token: 'abcdefghijklmnopqrstuvwx', note: 'visible' });
  h.log('probe-password', { note: 'password: abcdefghijklmnopqr' });
  const lines = fs.readFileSync(logFile, 'utf8').trim().split('\n').map(l => JSON.parse(l));
  const a = lines.find(l => l.kind === 'probe-token-key'), b = lines.find(l => l.kind === 'probe-password');
  assert.ok(a && b, 'both entries must be written');
  assert.equal(a.token, '[masked]'); assert.equal(a.note, 'visible');
  assert.ok(!JSON.stringify(lines).includes('abcdefghijklmnopqr'));
  assert.deepEqual(maskDeep({ args: ['--api-key=AIzaSyA1234567890123456789012'] }).args[0].includes('AIza'), false);
});

test('Windows: npm and npx run through node.exe and npm-cli.js; other programs and other systems are unchanged', () => {
  const exec = 'C:\\Program Files\\nodejs\\node.exe';
  const cli = 'C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npm-cli.js';
  const exists = f => f === cli;
  assert.deepEqual(resolveSpawn('npm', ['test'], 'win32', exec, exists), { program: exec, args: [cli, 'test'] });
  assert.deepEqual(resolveSpawn('NPM.cmd', ['run', 'x'], 'win32', exec, exists), { program: exec, args: [cli, 'run', 'x'] });
  assert.deepEqual(resolveSpawn('npx', ['y'], 'win32', exec, () => false), { program: 'npx', args: ['y'] }, 'falls back if npx-cli.js is missing');
  assert.deepEqual(resolveSpawn('git', ['status'], 'win32', exec, exists), { program: 'git', args: ['status'] });
  assert.deepEqual(resolveSpawn('npm', ['test'], 'linux', exec, exists), { program: 'npm', args: ['test'] });
});

test('tools that execute project code are not labelled read-only (cargo check/clippy run build.rs; npm audit uses the network)', () => {
  const src = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../../tools/pc-tools.js'), 'utf8');
  assert.ok(!/c === 'check' \|\| c === 'clippy' \? 'read'/.test(src));
  assert.match(src, /cmd\('npm\.audit', 'node', 'run'/);
});
