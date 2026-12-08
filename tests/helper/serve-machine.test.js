// The page has to know how much memory the machine has before it can ask a local model for a window that fits. The browser
// cannot say: navigator.deviceMemory is capped at 8 by the spec, so an 8 GB laptop and a 16 GB runner both report 8. The
// helper that serves this page runs on the machine itself, so it is the one place that can answer, and it answers with
// numbers only - no paths, no names, nothing about the user.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createRequire } from 'node:module';
const { create } = createRequire(import.meta.url)('../../helper/forge-serve.cjs');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fs-serve-'));
fs.writeFileSync(path.join(tmp, 'index.html'), '<!doctype html><title>forge</title>');

async function serve() {
  // create() pins the Host header to the port it was given, so a free port is found first and then handed to it.
  const probe = http.createServer();
  await new Promise((r) => probe.listen(0, '127.0.0.1', r));
  const port = probe.address().port;
  await new Promise((r) => probe.close(r));
  const server = create(tmp, port);
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  return { server, port, base: `http://127.0.0.1:${port}` };
}

test('GET /machine reports the machine memory the window decision needs', async () => {
  const { server, base } = await serve();
  try {
    const r = await fetch(base + '/machine');
    assert.equal(r.status, 200);
    assert.match(String(r.headers.get('content-type')), /application\/json/);
    const j = await r.json();
    assert.equal(typeof j.totalBytes, 'number');
    assert.ok(j.totalBytes > 0, 'a machine that answers has a total');
    assert.equal(typeof j.availableBytes, 'number');
    assert.ok(j.availableBytes >= 0);
    assert.equal(typeof j.cores, 'number');
    assert.ok(j.cores >= 1);
    assert.deepEqual(Object.keys(j).sort(), ['availableBytes', 'cores', 'totalBytes'], 'numbers only: no paths, no hostname');
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test("the endpoint keeps the helper's other rules: this origin only, and read-only", async () => {
  const { server, port, base } = await serve();
  try {
    const wrongHost = await new Promise((res, rej) => {
      const rq = http.request({ host: '127.0.0.1', port, path: '/machine', method: 'GET', headers: { host: 'evil.example:' + port } }, (rs) => { rs.resume(); res(rs.statusCode); });
      rq.on('error', rej); rq.end();
    });
    assert.equal(wrongHost, 421, 'a Host header this server does not serve is refused, as it is for every other path');
    const post = await fetch(base + '/machine', { method: 'POST' });
    assert.equal(post.status, 405, 'the helper stays read-only');
    const page = await fetch(base + '/');
    assert.equal(page.status, 200, 'and the app still loads');
  } finally {
    await new Promise((r) => server.close(r));
  }
});
