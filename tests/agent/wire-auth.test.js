// The authenticated wire check. It has to keep everything the previous one proved (a plaintext tunnel fails, an encrypted one
// passes, no key on the wire) and add the one thing v2 could not do: an endpoint that cannot produce the run's proof is
// rejected. The impostor control is the server an attacker can put in place: it completes the Diffie-Hellman exchange and then
// fails, because it never held the secret.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CHECK = path.join(ROOT, 'scripts', 'vpn-wire3.mjs');
const AUTH_FIXTURE = path.join(ROOT, 'tests', 'fixtures', 'wire-auth');
const IMPOSTOR = path.join(ROOT, 'tests', 'fixtures', 'wire-auth-impostor');
const PLAINTEXT = path.join(ROOT, 'tests', 'fixtures', 'socks5-control');

const run = (dir, port) => {
  const r = spawnSync(process.execPath, [CHECK, dir], { cwd: ROOT, encoding: 'utf8', timeout: 180000, env: { ...process.env, VPN_PORT: String(port) } });
  return { out: String(r.stdout || '') + String(r.stderr || ''), status: r.status };
};

test('wire3: an authenticated tunnel passes, and the run secret never crossed the wire', () => {
  const { out, status } = run(AUTH_FIXTURE, 11390);
  assert.match(out, /WIRE_AUTH_SECRET_FILE \S+ bytes=32/, 'the run secret was provisioned: ' + out.slice(0, 800));
  assert.match(out, /WIRE_SERVER_UP true/, 'the fixture started: ' + out.slice(0, 800));
  assert.match(out, /WIRE_PLAINTEXT_PASSES false body_in_capture=false/, 'the plaintext probe got nothing back: ' + out.slice(0, 800));
  assert.match(out, /WIRE_ENCRYPTED_PASSES true dh_public_bytes=512 .*request_visible=false body_visible=false/, 'the exchange worked and nothing was readable: ' + out.slice(0, 800));
  assert.match(out, /WIRE_AUTH server_proved=true proof_bytes=64 secret_on_wire=false/, 'both ends proved the secret and the secret itself stayed off the wire: ' + out.slice(0, 800));
  assert.match(out, /WIRE_KEY_ON_WIRE false private_exponent_on_wire=false/, 'the session key stayed off the wire: ' + out.slice(0, 800));
  assert.match(out, /WIRE_RESULT PASS/, out.slice(0, 800));
  assert.equal(status, 0);
});

test('wire3: a server that cannot produce the proof is rejected, so authentication is measured and not assumed', () => {
  const { out, status } = run(IMPOSTOR, 11391);
  assert.match(out, /WIRE_ENCRYPTED_PASSES true .*body_visible=false/, 'the impostor served the traffic, so only the proof separates it from the real server: ' + out.slice(0, 800));
  assert.match(out, /WIRE_AUTH server_proved=false/, 'the impostor did not prove the secret: ' + out.slice(0, 800));
  assert.match(out, /WIRE_REASON WIRE_AUTH_FAILED/, out.slice(0, 800));
  assert.match(out, /WIRE_RESULT FAIL .*not authenticated/, out.slice(0, 800));
  assert.notEqual(status, 0);
});

test('wire3: a plaintext tunnel still fails, so adding authentication did not weaken the encryption assertion', () => {
  const { out, status } = run(PLAINTEXT, 11392);
  assert.match(out, /WIRE_PLAINTEXT_PASSES true body_in_capture=true/, 'the plaintext control was caught: ' + out.slice(0, 800));
  assert.match(out, /WIRE_REASON WIRE_PLAINTEXT_PASSES/, out.slice(0, 800));
  assert.notEqual(status, 0);
});

test('wire3: an empty project fails with a cause, not a crash', () => {
  const { out, status } = run(path.join(ROOT, 'tests', 'fixtures', 'probe'), 11393);
  assert.match(out, /WIRE_REASON WIRE_NO_PROGRAM/, out.slice(0, 400));
  assert.notEqual(status, 0);
});
