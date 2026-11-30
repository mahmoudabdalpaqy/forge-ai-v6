import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createForgeRuntime } from '../helpers/fixtures.js';

const clone = v => JSON.parse(JSON.stringify(v));

test('Phase 4 Concurrency: bounded FIFO task queue, cancellation, timeout deadlock prevention, and clean recovery', async () => {
  const rt = createForgeRuntime();
  try {
    rt.run('Forge.brain.reference.registerAll()');
    await rt.run('Forge.brain.manager.activate("core.architect", { skipModelProbe: true, allowDegraded: true })');
    // Force READY state via health/model mock or run with model probe override
    rt.run(`Forge.models.registerAdapter({
      providerId: 'local-test',
      displayName: 'Local Test',
      adapterType: 'local',
      isPaid: false,
      requiresKey: false,
      capabilities: ['chat'],
      healthCheck: async () => ({ available: true, models: ['qwen2.5-coder:7b'] }),
      invoke: async req => ({ modelId: 'qwen2.5-coder:7b', content: 'OK:' + req.messages[0].content })
    })`);
    const act = clone(await rt.run('Forge.brain.manager.activate("core.architect")'));
    assert.equal(act.ok, true);
    assert.equal(act.status.state, 'ready');

    // 1. FIFO queue when maxConcurrentTasks = 1
    const order = await rt.run(`(async () => {
      const seq = [];
      const p1 = Forge.brain.manager.enqueueTask('core.architect', { taskId: 't1', taskType: 'first' }, async () => {
        await new Promise(r => setTimeout(r, 35));
        seq.push('t1');
        return 'r1';
      });
      const p2 = Forge.brain.manager.enqueueTask('core.architect', { taskId: 't2', taskType: 'second' }, async () => {
        seq.push('t2');
        return 'r2';
      });
      const snap = Forge.brain.manager.getQueueSnapshot('core.architect');
      const [r1, r2] = await Promise.all([p1, p2]);
      return { seq, snap, r1, r2, tasks: Forge.brain.manager.getTasks({ brainId: 'core.architect' }) };
    })()`);

    assert.deepEqual(Array.from(order.seq), ['t1', 't2']);
    assert.equal(order.snap.queuedCount, 1);
    assert.equal(order.r1, 'r1');
    assert.equal(order.r2, 'r2');
    const t2Entry = order.tasks.find(t => t.taskId === 't2');
    assert.equal(t2Entry.status, 'completed');
    assert.match(t2Entry.waitReason, /Waiting: brain "core\.architect" busy/);

    // 2. Cancellation of queued task via cancelTask()
    const cancelRes = await rt.run(`(async () => {
      const p1 = Forge.brain.manager.enqueueTask('core.architect', { taskId: 'hold1' }, async () => {
        await new Promise(r => setTimeout(r, 50));
        return 'done1';
      });
      const p2 = Forge.brain.manager.enqueueTask('core.architect', { taskId: 'qCancel' }, async () => 'should-not-run')
        .catch(e => ({ cancelled: true, code: e.code }));
      const cancelCall = Forge.brain.manager.cancelTask('qCancel', 'user-abort');
      const [r1, r2] = await Promise.all([p1, p2]);
      return { r1, r2, cancelCall };
    })()`);
    assert.equal(cancelRes.cancelCall.ok, true);
    assert.equal(cancelRes.r2.cancelled, true);
    assert.equal(cancelRes.r2.code, 'BRAIN_TASK_CANCELLED');

    // 3. Timeout prevents deadlock and releases active slot cleanly
    const timeoutRes = await rt.run(`(async () => {
      let errCode = null;
      try {
        await Forge.brain.manager.enqueueTask('core.architect', { taskId: 'hung', timeoutMs: 25 }, () => new Promise(() => {}));
      } catch (e) {
        errCode = e.code;
      }
      const stAfter = Forge.brain.manager.getStatus('core.architect');
      const recovered = await Forge.brain.manager.recover('core.architect');
      return { errCode, stAfter, recovered };
    })()`);
    assert.equal(timeoutRes.errCode, 'BRAIN_TASK_TIMEOUT');
    assert.equal(timeoutRes.stAfter.activeTasks, 0);
    assert.equal(timeoutRes.stAfter.state, 'failed');
    assert.equal(timeoutRes.recovered.status.state, 'ready');
  } finally {
    rt.destroy();
  }
});

test('Phase 4 Model Gateway: real HTTP/TCP loopback server integration, capacity pooling, timeouts, and zero cloud fallback', async () => {
  let reqCount = 0;
  let serverMode = 'ok';

  const srv = http.createServer(async (req, res) => {
    if (req.url === '/v1/models') {
      if (serverMode === 'error500') {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'daemon crash' }));
        return;
      }
      if (serverMode === 'malformed') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{not-json');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'qwen2.5-coder:7b' }] }));
      return;
    }

    if (req.url === '/v1/chat/completions') {
      reqCount++;
      if (serverMode === 'error500') {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'completion daemon error' }));
        return;
      }
      if (serverMode === 'slow') {
        setTimeout(() => {
          if (!res.writableEnded) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ model: 'qwen2.5-coder:7b', choices: [{ message: { content: 'late' } }] }));
          }
        }, 400);
        return;
      }
      await new Promise(r => setTimeout(r, 25));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        model: 'qwen2.5-coder:7b',
        choices: [{ message: { content: 'LOOPBACK_OK_' + reqCount } }],
        usage: { total_tokens: 12 },
      }));
      return;
    }

    res.writeHead(404);
    res.end('Not found');
  });

  await new Promise(resolve => srv.listen(0, '127.0.0.1', resolve));
  const addr = srv.address();
  const baseUrl = `http://127.0.0.1:${addr.port}/v1/chat/completions`;

  // Use real Node fetch against real loopback HTTP socket
  const rt = createForgeRuntime({ fetch: globalThis.fetch });
  try {
    rt.run(`Forge.state.cfg.eps = [
      { kind: 'ollama', url: ${JSON.stringify(baseUrl)}, model: 'qwen2.5-coder:7b', on: true },
      { kind: 'gemini', model: 'gemini-2.5-flash', on: true }
    ]`);
    rt.run('Forge.security.setApiKey("gemini", "AIzaFakeCloudKeyForTest1234567890")');

    // 1. Discover local endpoints + real HTTP testConnection
    const discovered = clone(rt.run('Forge.models.discoverLocalEndpoints()'));
    assert.ok(discovered.some(d => d.providerId === 'ollama' && d.baseUrl === baseUrl));

    const conn = clone(await rt.run(`Forge.models.testConnection('ollama', { url: ${JSON.stringify(baseUrl)} })`));
    assert.equal(conn.ok, true);
    assert.equal(conn.modelId, 'qwen2.5-coder:7b');
    assert.match(conn.ping.content, /^LOOPBACK_OK_/);

    // 2. Shared single local model capacity pool (maxConcurrent = 1): second request waits cleanly
    rt.run('Forge.models.setProviderMaxConcurrent("ollama", 1)');
    const dual = clone(await rt.run(`Promise.all([
      Forge.models.invoke({ providerId: 'ollama', config: { url: ${JSON.stringify(baseUrl)} }, messages: [{ role: 'user', content: 'A' }] }),
      Forge.models.invoke({ providerId: 'ollama', config: { url: ${JSON.stringify(baseUrl)} }, messages: [{ role: 'user', content: 'B' }] })
    ])`));
    assert.equal(dual[0].ok, true);
    assert.equal(dual[1].ok, true);
    assert.equal(dual[1].waitedForSlot, true);

    // 3. HTTP 500 error blocks automatic fallback to Gemini cloud adapter
    serverMode = 'error500';
    const failNoFallback = clone(await rt.run(`Forge.models.invoke({
      preferLocal: true,
      allowCloudFallback: false,
      config: { url: ${JSON.stringify(baseUrl)} },
      messages: [{ role: 'user', content: 'test' }]
    })`));
    assert.equal(failNoFallback.ok, false);

    // 4. Malformed JSON response handled cleanly without throwing
    serverMode = 'malformed';
    const healthBadJson = clone(await rt.run(`Forge.models.checkHealth('ollama', { url: ${JSON.stringify(baseUrl)} })`));
    assert.equal(healthBadJson.available, false);

    // 5. Timeout / AbortController cancellation over real HTTP socket
    serverMode = 'slow';
    const abortedRes = clone(await rt.run(`(async () => {
      const ac = new AbortController();
      setTimeout(() => ac.abort('client-timeout'), 30);
      return Forge.models.invoke({
        providerId: 'ollama',
        signal: ac.signal,
        config: { url: ${JSON.stringify(baseUrl)} },
        messages: [{ role: 'user', content: 'slow' }]
      });
    })()`));
    assert.equal(abortedRes.ok, false);

    // 6. Connection refused against unused loopback port
    const closedHealth = clone(await rt.run(`Forge.models.checkHealth('ollama', { url: 'http://127.0.0.1:1/v1/chat/completions' })`));
    assert.equal(closedHealth.available, false);
    assert.ok(closedHealth.error);
  } finally {
    rt.destroy();
    await new Promise(resolve => srv.close(resolve));
  }
});
