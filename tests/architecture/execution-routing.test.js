// P5 slice 2: every censused effect entry point is routed through a broker decision (ADR-P5-02). Flag off by default:
// V5 behaviour unchanged. Flag on: fail closed everywhere, and the human's approve/kill channel stays unbrokered.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createForgeRuntime } from '../helpers/fixtures.js';

const on = (F) => { F.broker.wrapAll(); F.broker.enable(); };
const off = (F) => { F.broker.disable(); };

test('P5 slice 2: the helper client is routed - unknown paths refuse, ungranted permissions refuse, granted pass the broker', async () => {
  const rt = createForgeRuntime();
  try {
    const F = rt.ctx.Forge;
    assert.equal(F.broker.permissionForHelperPath('/fs/write'), 'file.write');
    assert.equal(F.broker.permissionForHelperPath('/fs/read'), 'file.read');
    assert.equal(F.broker.permissionForHelperPath('/run'), 'terminal.execute');
    assert.equal(F.broker.permissionForHelperPath('/evil'), null, 'an unmapped helper path has no permission and must refuse');
    on(F);
    await assert.rejects(() => F.helper.call('/evil', {}), /blocked by the policy broker: unknown helper path/);
    await assert.rejects(() => F.helper.call('/fs/read', { path: 'x' }), /blocked by the policy broker/);
    await assert.rejects(() => F.helper.run('node', ['-v']), /blocked by the policy broker/);
    // Granted, the call passes the broker and only then fails on the missing helper (no server in the test runtime).
    assert.equal(F.brain.permissions.grantPermission(F.broker.deciderBrainId, 'file.read', { actor: 'system' }).ok, true);
    await assert.rejects(() => F.helper.call('/fs/read', { path: 'x' }), (err) => !/blocked by the policy broker/.test(String(err && err.message || err)));
    // Off again: straight pass-through, V5 behaviour.
    off(F);
    await assert.rejects(() => F.helper.call('/evil', {}), (err) => !/blocked by the policy broker/.test(String(err && err.message || err)));
  } finally { rt.destroy(); }
});

test('P5 slice 2: the model gateway is routed on model.invoke', async () => {
  const rt = createForgeRuntime();
  try {
    const F = rt.ctx.Forge;
    on(F);
    await assert.rejects(() => F.models.invoke({ model: 'm', messages: [] }), /blocked by the policy broker/);
    assert.equal(F.brain.permissions.grantPermission(F.broker.deciderBrainId, 'model.invoke', { actor: 'system' }).ok, true);
    // After the grant the broker is not the refuser: the call reaches the gateway, which answers or fails on its own.
    const after = await F.models.invoke({ model: 'm', messages: [] }).then(
      (r) => ({ reached: true, result: r }),
      (err) => ({ reached: !/blocked by the policy broker/.test(String(err && err.message || err)), error: String(err && err.message || err) }),
    );
    assert.equal(after.reached, true, `after a grant the gateway, not the broker, answers: ${JSON.stringify(after)}`);
  } finally { rt.destroy(); }
});

test('P5 slice 2: the workspace bridge asks the guard behaviourally, and a deny is enforced', async () => {
  const rt = createForgeRuntime();
  try {
    const F = rt.ctx.Forge;
    const seen = [];
    const real = F.brain.permissions.authorize;
    F.brain.permissions.authorize = (brainId, permission, ctx) => { seen.push({ brainId, permission }); return { ok: false, reason: 'probe deny' }; };
    const res = await F.brain.project.writeFile('spec.frontend', 'probe.txt', 'content');
    assert.equal(res.ok, false, 'a denied bridge write must not write');
    assert.ok(seen.some((c) => c.permission === 'file.write' || c.permission === 'file.create'), `the bridge consulted the guard: ${JSON.stringify(seen)}`);
    F.brain.permissions.authorize = real;
  } finally { rt.destroy(); }
});

test('P5 slice 2: manager lifecycle effects refuse closed, open with a broker-local grant, and never block the stop button', async () => {
  const rt = createForgeRuntime();
  try {
    const F = rt.ctx.Forge;
    on(F);
    await assert.rejects(() => F.brain.manager.enqueueTask('spec.frontend', { type: 'probe' }), (err) => err.code === 'E_BROKER_LIFECYCLE' && /grantLifecycle/.test(err.message));
    assert.equal(F.broker.lifecycleGranted(), false);
    assert.equal(F.broker.grantLifecycle(true), true);
    // Now the broker lets it through; any remaining failure is the manager's own validation, not the broker.
    await F.brain.manager.enqueueTask('spec.frontend', { type: 'probe' }).then(
      () => {},
      (err) => assert.notEqual(err.code, 'E_BROKER_LIFECYCLE', 'after the lifecycle grant the broker is not the refuser'),
    );
    // The human's channel is never brokered: kill and approve do not carry a broker refusal even while enforcing.
    assert.equal(F.broker.grantLifecycle(false), true);
    await F.helper.kill('run-1').then(() => {}, (err) => assert.ok(!/blocked by the policy broker/.test(String(err && err.message || err))));
    await F.helper.approve('ap-1', true).then(() => {}, (err) => assert.ok(!/blocked by the policy broker/.test(String(err && err.message || err))));
    off(F);
    await F.brain.manager.enqueueTask('spec.frontend', { type: 'probe' }).then(
      () => {},
      (err) => assert.notEqual(err.code, 'E_BROKER_LIFECYCLE', 'flag off: pass-through'),
    );
  } finally { rt.destroy(); }
});
