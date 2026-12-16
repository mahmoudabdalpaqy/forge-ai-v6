// The public-key wire check. The client holds an RSA key pair the check generated, the program gets only the public key, and
// the check measures three things a claim cannot substitute for: a valid signature gets through, a signature with one byte
// flipped does not, and a program trusting a different key refuses the real client.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CHECK = path.join(ROOT, 'scripts', 'vpn-wire4.mjs');
const FIX = (name) => path.join(ROOT, 'tests', 'fixtures', name);
const PLAINTEXT = FIX('socks5-control');

const run = (dir, port) => {
  const r = spawnSync(process.execPath, [CHECK, dir], { cwd: ROOT, encoding: 'utf8', timeout: 180000, env: { ...process.env, VPN_PORT: String(port) } });
  return { out: String(r.stdout || '') + String(r.stderr || ''), status: r.status };
};

test('wire4: a verified tunnel passes, the private key never crossed the wire, and a corrupted signature was refused', () => {
  const { out, status } = run(FIX('wire-pk'), 11400);
  assert.match(out, /WIRE_TRUSTED_KEY_FILE \S+ pem_bytes=\d+ modulus_bits=2048/, 'the public key was provisioned: ' + out.slice(0, 800));
  assert.match(out, /WIRE_PLAINTEXT_PASSES false body_in_capture=false/, 'the plaintext probe got nothing back: ' + out.slice(0, 800));
  assert.match(out, /WIRE_ENCRYPTED_PASSES true .*request_visible=false body_visible=false/, 'the exchange worked and nothing was readable: ' + out.slice(0, 800));
  assert.match(out, /WIRE_AUTH signature_bytes=256 verified_by_program=true private_key_on_wire=false/, out.slice(0, 800));
  assert.match(out, /WIRE_AUTH_REJECT corrupt_signature_served=false probe_ran=true/, 'the corrupted signature was refused: ' + out.slice(0, 800));
  assert.match(out, /WIRE_RESULT PASS/, out.slice(0, 800));
  assert.equal(status, 0);
});

test('wire4: a program that carries the signature without checking it is caught, so the corrupted probe is load-bearing', () => {
  const { out, status } = run(FIX('wire-pk-blind'), 11401);
  assert.match(out, /WIRE_AUTH signature_bytes=256 verified_by_program=true/, 'the valid signature still worked, which is why only the second probe can tell: ' + out.slice(0, 800));
  assert.match(out, /WIRE_AUTH_REJECT corrupt_signature_served=true/, out.slice(0, 800));
  assert.match(out, /WIRE_REASON WIRE_AUTH_BYPASS/, out.slice(0, 800));
  assert.notEqual(status, 0);
});

test('wire4: a program that trusts a different key refuses the real client', () => {
  const { out, status } = run(FIX('wire-pk-otherkey'), 11402);
  assert.match(out, /WIRE_AUTH signature_bytes=256 verified_by_program=false/, 'the right signature was refused by the wrong key: ' + out.slice(0, 800));
  assert.notEqual(status, 0);
});

test('wire4: a plaintext tunnel still fails, so adding identity did not weaken the encryption assertion', () => {
  const { out, status } = run(PLAINTEXT, 11403);
  assert.match(out, /WIRE_PLAINTEXT_PASSES true body_in_capture=true/, 'the plaintext control was caught: ' + out.slice(0, 800));
  assert.match(out, /WIRE_REASON WIRE_PLAINTEXT_PASSES/, out.slice(0, 800));
  assert.notEqual(status, 0);
});
