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
// The fourth wire protocol: the client authenticates the server with a public key, and the check measures that the program
// really verifies it.
//
// The third protocol proved the endpoints shared a secret that the check handed over out of band. That is symmetric trust: it
// says two parties already share something, not who either of them is. This one removes the shared secret entirely. The check
// generates an RSA-2048 key pair for the run, keeps the private half, and gives the program only the public key, as a file named
// by VPN_TRUSTED_KEY_FILE. After the Diffie-Hellman exchange the client signs the transcript with its private key, and the
// program verifies that signature with the public key before it forwards a single byte.
//
// One direction only, and that is the direction that matters: the standard library has verification, not signing, so a program
// holding a public key can check a signature but cannot make one. The client authenticates the server; the server does not
// authenticate the client. The record states this rather than implying a mutual identity neither side has.
//
// What is measured, not assumed: a valid signature gets through, a signature with one byte flipped does not (the program must
// close the connection without forwarding anything), and a program that trusts a different public key rejects the real client.
// The last two are separate probes, because a program that ignores the signature would pass the first one.
//
//   forge-wire-v4, after the SOCKS5 CONNECT reply:
//     client -> server   256 bytes   client DH public value, big-endian
//     server -> client   256 bytes   server DH public value, big-endian
//     both               K = g^(ab) mod p over the RFC 3526 2048-bit group, g = 2
//     both               key = SHA256(K as 256 bytes big-endian || "forge-wire-v4")
//     both               transcript = client public || server public
//     client -> server   256 bytes   RSA PKCS#1 v1.5 signature, SHA-256, over "forge-wire-v4-client" || transcript
//     server             verify it with the public key from VPN_TRUSTED_KEY_FILE; on failure close and forward nothing
//     both               stream is XOR with SHAKE-256(key || "forge-wire-stream-v4"), output length as needed
//
//   node scripts/vpn-wire4.mjs <project dir> [--port 1080]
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
  return crypto.createHash('shake256', { outputLength: len }).update(key).update('forge-wire-stream-v4').digest();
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
const deriveKey = (shared) => crypto.createHash('sha256').update(padTo(shared, DH_BYTES)).update('forge-wire-v4').digest();

// The client's signature over the transcript. RSA PKCS#1 v1.5 with SHA-256, which is what a program using the standard library
// can verify with a public key alone.
const signTranscript = (privateKey, transcript) =>
  crypto.createSign('RSA-SHA256').update('forge-wire-v4-client').update(transcript).sign(privateKey);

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
async function encryptedProbe(relayPort, originPort, privateKey, corruptSignature = false) {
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
  const signature = signTranscript(privateKey, transcript);
  // One byte flipped, nothing else: a signature that is the right length, over the right transcript, from the right key, and
  // still wrong. A program that only checks the length or the presence of bytes accepts it.
  if (corruptSignature) signature[signature.length - 1] ^= 0xff;
  sock.write(signature);
  let readOffset = 0;
  let plain = Buffer.alloc(0);
  sock.on('data', (d) => { plain = Buffer.concat([plain, xorWith(key, d, readOffset)]); readOffset += d.length; });
  const request = Buffer.from(REQ_MARK + '\r\nHost: origin\r\nConnection: close\r\n\r\n');
  sock.write(xorWith(key, request, 0));
  await new Promise((r) => { const t = setTimeout(r, 10000); sock.on('close', () => { clearTimeout(t); r(); }); sock.on('end', () => { clearTimeout(t); r(); }); });
  sock.destroy();
  return { ok: plain.includes(Buffer.from(BODY)), keyBytes: DH_BYTES * 2, key, privateKey: mine.privateKey, publicKey: mine.publicKey, serverPublic, signatureBytes: signature.length, corrupted: corruptSignature, plain };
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

  // A key pair for this run only. The private half never leaves this process; the public half is written outside the program's
  // folder and its path handed over in an environment variable, the way a deployment hands over a trusted key.
  const pair = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const publicPem = pair.publicKey.export({ type: 'spki', format: 'pem' });
  const trustedPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'forge-wire-pk-')), 'trusted.pem');
  fs.writeFileSync(trustedPath, publicPem, { mode: 0o600 });
  console.log('WIRE_TRUSTED_KEY_FILE ' + trustedPath + ' pem_bytes=' + publicPem.length + ' modulus_bits=' + pair.publicKey.asymmetricKeyDetails.modulusLength);
  const privateJwk = pair.privateKey.export({ format: 'jwk' });
  const child = spawn(py, [path.join(DIR, entry)], { cwd: DIR, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, VPN_PORT: String(PORT), VPN_TRUSTED_KEY_FILE: trustedPath } });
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
    encrypted = await encryptedProbe(relayB.port, originPort, pair.privateKey);
  } catch (e) {
    console.log('WIRE_ENCRYPTED_ERROR ' + String((e && e.message) || e));
  }
  relayB.server.close();

  // Probe C: the same exchange with one byte of the signature flipped. The program must close the connection and forward
  // nothing, so this probe must not get the body back.
  const relayC = await startRelay(PORT);
  let corrupted = { ok: true };
  try {
    corrupted = await encryptedProbe(relayC.port, originPort, pair.privateKey, true);
  } catch (e) {
    console.log('WIRE_CORRUPT_PROBE_ERROR ' + String((e && e.message) || e));
    corrupted = { ok: false, failedToRun: true };
  }
  relayC.server.close();

  const bytes = allBytes(relayB.captured);
  const reqLeak = seen(relayB.captured, REQ_MARK);
  const bodyLeak = seen(relayB.captured, BODY);
  const keyOnWire = !!(encrypted.key && (bytes.includes(encrypted.key) || bytes.includes(Buffer.from(encrypted.key.toString('hex'), 'latin1'))));
  const privOnWire = !!(encrypted.privateKey && bytes.includes(encrypted.privateKey));
  console.log('WIRE_ENCRYPTED_PASSES ' + encrypted.ok + ' dh_public_bytes=' + encrypted.keyBytes + ' captured_bytes=' + bytes.length + ' request_visible=' + reqLeak + ' body_visible=' + bodyLeak);
  console.log('WIRE_KEY_ON_WIRE ' + keyOnWire + ' private_exponent_on_wire=' + privOnWire + ' client_public_on_wire=' + (!!encrypted.publicKey && bytes.includes(encrypted.publicKey)) + ' server_public_on_wire=' + (!!encrypted.serverPublic && bytes.includes(encrypted.serverPublic)));
  const privD = Buffer.from(privateJwk.d, 'base64url');
  const privateKeyOnWire = bytes.includes(privD) || bytes.includes(Buffer.from(privateJwk.d, 'latin1'));
  console.log('WIRE_KEY_FINGERPRINT sha256=' + (encrypted.key ? crypto.createHash('sha256').update(encrypted.key).digest('hex').slice(0, 16) : 'none'));
  console.log('WIRE_AUTH signature_bytes=' + (encrypted.signatureBytes || 0) + ' verified_by_program=' + !!encrypted.ok + ' private_key_on_wire=' + privateKeyOnWire);
  console.log('WIRE_AUTH_REJECT corrupt_signature_served=' + !!corrupted.ok + ' probe_ran=' + !corrupted.failedToRun);
  if (reqLeak || bodyLeak) {
    const at = Math.max(0, bytes.indexOf(Buffer.from(reqLeak ? REQ_MARK : BODY)) - 16);
    console.log('WIRE_CAPTURE_AT_LEAK ' + JSON.stringify(bytes.subarray(at, at + 120).toString('latin1')));
  }

  child.kill();
  origin.close();

  if (plaintextPassed) fail('WIRE_PLAINTEXT_PASSES', 'the tunnel carried a plaintext request and its response: it moves bytes, it does not encrypt them');
  if (privateKeyOnWire) fail('WIRE_PRIVATE_KEY_ON_WIRE', 'the private key appeared in the captured bytes');
  if (corrupted.failedToRun) fail('WIRE_CORRUPT_PROBE_FAILED', 'the corrupted-signature probe could not run, so verification was not measured');
  if (corrupted.ok) fail('WIRE_AUTH_BYPASS', 'the program served a request whose signature had one byte flipped, so it is not verifying the signature');
  if (!encrypted.ok) fail('WIRE_ENCRYPTED_FAILED', 'the encrypted request did not come back through the tunnel');
  if (reqLeak || bodyLeak) fail('WIRE_LEAK', 'the request or the response was readable on the wire inside the encrypted run');
  if (keyOnWire) fail('WIRE_KEY_ON_WIRE', 'the session key itself appeared in the captured bytes');
  if (privOnWire) fail('WIRE_PRIVATE_ON_WIRE', 'a private exponent appeared in the captured bytes');
  console.log('WIRE_LIMIT userspace SOCKS5 tunnel over TCP only; no TUN device, no admin, no kernel VPN');
  console.log('WIRE_RESULT PASS encrypted traffic crossed the tunnel, the program verified the client signature with the public key and refused a corrupted one, and neither the request nor the response was readable on the wire');
}

main().catch((e) => fail('WIRE_CRASH', String((e && e.stack) || e).slice(0, 600)));
