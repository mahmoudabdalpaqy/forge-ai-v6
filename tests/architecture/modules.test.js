import test from 'node:test';
import assert from 'node:assert/strict';
import { createForgeRuntime } from '../helpers/fixtures.js';

const EXPECTED_MODULES = [
  'core/forge-bus',
  'core/forge-storage',
  'core/forge-state',
  'app',
  'app2',
  'app3',
  'app4',
  'app5',
  'app6',
  'app7',
  'app8',
  'app9',
  'app10',
  'app11',
  'app12',
  'app13',
  'app14',
  'app15',
  'core/forge-engine',
  'core/forge-hardening',
  'core/forge-tools',
  'core/forge-agent',
  'core/forge-helper-client',
  'core/forge-roles',
  'app16',
];

test('all core and feature modules register cleanly with layer and exports metadata', () => {
  const rt = createForgeRuntime();
  try {
    const list = rt.run('Forge.modules.list()');
    const names = Array.from(list, m => m.name);
    for (const expected of EXPECTED_MODULES) {
      assert.ok(names.includes(expected), `Missing registered module: ${expected}`);
      const entry = rt.run(`Forge.modules.get(${JSON.stringify(expected)})`);
      assert.ok(entry && typeof entry.layer === 'string' && entry.layer.length > 0);
      assert.ok(typeof entry.responsibility === 'string' && entry.responsibility.length > 0);
      assert.ok(Array.isArray(entry.exports));
    }
    assert.ok(rt.run('typeof Forge.ai.ask === "function"'));
    assert.ok(rt.run('typeof Forge.preview.assemble === "function" && typeof Forge.preview.clickTest === "function"'));
    assert.ok(rt.run('typeof Forge.workflow.gateCheck === "function" && typeof Forge.workflow.qadd === "function"'));
  } finally {
    rt.destroy();
  }
});

test('Forge.events handles on/once/off/emit and isolates listener exceptions', () => {
  const rt = createForgeRuntime();
  try {
    const out = rt.run(`(() => {
      const seen = [];
      let onceCount = 0;
      const off = Forge.events.on('test:evt', p => seen.push('a:' + p.v));
      Forge.events.on('test:evt', () => { throw new Error('listener boom'); });
      Forge.events.on('test:evt', p => seen.push('b:' + p.v));
      Forge.events.once('test:evt', p => { onceCount++; seen.push('once:' + p.v); });

      const delivered1 = Forge.events.emit('test:evt', { v: 1 });
      off();
      const delivered2 = Forge.events.emit('test:evt', { v: 2 });

      const errs = Forge.errors.getLog();
      return {
        seen,
        onceCount,
        delivered1,
        delivered2,
        remaining: Forge.events.listenerCount('test:evt'),
        hasListenerErr: errs.some(e => e.code === 'EVENT_LISTENER_ERROR'),
      };
    })()`);

    assert.deepEqual(Array.from(out.seen), ['a:1', 'b:1', 'once:1', 'b:2']);
    assert.equal(out.onceCount, 1);
    assert.equal(out.delivered1, 3);
    assert.equal(out.delivered2, 1);
    assert.equal(out.remaining, 2);
    assert.equal(out.hasListenerErr, true);
  } finally {
    rt.destroy();
  }
});

test('Forge.errors normalizes errors, caps ring buffer at 50, and redacts API keys', () => {
  const rt = createForgeRuntime();
  try {
    const res = rt.run(`(() => {
      Forge.errors.clearLog();
      const ep = { kind: 'gemini', model: 'gemini-2.5-flash' };
      Forge.security.setApiKey(ep, 'AIzaSyTestSecretKeyValue1234567890');
      Forge.errors.record(new Error('Request failed with AIzaSyTestSecretKeyValue1234567890 and Bearer tok_secret_987654'), 'API_FAIL');
      for (let i = 0; i < 60; i++) {
        Forge.errors.record('err-' + i, 'LOOP_ERR');
      }
      const log = Forge.errors.getLog();
      const first = Forge.errors.normalizeError('plain error', 'CUSTOM_CODE', { step: 1 });
      return {
        len: log.length,
        hasSecret: JSON.stringify(log).includes('AIzaSyTestSecretKeyValue1234567890') || JSON.stringify(log).includes('tok_secret_987654'),
        normName: first.name,
        normCode: first.code,
        normRecoverable: first.recoverable,
      };
    })()`);

    assert.equal(res.len, 50);
    assert.equal(res.hasSecret, false);
    assert.equal(res.normName, 'ForgeError');
    assert.equal(res.normCode, 'CUSTOM_CODE');
    assert.equal(res.normRecoverable, true);
  } finally {
    rt.destroy();
  }
});

test('Forge.storage, idbPut/idbGet, and Forge.dom.downloadBlob work reliably and safely', async () => {
  const rt = createForgeRuntime({
    localStorage: { 'forge.broken': '{invalid-json' },
  });
  try {
    const syncOut = rt.run(`(() => {
      const bad = Forge.storage.readJson('forge.broken', { ok: false });
      const wrote = Forge.storage.writeJson('forge.good', { a: 1, b: 'two' });
      const good = Forge.storage.readJson('forge.good', null);
      const url = Forge.dom.downloadBlob('sample.json', '{"hello":1}', 'application/json');
      return { bad, wrote, good, url };
    })()`);

    assert.deepEqual(JSON.parse(JSON.stringify(syncOut.bad)), { ok: false });
    assert.equal(syncOut.wrote, true);
    assert.deepEqual(JSON.parse(JSON.stringify(syncOut.good)), { a: 1, b: 'two' });
    assert.ok(syncOut.url.startsWith('blob:mock-'));
    assert.equal(rt.createdBlobs.length, 1);
    assert.equal(rt.createdBlobs[0].textContent, '{"hello":1}');

    const idbVal = await rt.run(`(async () => {
      await Forge.storage.idbPut('testKey', { n: 42 });
      return await Forge.storage.idbGet('testKey');
    })()`);
    assert.deepEqual(JSON.parse(JSON.stringify(idbVal)), { n: 42 });
  } finally {
    rt.destroy();
  }
});

test('Forge.state synchronizes mutations and emits state events', () => {
  const rt = createForgeRuntime();
  try {
    const out = rt.run(`(() => {
      const fired = [];
      Forge.events.on('files:changed', p => fired.push(['files', p.count, p.reason]));
      Forge.events.on('hist:changed', p => fired.push(['hist', p.count]));
      Forge.events.on('mem:changed', p => fired.push(['mem', p.length]));
      Forge.events.on('ui:busy', p => fired.push(['busy', p.busy]));

      Forge.state.setFiles({ '/index.html': '<h1>Hi</h1>', '__proto__': { polluted: true } }, 'unit');
      Forge.state.setHist([{ role: 'user', content: 'Build' }, { role: 'system', content: 'ignored' }], 'unit');
      Forge.state.setMem('Rule with AIzaSySecretKey123456789012345');
      Forge.state.setBusy(true);
      Forge.state.setBusy(false);

      return {
        summary: Forge.state.getSummary(),
        filesKeys: Object.keys(Forge.state.files),
        mem: Forge.state.mem,
        fired,
      };
    })()`);

    assert.equal(out.summary.fileCount, 1);
    assert.equal(out.summary.histCount, 1);
    assert.equal(out.summary.busy, false);
    assert.deepEqual(Array.from(out.filesKeys), ['index.html']);
    assert.ok(!out.mem.includes('AIzaSySecretKey123456789012345'));
    assert.ok(out.mem.includes('[REDACTED]'));
    assert.equal(out.fired.length, 5);
  } finally {
    rt.destroy();
  }
});

test('Forge.ui settings panels render in deterministic order without duplication across re-renders', () => {
  const rt = createForgeRuntime();
  try {
    const res = rt.run(`(() => {
      const panels = Forge.ui.getSettingsPanels().map(p => ({ id: p.id, order: p.order }));
      settings();
      settings();
      const box = document.querySelector('#setbox');
      const cpBoxes = box.querySelectorAll('#cpbox').length;
      const qBoxes = box.querySelectorAll('#qbox').length;
      const qImps = box.querySelectorAll('#qimp').length;
      const mems = box.querySelectorAll('#memt').length;
      const orderIds = box.children
        .map(c => c.id || (c.querySelector('#memt') ? 'memory' : (c.textContent && (c.textContent.includes('Providers') || c.textContent.includes('المزوّدون')) ? 'providers' : '')))
        .filter(Boolean);
      return { panels, cpBoxes, qBoxes, qImps, mems, orderIds };
    })()`);

    assert.deepEqual(
      Array.from(res.panels, p => p.id),
      ['checkpoints', 'step-queue', 'spec-queue-import', 'project-memory', 'providers-status', 'saved-copy', 'step-backups']
    );
    assert.equal(res.cpBoxes, 1);
    assert.equal(res.qBoxes, 1);
    assert.equal(res.qImps, 1);
    assert.equal(res.mems, 1);
    assert.deepEqual(Array.from(res.orderIds), ['cpbox', 'qbox', 'memory', 'providers']);
  } finally {
    rt.destroy();
  }
});

test('the backups panel is registered now that the snapshot store reads through the step switch', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync('core/forge-persistence-boot.js', 'utf8');
  const live = src.split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
  assert.ok(/registerBackupPanel\s*\(\s*P\s*\)\s*;/.test(live), 'registerBackupPanel(P) ships in the same commit as the launcher and the switch, as its own comment required');
  assert.ok(src.includes('function registerBackupPanel'), 'the code is kept');
});
