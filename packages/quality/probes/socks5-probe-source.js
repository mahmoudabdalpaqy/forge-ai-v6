// The SOCKS5 probe's own program, kept as source text because the page has no sockets and the probe has to run natively.
//
// Why a string: the gate runs in the page. A page cannot open a TCP connection, so the only way to exercise a program that
// implements SOCKS5 is to write a probe next to it and run both through the computer helper (helper/forge-helper.cjs). The
// helper writes files from text, so the probe is text.
//
// The client below is the one the benchmark uses (scripts/vpn-benchmark.mjs): the same greeting, the same CONNECT, the same
// rule that the origin's body must come back through the tunnel. Runs 47648982162 and 47654663970 wrote echo servers and it
// said so; runs 47652633806 and 47652639003 got the framing wrong and it said which way. A probe that only checks "bytes
// came back" would have passed the echo servers, so the body is the assertion.

/** @type {string} a complete CommonJS program; run it with `node`, pass --entry, --port, optional --interpreter */
export const SOCKS5_PROBE_SOURCE = String.raw`'use strict';
const net = require('node:net');
const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');

const BODY = Buffer.from('FORGE-PROBE-OK ' + 'x'.repeat(48));
const args = process.argv.slice(2);
const opt = (name, dflt) => { const i = args.indexOf('--' + name); return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : dflt; };
const entry = opt('entry');
const port = Number(opt('port', '1080'));
const interpreter = opt('interpreter');
const START_MS = Number(opt('start-ms', '20000'));
const CONNECT_MS = Number(opt('timeout-ms', '15000'));

function say(line) { process.stdout.write(line + '\n'); }
function finish(code, line) { say(line); process.exit(code); }

const waitPort = (host, p, ms) => new Promise((resolve) => {
  const deadline = Date.now() + ms;
  const tick = () => {
    const s = net.connect({ host, port: p });
    s.once('connect', () => { s.destroy(); resolve(true); });
    s.once('error', () => { s.destroy(); if (Date.now() > deadline) resolve(false); else setTimeout(tick, 200); });
  };
  tick();
});

function portFree(host, p) {
  return new Promise((resolve) => {
    const s = net.connect({ host, port: p });
    s.once('connect', () => { s.destroy(); resolve(false); });
    s.once('error', () => { s.destroy(); resolve(true); });
  });
}

// One SOCKS5 CONNECT, then the payload over the tunnel. Resolves with what the origin sent back.
function throughProxy(payload, originPort) {
  return new Promise((resolve, reject) => {
    const sock = net.connect({ host: '127.0.0.1', port });
    let stage = 'greeting';
    let buf = Buffer.alloc(0);
    let out = Buffer.alloc(0);
    const timer = setTimeout(() => { sock.destroy(); reject(new Error('timeout in stage ' + stage)); }, CONNECT_MS);
    const done = (err) => { clearTimeout(timer); sock.destroy(); err ? reject(err) : resolve({ out }); };
    sock.on('connect', () => sock.write(Buffer.from([5, 1, 0])));
    sock.on('error', (e) => done(e));
    sock.on('end', () => done(stage === 'tunnel' ? null : new Error('the proxy closed during ' + stage)));
    sock.on('close', () => done(stage === 'tunnel' ? null : new Error('the proxy closed during ' + stage)));
    sock.on('data', (chunk) => {
      if (stage === 'tunnel') { out = Buffer.concat([out, chunk]); return; }
      buf = Buffer.concat([buf, chunk]);
      if (stage === 'greeting') {
        if (buf.length < 2) return;
        if (buf[0] !== 5 || buf[1] !== 0) return done(new Error('the proxy refused the no-auth method: ' + buf.slice(0, 2).toString('hex')));
        buf = buf.slice(2);
        sock.write(Buffer.from([5, 1, 0, 1, 127, 0, 0, 1, (originPort >> 8) & 0xff, originPort & 0xff]));
        stage = 'reply';
      }
      if (stage === 'reply') {
        if (buf.length < 4) return;
        const rep = buf[1];
        if (rep !== 0) return done(new Error('CONNECT was refused, reply code ' + rep));
        const at = buf[3];
        let need;
        if (at === 1) need = 10;
        else if (at === 4) need = 22;
        else if (at === 3) need = 4 + 1 + (buf[4] || 0) + 2;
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

function spawnProgram() {
  const ext = path.extname(entry).toLowerCase();
  const tries = interpreter ? [[interpreter, [entry]]] : ext === '.py' ? [['python3', [entry]], ['python', [entry]]] : [['node', [entry]]];
  let idx = 0;
  let child = null;
  let output = '';
  const start = () => {
    if (idx >= tries.length) return null;
    const [program, argv] = tries[idx];
    try { child = spawn(program, argv, { cwd: process.cwd(), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }); }
    catch (e) { idx++; return start(); }
    child.stdout.on('data', (d) => { output += String(d); });
    child.stderr.on('data', (d) => { output += String(d); });
    child.on('error', () => { idx++; child = start(); });
    return child;
  };
  start();
  return { get child() { return child; }, get output() { return output; }, tried: () => tries.slice(0, idx + 1).map((t) => t[0]) };
}

async function main() {
  if (!entry) finish(2, 'PROBE_RESULT ERROR no entry file was given');
  if (!Number.isInteger(port) || port <= 0 || port > 65535) finish(2, 'PROBE_RESULT ERROR no usable port was given');
  if (!(await portFree('127.0.0.1', port))) finish(2, 'PROBE_RESULT ERROR port ' + port + ' was already in use before the program started (not the program\'s fault)');

  const origin = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain', 'content-length': BODY.length, connection: 'close' });
    res.end(BODY);
  });
  await new Promise((r) => origin.listen(0, '127.0.0.1', r));
  const originPort = origin.address().port;
  say('PROBE_ORIGIN 127.0.0.1:' + originPort);

  const prog = spawnProgram();
  const up = await waitPort('127.0.0.1', port, START_MS);
  if (!up) {
    const tail = prog.output.trim().split('\n').slice(-3).join(' | ').slice(0, 300);
    if (prog.child) { try { prog.child.kill(); } catch (e) {} }
    origin.close();
    finish(1, 'PROBE_RESULT FAIL the program never accepted a connection on 127.0.0.1:' + port + (tail ? ' (it printed: ' + tail + ')' : ''));
  }
  say('PROBE_SERVER_UP true');

  let ok = 0;
  const reasons = [];
  for (let i = 1; i <= 3; i++) {
    try {
      const r = await throughProxy(Buffer.from('GET / HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n'), originPort);
      if (r.out.includes(BODY)) { ok++; say('PROBE_CONNECT_' + i + ' ok ' + r.out.length + ' bytes through the tunnel'); }
      else { const why = 'the tunnel came back without the origin body (' + r.out.length + ' bytes)'; reasons.push(why); say('PROBE_CONNECT_' + i + ' error=' + why); }
    } catch (e) {
      const why = String((e && e.message) || e).slice(0, 200);
      reasons.push(why);
      say('PROBE_CONNECT_' + i + ' error=' + why);
    }
  }
  if (prog.child) { try { prog.child.kill(); } catch (e) {} }
  origin.close();
  if (ok === 3) finish(0, 'PROBE_RESULT PASS 3 of 3 tunneled requests came back');
  finish(1, 'PROBE_RESULT FAIL ' + (3 - ok) + ' of 3 tunneled requests did not come back' + (reasons.length ? ': ' + reasons[0] : ''));
}

main().catch((e) => finish(2, 'PROBE_RESULT ERROR ' + String((e && e.message) || e).slice(0, 200)));
`;
