// Does a tunnel encrypt what crosses it, or does it just move bytes?
//
// The tunnel check (scripts/vpn-benchmark.mjs) asks whether traffic arrives. This one asks what the traffic looks like on the
// way, and it answers by reading the wire itself rather than by trusting the program's own claims. It sits between the client
// and the program as a transparent relay and records every byte in both directions.
//
// It runs two probes through that relay:
//   A, plaintext:  a normal HTTP request, sent as-is. If the origin's body comes back, the tunnel carries plaintext.
//   B, encrypted:  the same request, wrapped in the documented key exchange and stream below. If the body comes back and
//                  neither the request nor the body ever appears in the captured bytes, the tunnel is encrypted.
//
// A program passes only when B works and A does not. A tunnel that moves plaintext passes A, which is the failure this check
// exists to catch: a check that passed an unencrypted tunnel would be no check at all.
//
// The wire protocol is fixed here, in public, because a check cannot guess a protocol a model invented. It is a demonstration
// protocol, not a secure one: the key is derived from two exchanged nonces and a pre-shared key that is written in this file,
// so anyone who reads this file can decrypt the stream. It proves encryption happens on the wire; it does not claim secrecy.
//
//   forge-wire-v1, after the SOCKS5 CONNECT reply:
//     client -> server   16 random bytes, the client nonce
//     server -> client   16 random bytes, the server nonce
//     both:              key = HMAC-SHA256(PSK, "forge-wire-v1" || client nonce || server nonce)
//     both:              stream byte i is plaintext byte i XOR keystream byte i, where the keystream is
//                        HMAC-SHA256(key, "forge-wire-stream" || big-endian 32-bit block number) repeated
//
//   node scripts/vpn-wire.mjs <project dir> [--port 1080]
import net from 'node:net';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';

const DIR = path.resolve(process.argv[2] || 'vpn-out');
const PORT = Number(process.env.VPN_PORT || 1080);
const ENTRY_HINTS = (process.env.VPN_ENTRY || 'socks5.py').split(',');
const PSK = 'forge-wire-check-psk';
const TAG = crypto.randomBytes(5).toString('hex');
const REQ_MARK = 'GET /wire-' + TAG + ' HTTP/1.1';
const BODY = 'FORGE-WIRE-OK-' + TAG;

const fail = (reason, msg) => {
  console.log('WIRE_REASON ' + reason);
  console.log('WIRE_RESULT FAIL ' + msg);
  process.exit(1);
};

function listFiles(dir) {
  const out = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out.push(path.relative(dir, p).split(path.sep).join('/'));
    }
  };
  walk(dir);
  return out.sort();
}

function pickEntry(files) {
  for (const hint of ENTRY_HINTS) {
    const exact = files.find((f) => f === hint || f.endsWith('/' + hint));
    if (exact) return exact;
  }
  const named = files.filter((f) => /socks|proxy|vpn/i.test(path.basename(f)) && /\.py$/.test(f));
  return named[0] || null;
}

function findPython() {
  for (const cmd of [process.env.FORGE_PYTHON, 'python3', 'python'].filter(Boolean)) {
    const r = spawnSync(cmd, ['-c', 'print(1)'], { encoding: 'utf8' });
    if (r.status === 0) return cmd;
  }
  return null;
}

const waitPort = (host, port, ms) =>
  new Promise((resolve) => {
    const deadline = Date.now() + ms;
    const tick = () => {
      const s = net.connect({ host, port });
      s.once('connect', () => { s.destroy(); resolve(true); });
      s.once('error', () => { s.destroy(); if (Date.now() > deadline) resolve(false); else setTimeout(tick, 200); });
    };
    tick();
  });

// The keystream, from the same derivation the documented protocol names.
function keystream(key, len) {
  const blocks = [];
  let have = 0;
  for (let i = 0; have < len; i++) {
    const b = Buffer.alloc(4);
    b.writeUInt32BE(i);
    const block = crypto.createHmac('sha256', key).update('forge-wire-stream').update(b).digest();
    blocks.push(block);
    have += block.length;
  }
  return Buffer.concat(blocks).subarray(0, len);
}

const xorWith = (key, data, offset) => {
  const ks = keystream(key, offset + data.length).subarray(offset);
  const out = Buffer.alloc(data.length);
  for (let i = 0; i < data.length; i++) out[i] = data[i] ^ ks[i];
  return out;
};

const deriveKey = (clientNonce, serverNonce) =>
  crypto.createHmac('sha256', PSK).update('forge-wire-v1').update(clientNonce).update(serverNonce).digest();

// A transparent relay that records what crosses it, in both directions.
function startRelay(targetPort) {
  const captured = [];
  const server = net.createServer((client) => {
    const upstream = net.connect({ host: '127.0.0.1', port: targetPort });
    client.on('data', (d) => { captured.push({ dir: 'c2s', data: d }); if (!upstream.destroyed) upstream.write(d); });
    upstream.on('data', (d) => { captured.push({ dir: 's2c', data: d }); if (!client.destroyed) client.write(d); });
    const end = () => { client.destroy(); upstream.destroy(); };
    client.on('error', end); upstream.on('error', end);
    client.on('end', end); upstream.on('end', end);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port, captured })));
}

const allBytes = (captured) => Buffer.concat(captured.map((c) => c.data));
const seen = (captured, needle) => allBytes(captured).includes(Buffer.from(needle));

// A SOCKS5 CONNECT to the origin through the relay. Resolves once the reply has arrived, with the socket and anything the
// server sent after the reply, which is where the key exchange starts.
function openTunnel(relayPort, originPort) {
  return new Promise((resolve, reject) => {
    const sock = net.connect({ host: '127.0.0.1', port: relayPort });
    let stage = 'greeting';
    let buf = Buffer.alloc(0);
    const timer = setTimeout(() => { sock.destroy(); reject(new Error('timeout during ' + stage)); }, 15000);
    sock.on('connect', () => sock.write(Buffer.from([5, 1, 0])));
    sock.on('error', (e) => { clearTimeout(timer); reject(e); });
    sock.on('data', function onData(chunk) {
      buf = Buffer.concat([buf, chunk]);
      if (stage === 'greeting') {
        if (buf.length < 2) return;
        if (buf[0] !== 5 || buf[1] !== 0) { clearTimeout(timer); sock.destroy(); reject(new Error('no-auth method refused')); return; }
        buf = buf.slice(2);
        sock.write(Buffer.from([5, 1, 0, 1, 127, 0, 0, 1, (originPort >> 8) & 0xff, originPort & 0xff]));
        stage = 'reply';
      }
      if (stage === 'reply') {
        if (buf.length < 10) return;
        if (buf[1] !== 0) { clearTimeout(timer); sock.destroy(); reject(new Error('CONNECT refused, reply code ' + buf[1])); return; }
        buf = buf.slice(10);
        stage = 'open';
        sock.removeListener('data', onData);
        clearTimeout(timer);
        resolve({ sock, leftover: buf });
      }
    });
  });
}

// Probe A: the request exactly as a browser would send it, no wrapping at all.
async function plaintextProbe(relayPort, originPort) {
  const { sock } = await openTunnel(relayPort, originPort);
  let got = Buffer.alloc(0);
  sock.on('data', (d) => { got = Buffer.concat([got, d]); });
  sock.write(Buffer.from(REQ_MARK + '\r\nHost: origin\r\nConnection: close\r\n\r\n'));
  await new Promise((r) => { const t = setTimeout(r, 8000); sock.on('close', () => { clearTimeout(t); r(); }); sock.on('end', () => { clearTimeout(t); r(); }); });
  sock.destroy();
  return got.includes(Buffer.from(BODY));
}

// Probe B: the documented key exchange, then the same request through the encrypted stream.
async function encryptedProbe(relayPort, originPort) {
  const { sock, leftover } = await openTunnel(relayPort, originPort);
  const clientNonce = crypto.randomBytes(16);
  sock.write(clientNonce);
  const serverNonce = await new Promise((resolve, reject) => {
    let buf = Buffer.alloc(0);
    const t = setTimeout(() => reject(new Error('no server nonce within 15 s')), 15000);
    const onData = (d) => {
      buf = Buffer.concat([buf, d]);
      if (buf.length >= 16) { clearTimeout(t); sock.removeListener('data', onData); resolve(buf.subarray(0, 16)); }
    };
    sock.on('data', onData);
    if (leftover.length) onData(leftover);
  });
  const key = deriveKey(clientNonce, serverNonce);
  let readOffset = 0;
  let plain = Buffer.alloc(0);
  sock.on('data', (d) => { plain = Buffer.concat([plain, xorWith(key, d, readOffset)]); readOffset += d.length; });
  const request = Buffer.from(REQ_MARK + '\r\nHost: origin\r\nConnection: close\r\n\r\n');
  sock.write(xorWith(key, request, 0));
  await new Promise((r) => { const t = setTimeout(r, 10000); sock.on('close', () => { clearTimeout(t); r(); }); sock.on('end', () => { clearTimeout(t); r(); }); });
  sock.destroy();
  return { ok: plain.includes(Buffer.from(BODY)), keyBytes: serverNonce.length + clientNonce.length, plain };
}

async function main() {
  if (!fs.existsSync(DIR)) fail('WIRE_NO_PROGRAM', 'no folder ' + DIR);
  const files = listFiles(DIR);
  const entry = pickEntry(files);
  if (!entry) fail('WIRE_NO_PROGRAM', 'no python entry file in ' + DIR + ' (looked for ' + ENTRY_HINTS.join(',') + ')');
  console.log('WIRE_CHECK files=' + files.length + ' ' + files.join(','));
  console.log('WIRE_ENTRY ' + entry);
  const py = findPython();
  if (!py) fail('WIRE_NO_PYTHON', 'no python on this machine');

  if (await waitPort('127.0.0.1', PORT, 500)) fail('WIRE_PORT_BUSY', 'something was already listening on 127.0.0.1:' + PORT + ' before the program started');

  const origin = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain', 'content-length': BODY.length, connection: 'close' });
    res.end(BODY);
  });
  await new Promise((r) => origin.listen(0, '127.0.0.1', r));
  const originPort = origin.address().port;
  console.log('WIRE_ORIGIN 127.0.0.1:' + originPort);

  const child = spawn(py, [path.join(DIR, entry)], { cwd: DIR, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, VPN_PORT: String(PORT) } });
  let serverOut = '';
  child.stdout.on('data', (d) => { serverOut += d.toString(); });
  child.stderr.on('data', (d) => { serverOut += d.toString(); });
  const up = await waitPort('127.0.0.1', PORT, 20000);
  console.log('WIRE_SERVER_UP ' + up);
  if (!up) {
    console.log('WIRE_SERVER_OUTPUT_BEGIN\n' + serverOut.slice(0, 2000) + '\nWIRE_SERVER_OUTPUT_END');
    child.kill(); origin.close();
    fail('WIRE_SERVER_DOWN', 'nothing is listening on 127.0.0.1:' + PORT + ' after 20 s');
  }

  // Probe A first, on its own relay so its capture is separate from B's.
  const relayA = await startRelay(PORT);
  let plaintextPassed = false;
  try {
    plaintextPassed = await plaintextProbe(relayA.port, originPort);
  } catch (e) {
    console.log('WIRE_PLAINTEXT_ERROR ' + String((e && e.message) || e));
  }
  relayA.server.close();
  const bodyA = seen(relayA.captured, BODY);
  const reqA = seen(relayA.captured, REQ_MARK);
  // The request crossing in the clear is expected here: probe A is the plaintext one and the client sent it as-is. What matters
  // is whether the origin's body came back, because that is the tunnel moving plaintext end to end.
  console.log('WIRE_PLAINTEXT_PASSES ' + plaintextPassed + ' body_in_capture=' + bodyA + ' request_in_capture=' + reqA + ' captured_bytes=' + allBytes(relayA.captured).length);

  // Probe B on a fresh relay.
  const relayB = await startRelay(PORT);
  let encrypted = { ok: false, keyBytes: 0 };
  try {
    encrypted = await encryptedProbe(relayB.port, originPort);
  } catch (e) {
    console.log('WIRE_ENCRYPTED_ERROR ' + String((e && e.message) || e));
  }
  relayB.server.close();
  const bytes = allBytes(relayB.captured);
  const reqLeak = seen(relayB.captured, REQ_MARK);
  const bodyLeak = seen(relayB.captured, BODY);
  console.log('WIRE_ENCRYPTED_PASSES ' + encrypted.ok + ' nonce_bytes=' + encrypted.keyBytes + ' captured_bytes=' + bytes.length + ' request_visible=' + reqLeak + ' body_visible=' + bodyLeak);
  if (reqLeak || bodyLeak) {
    const at = Math.max(0, bytes.indexOf(Buffer.from(reqLeak ? REQ_MARK : BODY)) - 16);
    console.log('WIRE_CAPTURE_AT_LEAK ' + JSON.stringify(bytes.subarray(at, at + 120).toString('latin1')));
  }

  child.kill();
  origin.close();

  if (plaintextPassed) fail('WIRE_PLAINTEXT_PASSES', 'the tunnel carried a plaintext request and its response: it moves bytes, it does not encrypt them');
  if (!encrypted.ok) fail('WIRE_ENCRYPTED_FAILED', 'the encrypted request did not come back through the tunnel');
  if (reqLeak || bodyLeak) fail('WIRE_LEAK', 'the request or the response was readable on the wire inside the encrypted run');
  console.log('WIRE_LIMIT userspace SOCKS5 tunnel over TCP only; no TUN device, no admin, no kernel VPN');
  console.log('WIRE_RESULT PASS encrypted traffic crossed the tunnel and neither the request nor the response was readable on the wire');
}

main().catch((e) => fail('WIRE_CRASH', String((e && e.stack) || e).slice(0, 600)));
