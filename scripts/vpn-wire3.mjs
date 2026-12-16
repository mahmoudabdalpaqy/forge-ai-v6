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
// The third wire protocol. It keeps the Diffie-Hellman key agreement of forge-wire-v2 and adds the two things the v2 record
// listed as missing:
//
//   1. Authentication of both ends. A session key alone leaves the endpoints anonymous, so anyone can sit where the server
//      sits. Here both sides prove they hold a shared secret before any traffic is decrypted, and each proof is bound to the
//      DH transcript, so a relay in the middle cannot reuse it. The secret is not in this file and not in the program: the
//      check generates 32 random bytes for the run, writes them to a file, and hands the program the path in
//      VPN_AUTH_SECRET_FILE. The check then asserts the secret itself never appears in the captured bytes.
//   2. A real primitive instead of a hand-rolled keystream. The stream is SHAKE-256, the SHA-3 extendable-output function
//      from the standard library on both sides (hashlib.shake_256 in Python, shake256 in Node), used as the keystream.
//
// What this still does not do: the secret is symmetric and provisioned out of band, so this authenticates two parties that
// already share something, not strangers with certificates. There is no AES, no TUN device and no kernel VPN, and no claim
// that the construction is secure beyond the primitives it names.
//
//   forge-wire-v3, after the SOCKS5 CONNECT reply:
//     client -> server   256 bytes, the client's DH public value, big-endian
//     server -> client   256 bytes, the server's DH public value, big-endian
//     both:              K = g^(ab) mod p over the RFC 3526 2048-bit group, g = 2
//     both:              key = SHA256(K padded to 256 bytes, big-endian || "forge-wire-v3")
//     both:              transcript = client public || server public
//     server -> client   HMAC-SHA256(secret, "forge-wire-v3-server" || transcript), 32 bytes
//     client -> server   HMAC-SHA256(secret, "forge-wire-v3-client" || transcript), 32 bytes
//     both:              stream is XOR with SHAKE-256(key || "forge-wire-stream-v3"), output length as needed
//
//   VPN_AUTH_SECRET_FILE=<path> node scripts/vpn-wire3.mjs <project dir> [--port 1080]
import net from 'node:net';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import { MODP_2048, GENERATOR, DH_BYTES } from './agent/dh-group14.mjs';

const DIR = path.resolve(process.argv[2] || 'vpn-out');
const PORT = Number(process.env.VPN_PORT || 1080);
const ENTRY_HINTS = (process.env.VPN_ENTRY || 'socks5.py').split(',');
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

// The keystream: SHAKE-256, the SHA-3 extendable-output function, over the session key and a domain tag. One call produces as
// many bytes as the stream needs, so there is no block counter to get wrong.
function keystream(key, len) {
  return crypto.createHash('shake256', { outputLength: len }).update(key).update('forge-wire-stream-v3').digest();
}

const xorWith = (key, data, offset) => {
  const ks = keystream(key, offset + data.length).subarray(offset);
  const out = Buffer.alloc(data.length);
  for (let i = 0; i < data.length; i++) out[i] = data[i] ^ ks[i];
  return out;
};

// The session key from the Diffie-Hellman secret. Both sides pad the secret to the modulus length first, so a secret with a
// leading zero byte cannot derive a different key on one side than on the other.
const padTo = (buf, n) => (buf.length >= n ? buf.subarray(buf.length - n) : Buffer.concat([Buffer.alloc(n - buf.length), buf]));
const deriveKey = (shared) => crypto.createHash('sha256').update(padTo(shared, DH_BYTES)).update('forge-wire-v3').digest();

// The two proofs. Each side signs the same transcript with the shared secret under its own tag, so a relay cannot reflect the
// server's proof back as the client's, and a party without the secret cannot produce either.
const proof = (secret, tag, transcript) => crypto.createHmac('sha256', secret).update(tag).update(transcript).digest();

// A fresh key pair for this connection, in Node's own big-number arithmetic over the RFC 3526 group.
function dhPair() {
  const dh = crypto.createDiffieHellman(MODP_2048, 'hex', GENERATOR);
  dh.generateKeys();
  return { dh, publicKey: padTo(dh.getPublicKey(null, 'be'), DH_BYTES), privateKey: dh.getPrivateKey(null, 'be') };
}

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

// Probe B: the documented Diffie-Hellman exchange, then the same request through the encrypted stream.
async function encryptedProbe(relayPort, originPort, secret) {
  const { sock, leftover } = await openTunnel(relayPort, originPort);
  const mine = dhPair();
  // One buffer for the whole handshake. The server sends its public value and its proof back to back, and TCP may deliver
  // them in one chunk or split either of them, so nothing may be dropped between reads.
  let pending = Buffer.from(leftover);
  const readers = [];
  sock.on('data', (d) => { pending = Buffer.concat([pending, d]); for (const r of readers) r(); });
  const readExact = (n, what) => new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('no ' + what + ' within 20 s')), 20000);
    const check = () => {
      if (pending.length < n) return;
      clearTimeout(t);
      readers.splice(readers.indexOf(check), 1);
      const out = pending.subarray(0, n);
      pending = pending.subarray(n);
      resolve(out);
    };
    readers.push(check);
    check();
  });
  sock.write(mine.publicKey);
  const serverPublic = await readExact(DH_BYTES, 'server public value');
  const key = deriveKey(mine.dh.computeSecret(serverPublic));
  const transcript = Buffer.concat([mine.publicKey, serverPublic]);
  const wantServer = proof(secret, 'forge-wire-v3-server', transcript);
  const gotServer = await readExact(32, 'server proof');
  const serverProved = crypto.timingSafeEqual(gotServer, wantServer);
  sock.write(proof(secret, 'forge-wire-v3-client', transcript));
  let readOffset = 0;
  let plain = Buffer.alloc(0);
  sock.on('data', (d) => { plain = Buffer.concat([plain, xorWith(key, d, readOffset)]); readOffset += d.length; });
  const request = Buffer.from(REQ_MARK + '\r\nHost: origin\r\nConnection: close\r\n\r\n');
  sock.write(xorWith(key, request, 0));
  await new Promise((r) => { const t = setTimeout(r, 10000); sock.on('close', () => { clearTimeout(t); r(); }); sock.on('end', () => { clearTimeout(t); r(); }); });
  sock.destroy();
  return { ok: plain.includes(Buffer.from(BODY)), keyBytes: DH_BYTES * 2, key, privateKey: mine.privateKey, publicKey: mine.publicKey, serverPublic, serverProved, attempted: true, proofBytes: 64, plain };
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

  // A secret for this run only, written outside the program's folder so it cannot be committed or read from the source, and
  // handed over the way a real deployment hands over a key: an environment variable naming a file.
  const secretPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'forge-wire-auth-')), 'secret');
  const secret = crypto.randomBytes(32);
  fs.writeFileSync(secretPath, secret, { mode: 0o600 });
  console.log('WIRE_AUTH_SECRET_FILE ' + secretPath + ' bytes=' + secret.length);
  const child = spawn(py, [path.join(DIR, entry)], { cwd: DIR, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, VPN_PORT: String(PORT), VPN_AUTH_SECRET_FILE: secretPath } });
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
    encrypted = await encryptedProbe(relayB.port, originPort, secret);
  } catch (e) {
    console.log('WIRE_ENCRYPTED_ERROR ' + String((e && e.message) || e));
  }
  relayB.server.close();
  const bytes = allBytes(relayB.captured);
  const reqLeak = seen(relayB.captured, REQ_MARK);
  const bodyLeak = seen(relayB.captured, BODY);
  const keyOnWire = !!(encrypted.key && (bytes.includes(encrypted.key) || bytes.includes(Buffer.from(encrypted.key.toString('hex'), 'latin1'))));
  const privOnWire = !!(encrypted.privateKey && bytes.includes(encrypted.privateKey));
  console.log('WIRE_ENCRYPTED_PASSES ' + encrypted.ok + ' dh_public_bytes=' + encrypted.keyBytes + ' captured_bytes=' + bytes.length + ' request_visible=' + reqLeak + ' body_visible=' + bodyLeak);
  console.log('WIRE_KEY_ON_WIRE ' + keyOnWire + ' private_exponent_on_wire=' + privOnWire + ' client_public_on_wire=' + (!!encrypted.publicKey && bytes.includes(encrypted.publicKey)) + ' server_public_on_wire=' + (!!encrypted.serverPublic && bytes.includes(encrypted.serverPublic)));
  const secretOnWire = bytes.includes(secret) || bytes.includes(Buffer.from(secret.toString('hex'), 'latin1'));
  console.log('WIRE_KEY_FINGERPRINT sha256=' + (encrypted.key ? crypto.createHash('sha256').update(encrypted.key).digest('hex').slice(0, 16) : 'none'));
  console.log('WIRE_AUTH server_proved=' + !!encrypted.serverProved + ' proof_bytes=' + (encrypted.proofBytes || 0) + ' secret_on_wire=' + secretOnWire);
  if (reqLeak || bodyLeak) {
    const at = Math.max(0, bytes.indexOf(Buffer.from(reqLeak ? REQ_MARK : BODY)) - 16);
    console.log('WIRE_CAPTURE_AT_LEAK ' + JSON.stringify(bytes.subarray(at, at + 120).toString('latin1')));
  }

  child.kill();
  origin.close();

  if (plaintextPassed) fail('WIRE_PLAINTEXT_PASSES', 'the tunnel carried a plaintext request and its response: it moves bytes, it does not encrypt them');
  if (secretOnWire) fail('WIRE_SECRET_ON_WIRE', 'the shared authentication secret appeared in the captured bytes');
  if (encrypted.attempted && !encrypted.serverProved) fail('WIRE_AUTH_FAILED', 'the server did not prove it holds the run secret, so the endpoint is not authenticated');
  if (!encrypted.ok) fail('WIRE_ENCRYPTED_FAILED', 'the encrypted request did not come back through the tunnel');
  if (reqLeak || bodyLeak) fail('WIRE_LEAK', 'the request or the response was readable on the wire inside the encrypted run');
  if (keyOnWire) fail('WIRE_KEY_ON_WIRE', 'the session key itself appeared in the captured bytes');
  if (privOnWire) fail('WIRE_PRIVATE_ON_WIRE', 'a private exponent appeared in the captured bytes');
  console.log('WIRE_LIMIT userspace SOCKS5 tunnel over TCP only; no TUN device, no admin, no kernel VPN');
  console.log('WIRE_RESULT PASS encrypted traffic crossed the tunnel, the server proved it holds the run secret, and neither the request nor the response was readable on the wire');
}

main().catch((e) => fail('WIRE_CRASH', String((e && e.stack) || e).slice(0, 600)));
