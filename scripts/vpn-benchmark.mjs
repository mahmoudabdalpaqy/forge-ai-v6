// Checks whether a program really tunnels TCP, instead of only accepting a connection.
//
// Input: a folder of files that a model wrote for the benchmark task (a SOCKS5 proxy on 127.0.0.1:1080).
// It starts the entry file with python, then opens three separate connections THROUGH the proxy to a local
// HTTP origin this script runs itself, and reads the origin's body back over the tunnel. A proxy that answers
// the handshake but does not forward bytes fails here; so does one that answers only once.
//
// It says nothing about a kernel VPN: this is a userspace SOCKS5 tunnel, the part of "a VPN program" that can
// be run and checked without an administrator and without a TUN driver. That limit is printed in the result.
import net from 'node:net';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { explainFailure } from './vpn-cause.mjs';

// Absolute, because the child is started with cwd=DIR and a relative DIR would then be joined twice.
const DIR = path.resolve(process.argv[2] || 'vpn-out');
const PORT = Number(process.env.VPN_PORT || 1080);
const ENTRY_HINTS = (process.env.VPN_ENTRY || 'socks5.py').split(',');
const BODY = 'FORGE-VPN-OK-' + Math.random().toString(36).slice(2, 10);

const fail = (msg) => {
  console.log('VPN_RESULT FAIL ' + msg);
  process.exit(1);
};

function findPython() {
  for (const cmd of [process.env.FORGE_PYTHON, 'python3', 'python'].filter(Boolean)) {
    const r = spawnSync(cmd, ['-c', 'print(1)'], { encoding: 'utf8' });
    if (r.status === 0) return cmd;
  }
  return null;
}

function pickEntry(files) {
  for (const hint of ENTRY_HINTS) {
    const exact = files.find((f) => f === hint || f.endsWith('/' + hint));
    if (exact) return exact;
  }
  const named = files.filter((f) => /socks|proxy|vpn/i.test(path.basename(f)) && /\.py$/.test(f));
  if (named.length === 1) return named[0];
  return named[0] || null;
}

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

// One SOCKS5 CONNECT, then the payload over the tunnel. Resolves with everything the origin sent back.
function throughProxy(payload) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const sock = net.connect({ host: '127.0.0.1', port: PORT });
    let stage = 'greeting';
    let buf = Buffer.alloc(0);
    let rep = null;
    let out = Buffer.alloc(0);
    const timer = setTimeout(() => { sock.destroy(); reject(new Error('timeout in stage ' + stage)); }, 15000);
    const done = (err) => { clearTimeout(timer); sock.destroy(); err ? reject(err) : resolve({ rep, out, ms: Date.now() - started }); };
    sock.on('connect', () => sock.write(Buffer.from([5, 1, 0])));
    sock.on('error', (e) => done(e));
    // The origin closes the connection after one response, so the tunnel ending is the normal end of the test.
    sock.on('end', () => done(stage === 'tunnel' ? null : new Error('the proxy closed during ' + stage)));
    sock.on('close', () => done(stage === 'tunnel' ? null : new Error('the proxy closed during ' + stage)));
    sock.on('data', (chunk) => {
      if (stage === 'tunnel') { out = Buffer.concat([out, chunk]); return; }
      buf = Buffer.concat([buf, chunk]);
      if (stage === 'greeting') {
        if (buf.length < 2) return;
        if (buf[0] !== 5 || buf[1] !== 0) return done(new Error('the proxy refused the no-auth method: ' + buf.slice(0, 2).toString('hex')));
        buf = buf.slice(2);
        const [a, b, c, d] = ORIGIN_ADDR;
        sock.write(Buffer.from([5, 1, 0, 1, a, b, c, d, (ORIGIN_PORT >> 8) & 0xff, ORIGIN_PORT & 0xff]));
        stage = 'reply';
      }
      if (stage === 'reply') {
        // VER REP RSV ATYP, then the bound address and port.
        if (buf.length < 4) return;
        rep = buf[1];
        if (rep !== 0) return done(new Error('CONNECT was refused, reply code ' + rep));
        const at = buf[3];
        let need;
        if (at === 1) need = 4 + 4 + 2;
        else if (at === 4) need = 4 + 16 + 2;
        else if (at === 3) need = 4 + 1 + buf[4] + 2;
        else return done(new Error('unknown address type in the reply: ' + at));
        if (buf.length < need) return;
        buf = buf.slice(need);
        stage = 'tunnel';
        sock.write(payload);
        if (buf.length) out = Buffer.concat([out, buf]);
      }
    });
  });
}

let ORIGIN_ADDR = [127, 0, 0, 1];
let ORIGIN_PORT = 0;

async function main() {
  if (!fs.existsSync(DIR)) fail('no folder ' + DIR);
  const files = listFiles(DIR);
  console.log('VPN_CHECK files=' + files.length + ' ' + files.join(','));
  const entry = pickEntry(files);
  if (!entry) fail('no python entry file in ' + DIR + ' (looked for ' + ENTRY_HINTS.join(',') + ')');
  console.log('VPN_ENTRY ' + entry);

  const py = findPython();
  if (!py) fail('no python on this machine');

  // Something else already on the port is an environment problem, not the program's fault: say which one it is.
  if (await waitPort('127.0.0.1', PORT, 500)) fail('VPN_PORT_BUSY: something was already listening on 127.0.0.1:' + PORT + ' before the program started');

  const origin = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain', 'content-length': BODY.length, connection: 'close' });
    res.end(BODY);
  });
  await new Promise((r) => origin.listen(0, '127.0.0.1', r));
  ORIGIN_PORT = origin.address().port;
  console.log('VPN_ORIGIN 127.0.0.1:' + ORIGIN_PORT);

  const child = spawn(py, [path.join(DIR, entry)], { cwd: DIR, stdio: ['ignore', 'pipe', 'pipe'] });
  let serverOut = '';
  child.stdout.on('data', (d) => { serverOut += d.toString(); });
  child.stderr.on('data', (d) => { serverOut += d.toString(); });
  let exited = null;
  child.on('exit', (code) => { exited = code === null ? 'signal' : code; });

  const up = await waitPort('127.0.0.1', PORT, 20000);
  console.log('VPN_SERVER_UP ' + up + (exited !== null ? ' (the program exited with ' + exited + ')' : ''));
  if (!up) {
    console.log('VPN_SERVER_OUTPUT_BEGIN\n' + serverOut.slice(0, 3000) + '\nVPN_SERVER_OUTPUT_END');
    child.kill();
    origin.close();
    const cause0 = explainFailure({ errors: [], serverOut, exited });
    if (cause0) console.log(cause0);
    fail('nothing is listening on 127.0.0.1:' + PORT + ' after 20 s');
  }

  let failures = 0;
  const connectErrors = [];
  for (let i = 1; i <= 3; i++) {
    const payload = Buffer.from('GET / HTTP/1.1\r\nHost: origin\r\nConnection: close\r\n\r\n');
    try {
      const r = await throughProxy(payload);
      const text = r.out.toString('utf8');
      const ok = text.includes(BODY);
      console.log('VPN_CONNECT_' + i + ' rep=' + r.rep + ' bytes=' + r.out.length + ' ms=' + r.ms + ' body_match=' + ok);
      if (!ok) { failures++; console.log('VPN_BODY_' + i + '_BEGIN\n' + text.slice(0, 400) + '\nVPN_BODY_' + i + '_END'); }
    } catch (e) {
      failures++;
      connectErrors.push(String((e && e.message) || e));
      console.log('VPN_CONNECT_' + i + ' error=' + String((e && e.message) || e));
    }
  }

  child.kill();
  origin.close();
  if (failures) {
    console.log('VPN_SERVER_OUTPUT_BEGIN\n' + serverOut.slice(0, 3000) + '\nVPN_SERVER_OUTPUT_END');
    const cause = explainFailure({ errors: connectErrors, serverOut, exited });
    if (cause) console.log(cause);
    fail(failures + ' of 3 tunneled requests did not come back');
  }
  console.log('VPN_LIMIT userspace SOCKS5 tunnel over TCP only; no TUN device, no encryption, no admin, no kernel VPN');
  console.log('VPN_RESULT PASS 3/3 requests came back through the tunnel');
}

main().catch((e) => fail(String((e && e.stack) || e).slice(0, 600)));
