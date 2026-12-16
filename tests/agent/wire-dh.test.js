// The Diffie-Hellman wire check: the same discrimination as the first one, but the session key is agreed per run and appears
// nowhere in any file. The plaintext control must still fail, the DH control must pass, and the check must show that neither
// the key nor either private exponent crossed the wire.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CHECK = path.join(ROOT, 'scripts', 'vpn-wire2.mjs');
const DH_FIXTURE = path.join(ROOT, 'tests', 'fixtures', 'wire-dh');
const PLAINTEXT = path.join(ROOT, 'tests', 'fixtures', 'socks5-control');

const run = (dir, port) => {
  const r = spawnSync(process.execPath, [CHECK, dir], { cwd: ROOT, encoding: 'utf8', timeout: 180000, env: { ...process.env, VPN_PORT: String(port) } });
  return { out: String(r.stdout || '') + String(r.stderr || ''), status: r.status };
};

test('wire2: a Diffie-Hellman tunnel passes, and neither the key nor a private exponent was on the wire', () => {
  const { out, status } = run(DH_FIXTURE, 11380);
  assert.match(out, /WIRE_SERVER_UP true/, 'the fixture started: ' + out.slice(0, 800));
  assert.match(out, /WIRE_PLAINTEXT_PASSES false body_in_capture=false/, 'the plaintext probe got nothing back: ' + out.slice(0, 800));
  assert.match(out, /WIRE_ENCRYPTED_PASSES true dh_public_bytes=512 .*request_visible=false body_visible=false/, 'the exchange worked and nothing was readable: ' + out.slice(0, 800));
  assert.match(out, /WIRE_KEY_ON_WIRE false private_exponent_on_wire=false/, 'the secret stayed off the wire: ' + out.slice(0, 800));
  assert.match(out, /WIRE_RESULT PASS/, out.slice(0, 800));
  assert.equal(status, 0);
});

test('wire2: a plaintext tunnel still fails, so the check did not get weaker when the key got stronger', () => {
  const { out, status } = run(PLAINTEXT, 11381);
  assert.match(out, /WIRE_PLAINTEXT_PASSES true body_in_capture=true/, 'the plaintext control was caught: ' + out.slice(0, 800));
  assert.match(out, /WIRE_REASON WIRE_PLAINTEXT_PASSES/, out.slice(0, 800));
  assert.notEqual(status, 0);
});

test('wire2: a program that puts the session key on the wire is caught, so that assertion is not decoration', () => {
  const { out, status } = run(path.join(ROOT, 'tests', 'fixtures', 'wire-dh-leaky'), 11383);
  assert.match(out, /WIRE_KEY_ON_WIRE true/, 'the leaked key was seen: ' + out.slice(0, 800));
  assert.match(out, /WIRE_REASON WIRE_KEY_ON_WIRE/, out.slice(0, 800));
  assert.match(out, /WIRE_RESULT FAIL .*session key itself appeared/, out.slice(0, 800));
  assert.notEqual(status, 0);
});

test('wire2: an empty project fails with a cause, not a crash', () => {
  const { out, status } = run(path.join(ROOT, 'tests', 'fixtures', 'probe'), 11382);
  assert.match(out, /WIRE_REASON WIRE_NO_PROGRAM/, out.slice(0, 400));
  assert.notEqual(status, 0);
});
