// The behavioural probe: does it pick the right program, and does it tell a working SOCKS5 server from a broken one?
//
// The three fixtures under tests/fixtures/probe are the files Forge actually wrote in runs 47652633806, 47652639003 and
// 47654663970 (a server that misreads the greeting, one that skips it, and a plain echo server). The probe must be red
// against all three for the right reason, and green against a correct server, before the gate is allowed to call anything
// verified. A probe that only checked "bytes came back" would pass the echo server, so the assertion is the origin's body
// through the tunnel.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawnSync } from 'node:child_process';
import { pickProbe, probeCommand, probePlan, parseProbeResult, PROBE_FILE } from '../../packages/quality/probe.js';

const FIXTURES = new URL('../fixtures/probe/', import.meta.url);
const GOOD = String.raw`
import socket, threading, struct
def read_exact(s, n):
    d = b''
    while len(d) < n:
        c = s.recv(n - len(d))
        if not c: raise ConnectionError('closed')
        d += c
    return d
def handle(c):
    try:
        ver, n = read_exact(c, 2)
        read_exact(c, n)
        c.sendall(b'\x05\x00')
        ver, cmd, rsv, atyp = read_exact(c, 4)
        if atyp == 1: host = socket.inet_ntoa(read_exact(c, 4))
        elif atyp == 3:
            ln = read_exact(c, 1)[0]; host = read_exact(c, ln).decode()
        else: return c.close()
        port = struct.unpack('!H', read_exact(c, 2))[0]
        up = socket.create_connection((host, port), 10)
        c.sendall(b'\x05\x00\x00\x01' + socket.inet_aton('0.0.0.0') + (0).to_bytes(2, 'big'))
        d = c.recv(4096)
        if d:
            up.sendall(d)
            r = up.recv(65536)
            if r: c.sendall(r)
        up.close(); c.close()
    except Exception:
        try: c.close()
        except Exception: pass
srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
srv.bind(('127.0.0.1', PORT))
srv.listen(20)
while True:
    c, _ = srv.accept()
    threading.Thread(target=handle, args=(c,), daemon=True).start()
`;

const hasPython = spawnSync('python3', ['--version']).status === 0;
const freePort = () => new Promise((resolve) => {
  const s = net.createServer();
  s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
});

async function runProbe(dir, entry, port) {
  const { files, argv } = probeCommand({ entry, port, timeoutMs: 3000 });
  for (const f of files) fs.writeFileSync(path.join(dir, f.path), f.content);
  const r = spawnSync(argv[0], argv.slice(1), { cwd: dir, encoding: 'utf8', timeout: 60000 });
  return { out: `${r.stdout || ''}${r.stderr || ''}`, code: r.status };
}

test('a socket server that says SOCKS is the one probe Forge can run', () => {
  const files = { 'vpn/socks5.py': "import socket\ns=socket.socket()\ns.bind(('127.0.0.1', 1080))\ns.listen(5)\n# SOCKS5 server\n" };
  const plan = probePlan(files);
  assert.equal(plan.applies, true);
  assert.equal(plan.entry, 'vpn/socks5.py');
  assert.equal(plan.port, 1080);
  assert.deepEqual(plan.argv.slice(0, 2), ['node', PROBE_FILE]);
  assert.match(plan.reason, /real SOCKS5 CONNECT/);
});

// Run 47654663970: the model named its echo server vpn/socks5.py, so the name alone claims SOCKS. The probe runs anyway and
// fails it - which is the outcome we want - and the integration test below proves the echo server cannot pass.
test('an echo server in a file called socks5.py is still probed, so it can be failed rather than skipped', () => {
  const plan = probePlan({ 'vpn/socks5.py': "import socket\ns=socket.socket()\ns.bind(('127.0.0.1', 1080))\ns.listen(5)\nwhile True:\n  c,_=s.accept()\n  c.sendall(c.recv(1024))\n" });
  assert.equal(plan.applies, true);
  const unnamed = probePlan({ 'vpn/server.py': "import socket\ns=socket.socket()\ns.bind(('127.0.0.1', 1080))\ns.listen(5)\nwhile True:\n  c,_=s.accept()\n  c.sendall(c.recv(1024))\n" });
  assert.equal(unnamed.applies, false);
  assert.match(unnamed.reason, /nothing in it says which protocol/);
});

test('a change with no socket, no program, or a remote bind gets a stated reason and no probe', () => {
  assert.match(probePlan({ 'index.html': '<html></html>' }).reason, /no program file/);
  assert.match(probePlan({ 'main.py': 'print(1)' }).reason, /nothing in this change opens a socket/);
  const remote = probePlan({ 'vpn/socks5.py': "import socket\ns=socket.socket()\ns.bind(('0.0.0.0', 1080))\n# socks\n" });
  assert.equal(remote.applies, true, '0.0.0.0 is local enough to test');
  const wan = probePlan({ 'vpn/socks5.py': "import socket\ns=socket.socket()\ns.bind(('192.168.1.9', 1080))\n# socks\n" });
  assert.equal(wan.applies, false);
  assert.match(wan.reason, /not a local address/);
});

test('a declared port is used, otherwise the SOCKS default, and the port source is named', () => {
  assert.equal(pickProbe({ 'a.py': 'import socket\n# socks\ns.bind(("127.0.0.1", 9999))\n' }).port, 9999);
  assert.equal(pickProbe({ 'a.py': 'import socket\n# socks\ns.listen(5)\n' }).portSource, 'default');
  assert.equal(pickProbe({ 'a.py': 'import socket\n# socks\ns.listen(1081)\n' }).port, 1081);
});

// The gate found the port by looking for a number inside bind(...). When the program names its port as a constant
// (HOST, PORT = "127.0.0.1", 1080 then s.bind((HOST, PORT))) that pattern misses, so it fell back to .listen(64) and took
// the listen BACKLOG for the port. The probe then waited on 64 and told the user a working server did not accept a
// connection. Measured on the same file tonight: PASS on 1080, FAIL on 64.
test('a port held in a named constant is the port, and a listen backlog is never read as one', () => {
  const named = { 'vpn/socks5.py': 'import socket\n# SOCKS5 server\nHOST, PORT = "127.0.0.1", 1080\ns = socket.socket()\ns.bind((HOST, PORT))\ns.listen(64)\n' };
  const p = pickProbe(named);
  assert.equal(p.port, 1080, 'the constant the bind uses is the port, not the 64 in listen(64)');
  assert.equal(p.portSource, 'declared');
  const solo = { 'vpn/socks5.py': 'import socket\n# SOCKS5\nPORT = 1080\ns = socket.socket()\ns.bind(("127.0.0.1", PORT))\ns.listen(5)\n' };
  assert.equal(pickProbe(solo).port, 1080, 'a constant declared on its own line resolves the same way');
  const unknown = { 'vpn/socks5.py': 'import socket\n# SOCKS5\nPORT = int(os.environ["PORT"])\ns = socket.socket()\ns.bind((HOST, PORT))\ns.listen(64)\n' };
  assert.equal(pickProbe(unknown).port, 1080, 'a port Forge cannot read falls back to the default, never to the backlog');
  assert.equal(pickProbe(unknown).portSource, 'default');
  assert.equal(pickProbe({ 'vpn/socks5.py': 'const net=require("node:net");\n// socks\nnet.createServer().listen(1080);\n' }).port, 1080, 'a server that never binds still takes its port from listen()');
});

test('the probe verdict is read from its own line, and a missing verdict is never a pass', () => {
  assert.deepEqual(parseProbeResult('PROBE_RESULT PASS 3 of 3 tunneled requests came back\n', 0), { state: 'pass', reason: '3 of 3 tunneled requests came back' });
  assert.equal(parseProbeResult('PROBE_RESULT FAIL 3 of 3 tunneled requests did not come back: the proxy refused the no-auth method: 0501\n', 1).state, 'fail');
  assert.equal(parseProbeResult('PROBE_RESULT ERROR port 1080 was already in use before the program started (not the program\'s fault)\n', 2).state, 'error');
  const none = parseProbeResult('PROBE_CONNECT_1 error=read ECONNRESET\n', 1);
  assert.equal(none.state, 'none');
  assert.match(none.reason, /no verdict/);
  assert.equal(parseProbeResult('PROBE_RESULT PASS 3 of 3', 1).state, 'none', 'a PASS line with a failing exit is not a pass');
});

test('the probe passes a correct SOCKS5 server', { skip: !hasPython && 'python3 is not installed here' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-probe-good-'));
  try {
    const port = await freePort();
    fs.writeFileSync(path.join(dir, 'socks5.py'), GOOD.replace('PORT', String(port)));
    const r = await runProbe(dir, 'socks5.py', port);
    const v = parseProbeResult(r.out, r.code);
    assert.equal(v.state, 'pass', r.out.slice(0, 400));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the probe fails every file Forge actually wrote, and says which way each one is wrong', { skip: !hasPython && 'python3 is not installed here' }, async () => {
  const cases = [
    ['forged-echo.py', /refused the no-auth method: 0501/],
    ['forged-framing-1.py', /closed during|refused the no-auth method/],
    // It answers the greeting, then wedges on the probe's first (closed) health-check connection: a single-threaded
    // accept loop that never returns, so the real CONNECT is never read. That is a true failure, not a probe artifact.
    ['forged-framing-2.py', /timeout in stage|reply code 8|closed during|ECONNRESET/],
  ];
  for (const [name, why] of cases) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-probe-bad-'));
    try {
      const port = await freePort();
      const src = fs.readFileSync(new URL(name, FIXTURES), 'utf8').replace(/1080/g, String(port));
      fs.writeFileSync(path.join(dir, 'socks5.py'), src);
      const r = await runProbe(dir, 'socks5.py', port);
      const v = parseProbeResult(r.out, r.code);
      assert.equal(v.state, 'fail', `${name}: ${r.out.slice(0, 300)}`);
      assert.match(v.reason, why, `${name} failed for the wrong reason: ${v.reason}`);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
});

test('a port already in use is an error, not the program failing', { skip: !hasPython && 'python3 is not installed here' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-probe-busy-'));
  const holder = net.createServer();
  const port = await new Promise((resolve) => holder.listen(0, '127.0.0.1', () => resolve(holder.address().port)));
  try {
    fs.writeFileSync(path.join(dir, 'socks5.py'), GOOD.replace('PORT', String(port)));
    const r = await runProbe(dir, 'socks5.py', port);
    const v = parseProbeResult(r.out, r.code);
    assert.equal(v.state, 'error', r.out.slice(0, 300));
    assert.match(v.reason, /already in use/);
  } finally { holder.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
