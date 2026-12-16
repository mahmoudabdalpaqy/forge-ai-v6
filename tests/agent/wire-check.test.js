// The wire check has to tell an encrypted tunnel from a plaintext one. Two fixtures prove it does: a hand-written encrypted
// server that must pass, and the plaintext control that must fail with the reason named. A check that passed the plaintext
// tunnel would be worse than no check, because it would turn "the model did not encrypt" into "the model succeeded".
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CHECK = path.join(ROOT, 'scripts', 'vpn-wire.mjs');
const ENCRYPTED = path.join(ROOT, 'tests', 'fixtures', 'wire-encrypted');
const PLAINTEXT = path.join(ROOT, 'tests', 'fixtures', 'socks5-control');

const run = (dir, port) => {
  const r = spawnSync(process.execPath, [CHECK, dir], { cwd: ROOT, encoding: 'utf8', timeout: 120000, env: { ...process.env, VPN_PORT: String(port) } });
  return { out: String(r.stdout || '') + String(r.stderr || ''), status: r.status };
};

test('wire check: a tunnel that encrypts passes, and neither the request nor the response is readable on the wire', () => {
  const { out, status } = run(ENCRYPTED, 11180);
  assert.match(out, /WIRE_SERVER_UP true/, 'the fixture started: ' + out.slice(0, 800));
  assert.match(out, /WIRE_PLAINTEXT_PASSES false body_in_capture=false/, 'the plaintext probe got nothing back: ' + out.slice(0, 800));
  assert.match(out, /WIRE_ENCRYPTED_PASSES true nonce_bytes=32 .*request_visible=false body_visible=false/, 'the encrypted probe came back with nothing readable: ' + out.slice(0, 800));
  assert.match(out, /WIRE_RESULT PASS/, 'the verdict: ' + out.slice(0, 800));
  assert.equal(status, 0);
});

test('wire check: a tunnel that moves plaintext fails, and the failure names it instead of blaming the client', () => {
  const { out, status } = run(PLAINTEXT, 11181);
  assert.match(out, /WIRE_PLAINTEXT_PASSES true body_in_capture=true/, 'the plaintext control was caught: ' + out.slice(0, 800));
  assert.match(out, /WIRE_REASON WIRE_PLAINTEXT_PASSES/, 'the reason is named: ' + out.slice(0, 800));
  assert.match(out, /WIRE_RESULT FAIL .*does not encrypt/, 'and the verdict says what it means: ' + out.slice(0, 800));
  assert.notEqual(status, 0);
});

test('wire check: an empty project fails with a cause, not a crash', () => {
  const { out, status } = run(path.join(ROOT, 'tests', 'fixtures', 'probe'), 11182);
  assert.match(out, /WIRE_REASON WIRE_NO_PROGRAM/, 'the cause is named: ' + out.slice(0, 400));
  assert.match(out, /WIRE_RESULT FAIL/, out.slice(0, 400));
  assert.notEqual(status, 0);
});
