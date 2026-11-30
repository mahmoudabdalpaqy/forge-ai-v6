import test from 'node:test';
import assert from 'node:assert/strict';
import { createForgeRuntime } from '../helpers/fixtures.js';

function makeBrainDef(overrides = {}) {
  return Object.assign({
    brainId: 'eng.architect',
    name: 'architect-brain',
    displayName: 'Architecture Brain',
    description: 'Designs modular software architecture.',
    version: '1.0.0',
    brainType: 'domain',
    category: 'architecture',
    supportedLanguages: ['javascript', 'typescript'],
    domains: ['system-design'],
    skills: ['c4-modeling'],
    capabilities: ['architecture.design', 'code.review'],
    modelRequirements: {
      preferLocal: true,
      allowCloud: false,
      preferredProviders: ['ollama'],
      fallbackPolicy: 'local-only',
    },
    toolRequirements: {
      required: ['ide-workspace'],
      optional: [],
    },
    runtimeRequirements: {
      target: 'browser-sandbox',
      isolationLevel: 'soft-sandbox',
    },
    permissionProfile: {
      permissions: ['project.read', 'file.read', 'model.invoke', 'memory.read', 'memory.write'],
    },
    inputSchema: { type: 'object', required: ['spec'] },
    outputSchema: { type: 'object', required: ['plan'] },
    lifecycleConfiguration: { maxConcurrentTasks: 1 },
  }, overrides);
}

test('Brain Lifecycle enforces explicit state transitions, refuses READY on missing runtime/model, and supports pause/resume/recover/dispose', async () => {
  const localHealthyFetch = async url => {
    if (String(url).endsWith('/models')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ data: [{ id: 'qwen2.5-coder:7b' }] }),
      };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };

  // Case 1: Model offline -> MUST refuse READY state cleanly
  const rtOffline = createForgeRuntime();
  try {
    const resOffline = await rtOffline.run(`(async () => {
      Forge.brain.registry.register(${JSON.stringify(makeBrainDef())});
      Forge.brain.permissions.grantPermissions('eng.architect', ['project.read', 'file.read', 'model.invoke']);
      await Forge.brain.manager.initialize('eng.architect');
      const act = await Forge.brain.manager.activate('eng.architect');
      let badTransCode = '';
      try {
        await Forge.brain.manager.runWithContext('eng.architect', {}, async () => 'x');
      } catch (e) {
        badTransCode = e.code;
      }
      return { actOk: act.ok, state: act.status.state, errCode: act.error && act.error.code, badTransCode };
    })()`);

    assert.equal(resOffline.actOk, false);
    assert.notEqual(resOffline.state, 'ready');
    assert.equal(resOffline.errCode, 'BRAIN_PREREQUISITE_UNAVAILABLE');
    assert.equal(resOffline.badTransCode, 'BRAIN_NOT_READY');
  } finally {
    rtOffline.destroy();
  }

  // Case 2: Runtime missing -> refuses READY -> failed
  const rtNoRuntime = createForgeRuntime({ fetch: localHealthyFetch });
  try {
    const resNoRt = await rtNoRuntime.run(`(async () => {
      Forge.brain.registry.register(${JSON.stringify(makeBrainDef({
        brainId: 'lang.cpp',
        runtimeRequirements: { target: 'external-runtime', runtimes: ['clang++'] },
      }))});
      await Forge.brain.manager.initialize('lang.cpp');
      const act = await Forge.brain.manager.activate('lang.cpp');
      return { actOk: act.ok, state: act.status.state };
    })()`);
    assert.equal(resNoRt.actOk, false);
    assert.equal(resNoRt.state, 'failed');
  } finally {
    rtNoRuntime.destroy();
  }

  // Case 3: Healthy local model -> ready -> pause -> resume -> busy/concurrency guard -> fail -> recover -> reset -> dispose
  const rtOnline = createForgeRuntime({ fetch: localHealthyFetch });
  try {
    const res = await rtOnline.run(`(async () => {
      const events = [];
      for (const ev of ['brain:initialized', 'brain:ready', 'brain:paused', 'brain:busy', 'brain:failed', 'brain:disposed']) {
        Forge.events.on(ev, p => events.push(ev + ':' + p.brainId));
      }

      Forge.brain.registry.register(${JSON.stringify(makeBrainDef())});
      Forge.brain.permissions.grantPermissions('eng.architect', ['project.read', 'file.read', 'model.invoke', 'memory.read', 'memory.write']);

      const act = await Forge.brain.manager.activate('eng.architect');
      const paused = Forge.brain.manager.pause('eng.architect', 'user-pause');
      const resumed = await Forge.brain.manager.resume('eng.architect');

      // Concurrency limit check (maxConcurrentTasks = 1)
      let releaseTask;
      const blocker = new Promise(resolve => { releaseTask = resolve; });
      const t1 = Forge.brain.manager.runWithContext('eng.architect', { taskType: 'design' }, async ctx => {
        await blocker;
        return { plan: 'ok', brain: ctx.brainId };
      });
      let concCode = '';
      try {
        await Forge.brain.manager.runWithContext('eng.architect', { taskType: 'design' }, async () => ({}));
      } catch (e) {
        concCode = e.code;
      }
      releaseTask();
      const t1Out = await t1;

      // Failure & Recovery
      let failCode = '';
      try {
        await Forge.brain.manager.runWithContext('eng.architect', {}, async () => { throw new Error('Simulated crash'); });
      } catch (e) {
        failCode = e.code;
      }
      const failedState = Forge.brain.manager.getStatus('eng.architect').state;
      const rec = await Forge.brain.manager.recover('eng.architect');
      const recoveredState = rec.status.state;

      // Dispose & illegal transition guard
      const disp = Forge.brain.manager.dispose('eng.architect');
      let illegalPauseCode = '';
      try {
        Forge.brain.manager.pause('eng.architect');
      } catch (e) {
        illegalPauseCode = e.code;
      }

      return {
        actOk: act.ok,
        pausedState: paused.state,
        resumedState: resumed.state,
        concCode,
        t1Plan: t1Out.plan,
        failCode,
        failedState,
        recoveredState,
        dispState: disp.state,
        illegalPauseCode,
        events,
      };
    })()`);

    assert.equal(res.actOk, true);
    assert.equal(res.pausedState, 'paused');
    assert.equal(res.resumedState, 'ready');
    assert.equal(res.concCode, 'BRAIN_CONCURRENCY_LIMIT');
    assert.equal(res.t1Plan, 'ok');
    assert.equal(res.failCode, 'BRAIN_EXECUTION_ERROR');
    assert.equal(res.failedState, 'failed');
    assert.equal(res.recoveredState, 'ready');
    assert.equal(res.dispState, 'disposed');
    assert.equal(res.illegalPauseCode, 'INVALID_LIFECYCLE_TRANSITION');
    assert.ok(Array.from(res.events).includes('brain:ready:eng.architect'));
    assert.ok(Array.from(res.events).includes('brain:paused:eng.architect'));
    assert.ok(Array.from(res.events).includes('brain:busy:eng.architect'));
    assert.ok(Array.from(res.events).includes('brain:failed:eng.architect'));
    assert.ok(Array.from(res.events).includes('brain:disposed:eng.architect'));
  } finally {
    rtOnline.destroy();
  }
});

test('Capability System cleanly separates Declared, Verified, and Available capabilities', async () => {
  const localHealthyFetch = async url => {
    if (String(url).endsWith('/models')) {
      return { ok: true, status: 200, json: async () => ({ data: [{ id: 'llama3.2' }] }) };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };

  const rt = createForgeRuntime({ fetch: localHealthyFetch });
  try {
    const def = makeBrainDef({
      brainId: 'qa.reviewer',
      capabilities: ['code.review', 'code.test'],
      toolRequirements: { required: ['ide-workspace', 'test-runner'] },
      permissionProfile: { permissions: ['file.read', 'model.invoke'] },
    });

    const out = await rt.run(`(async () => {
      Forge.brain.registry.register(${JSON.stringify(def)});

      // Stage 1: Registered only (default-deny: permissions not granted, test-runner not marked available, lifecycle not ready)
      const stage1 = Forge.brain.capabilities.inspectBrainCapabilities('qa.reviewer');

      // Stage 2: Grant permissions + advertise test-runner tool + activate lifecycle -> both become Available!
      Forge.brain.permissions.grantPermissions('qa.reviewer', ['file.read', 'model.invoke']);
      Forge.brain.capabilities.setToolAvailable('test-runner', true);
      await Forge.brain.manager.activate('qa.reviewer');
      const stage2 = Forge.brain.capabilities.inspectBrainCapabilities('qa.reviewer');

      // Stage 3: Take test-runner offline -> code.review remains Available while code.test drops from Available
      Forge.brain.capabilities.setToolAvailable('test-runner', false);
      const stage3 = Forge.brain.capabilities.inspectBrainCapabilities('qa.reviewer');

      return { stage1, stage2, stage3 };
    })()`);

    assert.deepEqual(Array.from(out.stage1.declared), ['code.review', 'code.test']);
    assert.deepEqual(Array.from(out.stage1.verified), ['code.review', 'code.test']);
    assert.deepEqual(Array.from(out.stage1.available), []);

    assert.deepEqual(Array.from(out.stage2.available), ['code.review', 'code.test']);
    assert.deepEqual(Array.from(out.stage3.available), ['code.review']);
  } finally {
    rt.destroy();
  }
});
