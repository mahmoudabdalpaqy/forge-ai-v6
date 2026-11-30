import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createForgeRuntime } from '../helpers/fixtures.js';

test('index.html iframe sandbox denies allow-same-origin and allow-popups', () => {
  const html = fs.readFileSync(path.join(process.cwd(), 'index.html'), 'utf8');
  const m = html.match(/<iframe[^>]+id=["']frame["'][^>]*>/i);
  assert.ok(m, 'Preview #frame iframe must exist in index.html');
  const tag = m[0];
  const sb = (tag.match(/sandbox=["']([^"']+)["']/i) || [])[1] || '';
  assert.equal(/\ballow-same-origin\b/i.test(sb), false, 'Must NEVER enable allow-same-origin on preview iframe');
  assert.equal(/\ballow-popups\b/i.test(sb), false, 'allow-popups should be removed from preview iframe');
  assert.ok(/\ballow-scripts\b/i.test(sb), 'allow-scripts must remain enabled for JS apps/games');
  assert.match(tag, /referrerpolicy=["']no-referrer["']/i);
});

test('sandboxTargetOrigin uses explicit parent origin instead of wildcard when non-null', () => {
  const rt = createForgeRuntime({ origin: 'https://forge.example' });
  try {
    assert.equal(rt.run('sandboxTargetOrigin()'), 'https://forge.example');
  } finally {
    rt.destroy();
  }
});

test('sandboxRun rejects invalid session IDs, wrong tokens, wrong source/origin, malformed schemas, and late messages, and cleans up', async () => {
  const rt = createForgeRuntime({ origin: 'https://forge.example' });
  try {
    let capturedMeta = null;
    const p = rt.run(`sandboxRun((hook, meta) => {
      globalThis.__lastMeta = meta;
      return hook + '<h1>Hi</h1>';
    }, 80)`);

    capturedMeta = rt.ctx.__lastMeta;
    assert.ok(capturedMeta && capturedMeta.id && capturedMeta.token);
    assert.equal(capturedMeta.targetOrigin, 'https://forge.example');

    const iframes = rt.document.body.querySelectorAll('iframe');
    const activeFrame = iframes[iframes.length - 1];
    assert.equal(activeFrame.sandbox, 'allow-scripts');
    const validSource = activeFrame.contentWindow;
    const wrongSource = { postMessage() {} };

    // 1. Wrong session ID -> rejected
    rt.ctx.dispatchWindowEvent('message', {
      source: validSource,
      origin: 'null',
      data: { fid: 'wrong-id', token: capturedMeta.token, type: 'log', m: 'spoof-id' },
    });

    // 2. Wrong token -> rejected
    rt.ctx.dispatchWindowEvent('message', {
      source: validSource,
      origin: 'null',
      data: { fid: capturedMeta.id, token: 'wrong-tok', type: 'log', m: 'spoof-tok' },
    });

    // 3. Wrong source window -> rejected
    rt.ctx.dispatchWindowEvent('message', {
      source: wrongSource,
      origin: 'null',
      data: { fid: capturedMeta.id, token: capturedMeta.token, type: 'log', m: 'spoof-src' },
    });

    // 4. Unexpected origin -> rejected
    rt.ctx.dispatchWindowEvent('message', {
      source: validSource,
      origin: 'https://attacker.example',
      data: { fid: capturedMeta.id, token: capturedMeta.token, type: 'log', m: 'spoof-origin' },
    });

    // 5. Malformed message structure / invalid type / non-string m -> rejected
    for (const badData of [
      null,
      'string-payload',
      [1, 2, 3],
      { fid: capturedMeta.id, token: capturedMeta.token, type: 'eval', m: 'bad-type' },
      { fid: capturedMeta.id, token: capturedMeta.token, type: 'log', m: { nested: 1 } },
    ]) {
      rt.ctx.dispatchWindowEvent('message', { source: validSource, origin: 'null', data: badData });
    }

    // 6. Valid message -> accepted
    rt.ctx.dispatchWindowEvent('message', {
      source: validSource,
      origin: 'null',
      data: { fid: capturedMeta.id, token: capturedMeta.token, type: 'log', m: 'legit-hello' },
    });

    const out = await p;
    assert.deepEqual(Array.from(out), ['legit-hello']);

    // 7. Listener and iframe must be cleaned up after timeout/completion; late message must be ignored
    assert.equal((rt.winListeners.get('message') || []).length, 0, 'Message listener must be removed after session ends');
    rt.ctx.dispatchWindowEvent('message', {
      source: validSource,
      origin: 'null',
      data: { fid: capturedMeta.id, token: capturedMeta.token, type: 'log', m: 'late-msg' },
    });
    assert.deepEqual(Array.from(out), ['legit-hello']);
  } finally {
    rt.destroy();
  }
});

test('Concurrent sandboxRun sessions remain isolated and resolve independently on done signal', async () => {
  const rt = createForgeRuntime({ origin: 'https://forge.example' });
  try {
    const p1 = rt.run(`sandboxRun((h, m) => { globalThis.__m1 = m; return h; }, 500, { doneSignal: 'DONE1' })`);
    const p2 = rt.run(`sandboxRun((h, m) => { globalThis.__m2 = m; return h; }, 500, { doneSignal: 'DONE2' })`);

    const frames = rt.document.body.querySelectorAll('iframe');
    const f1 = frames[frames.length - 2];
    const f2 = frames[frames.length - 1];
    const m1 = rt.ctx.__m1;
    const m2 = rt.ctx.__m2;

    // Cross-session delivery attempt (f1 sending m2's credentials) must be rejected
    rt.ctx.dispatchWindowEvent('message', {
      source: f1.contentWindow,
      origin: 'null',
      data: { fid: m2.id, token: m2.token, type: 'log', m: 'cross-session' },
    });

    rt.ctx.dispatchWindowEvent('message', {
      source: f2.contentWindow,
      origin: 'null',
      data: { fid: m2.id, token: m2.token, type: 'log', m: 'from-2' },
    });
    rt.ctx.dispatchWindowEvent('message', {
      source: f2.contentWindow,
      origin: 'null',
      data: { fid: m2.id, token: m2.token, type: 'done', m: 'DONE2' },
    });

    rt.ctx.dispatchWindowEvent('message', {
      source: f1.contentWindow,
      origin: 'null',
      data: { fid: m1.id, token: m1.token, type: 'log', m: 'from-1' },
    });
    rt.ctx.dispatchWindowEvent('message', {
      source: f1.contentWindow,
      origin: 'null',
      data: { fid: m1.id, token: m1.token, type: 'done', m: 'DONE1' },
    });

    const [r1, r2] = await Promise.all([p1, p2]);
    assert.deepEqual(Array.from(r1), ['from-1', 'DONE1']);
    assert.deepEqual(Array.from(r2), ['from-2', 'DONE2']);
    assert.equal((rt.winListeners.get('message') || []).length, 0);
  } finally {
    rt.destroy();
  }
});
