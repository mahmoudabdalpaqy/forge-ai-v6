// The acceptance check for the VPN benchmark, proven able to pass. A check that nothing can satisfy is worse than no check:
// it turns every failed run into "the model is not good enough" when the harness may simply be broken. This fixture is a
// hand-written SOCKS5 server (not written by a model), and the check must pass on it. It says nothing about what Forge can
// build; it says the judge works.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CHECK = path.join(ROOT, 'scripts', 'vpn-benchmark.mjs');
const FIXTURE = path.join(ROOT, 'tests', 'fixtures', 'socks5-control');

test('vpn check: a hand-written tunnel passes the acceptance check, so a failure is the program and not the harness', () => {
  // A port of its own: the suite runs files in parallel and the default 1080 is where a real row listens.
  const r = spawnSync(process.execPath, [CHECK, FIXTURE], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 90000,
    env: { ...process.env, VPN_PORT: '11080' },
  });
  const out = String(r.stdout || '') + String(r.stderr || '');
  assert.match(out, /VPN_SERVER_UP true/, 'the fixture started: ' + out.slice(0, 600));
  assert.match(out, /VPN_CONNECT_1 rep=0 bytes=\d+ ms=\d+ body_match=true/, 'the first request came back through the tunnel: ' + out.slice(0, 600));
  assert.match(out, /VPN_RESULT PASS 3\/3 requests came back through the tunnel/, 'the verdict: ' + out.slice(0, 600));
  assert.equal(r.status, 0);
});

test('vpn check: an empty project fails with a cause, not a crash', () => {
  const r = spawnSync(process.execPath, [CHECK, path.join(ROOT, 'tests', 'fixtures', 'probe')], {
    cwd: ROOT, encoding: 'utf8', timeout: 60000, env: { ...process.env, VPN_PORT: '11081' },
  });
  const out = String(r.stdout || '') + String(r.stderr || '');
  assert.match(out, /VPN_RESULT FAIL/, 'it says FAIL: ' + out.slice(0, 400));
  assert.notEqual(r.status, 0);
});
