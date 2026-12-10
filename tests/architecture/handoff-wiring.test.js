// P4 slice 8: the app produces and consumes handoff envelopes, against the live ports, files and guard.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createForgeRuntime } from '../helpers/fixtures.js';

/** A runtime with the reference brains registered and a file to hand over. */
const seeded = () => {
  const rt = createForgeRuntime();
  const F = rt.ctx.Forge;
  F.brain.reference.registerAll({ skipPersist: true });
  F.brainsPorts.sync();
  F.state.setFiles({ 'src/plan.json': '{"steps":[]}' });
  return { rt, F };
};

test('P4 slice 8: the app produces a valid envelope from live facts, and the receiver accepts it once the guard allows', () => {
  const { rt, F } = seeded();
  try {
    const made = F.handoff.produce({
      from: { role: 'brain', brainId: 'core.architect', version: '1.0.0' },
      to: { role: 'brain', brainId: 'spec.reviewer', version: '1.0.0' },
      intent: 'review the plan',
      refs: ['src/plan.json'],
      scopes: ['src/plan.json'],
      requestedAction: 'code.review',
    });
    assert.equal(made.ok, true, JSON.stringify(made.errors || made));
    assert.equal(made.envelope.from.checksum, F.brainsPorts.get('core.architect').checksum);
    assert.match(made.envelope.inputs.hashes['src/plan.json'], /^[0-9a-f]{64}$/);
    // Default-deny: the receiver refuses, because the guard has granted nothing for handoffs.
    const refused = F.handoff.accept(made.envelope);
    assert.equal(refused.ok, false);
    assert.equal(refused.code, 'E_HANDOFF_REFUSED');
    assert.match(refused.reason, /Default-deny|permission/i);
    // Granted, the same envelope is accepted.
    assert.equal(F.handoff.grant().ok, true);
    const accepted = F.handoff.accept(made.envelope);
    assert.equal(accepted.ok, true, JSON.stringify(accepted));
    assert.equal(accepted.decision.checks.broker, 'allowed');
    // With a parent, the delegation rules run too: the same envelope inside its own scopes and budget is allowed.
    const chained = F.handoff.accept(made.envelope, { parent: made.envelope });
    assert.equal(chained.ok, true, JSON.stringify(chained));
    assert.equal(chained.decision.checks.scopes, 'ok');
    assert.equal(chained.decision.checks.budget, 'ok');
  } finally { rt.destroy(); }
});

test('P4 slice 8: a tampered or unreadable envelope is refused before any decision is asked for', () => {
  const { rt, F } = seeded();
  try {
    F.handoff.grant();
    const made = F.handoff.produce({
      from: { role: 'brain', brainId: 'core.architect', version: '1.0.0' },
      to: { role: 'brain', brainId: 'spec.reviewer', version: '1.0.0' },
      intent: 'review the plan', refs: ['src/plan.json'], scopes: ['src/plan.json'], requestedAction: 'code.review',
    });
    assert.equal(made.ok, true);
    // Changed input after the handoff was written.
    F.state.setFiles({ 'src/plan.json': '{"steps":["changed"]}' });
    const changed = F.handoff.accept(made.envelope);
    assert.equal(changed.ok, false);
    assert.ok(changed.errors.some((e) => e.code === 'input-hash-mismatch'));
    F.state.setFiles({ 'src/plan.json': '{"steps":[]}' });
    // A scope that is wider than the parent envelope's is refused by the delegation rules when a parent is given.
    const widened = Object.assign({}, made.envelope, { constraints: { scopes: ['lib/other.js'], budget: {} } });
    const w = F.handoff.accept(widened, { parent: made.envelope });
    assert.equal(w.ok, false, JSON.stringify(w));
    // The envelope is refused before the delegation rules run, because its own scope is no longer the one its facts were
    // validated with; the refusal names the scope finding rather than inventing a pass.
    assert.ok((w.errors || []).some((e) => /scope/.test(e.code)) || /scope/.test(String(w.reason)), JSON.stringify(w));
    // An unknown target brain means nobody can say what it may do.
    const unknownTarget = Object.assign({}, made.envelope, { to: { role: 'brain', brainId: 'nobody.brain', version: '1.0.0' } });
    const u = F.handoff.accept(unknownTarget);
    assert.equal(u.ok, false);
    assert.ok(u.errors.some((e) => e.code === 'unknown-brain'));
  } finally { rt.destroy(); }
});

test('P4 slice 8: production refuses when a fact it needs is missing, instead of inventing one', () => {
  const { rt, F } = seeded();
  try {
    const noPort = F.handoff.produce({ from: { role: 'brain', brainId: 'not.registered', version: '1.0.0' }, to: { role: 'brain', brainId: 'spec.reviewer', version: '1.0.0' }, intent: 'x', requestedAction: 'code.review' });
    assert.equal(noPort.code, 'E_HANDOFF_NO_PORT');
    const unreadable = F.handoff.produce({ from: { role: 'brain', brainId: 'core.architect', version: '1.0.0' }, to: { role: 'brain', brainId: 'spec.reviewer', version: '1.0.0' }, intent: 'x', refs: ['src/missing.json'], requestedAction: 'code.review' });
    assert.equal(unreadable.code, 'E_HANDOFF_INPUT_UNREADABLE');
    const noAction = F.handoff.produce({ from: { role: 'brain', brainId: 'core.architect', version: '1.0.0' }, to: { role: 'brain', brainId: 'spec.reviewer', version: '1.0.0' }, intent: 'x', requestedAction: 'not.a.capability' });
    assert.equal(noAction.code, 'E_HANDOFF_INVALID');
    assert.ok(noAction.errors.some((e) => e.code === 'action-outside-capabilities'));
  } finally { rt.destroy(); }
});

test('P4 slice 8: with no collab bundle the app reports unavailable and does not throw', () => {
  const rt = createForgeRuntime();
  try {
    const F = rt.ctx.Forge;
    const saved = rt.ctx.ForgeV6Collab;
    rt.ctx.ForgeV6Collab = undefined;
    const made = F.handoff.produce({ from: { role: 'brain', brainId: 'x' }, to: { role: 'brain' }, intent: 'i', requestedAction: 'a' });
    assert.equal(made.code, 'E_HANDOFF_UNAVAILABLE');
    const acc = F.handoff.accept({});
    assert.equal(acc.code, 'E_HANDOFF_UNAVAILABLE');
    rt.ctx.ForgeV6Collab = saved;
  } finally { rt.destroy(); }
});

test('D2: starting an accepted envelope invokes the target brain once, through the model port', async () => {
  const { rt, F } = seeded();
  try {
    const made = F.handoff.produce({
      from: { role: 'brain', brainId: 'core.architect', version: '1.0.0' },
      to: { role: 'brain', brainId: 'spec.reviewer', version: '1.0.0' },
      intent: 'review the plan',
      refs: ['src/plan.json'],
      scopes: ['src/plan.json'],
      requestedAction: 'code.review',
    });
    assert.equal(made.ok, true, JSON.stringify(made.errors || made));
    assert.equal(F.handoff.grant().ok, true);
    let calls = 0;
    F.modelInvoke = (call) => { calls += 1; return Promise.resolve({ ok: true, content: 'the review', port: call && call.brain && call.brain.id }); };
    // The decision alone starts nothing: that is what accept has always done, and it still does.
    assert.equal(F.handoff.accept(made.envelope).ok, true);
    assert.equal(calls, 0, 'accept records the decision and starts nothing');
    // Starting it invokes the target port exactly once, and the answer comes back as the model port gave it.
    const started = await F.handoff.start(made.envelope);
    assert.equal(started.ok, true, JSON.stringify(started));
    assert.equal(started.started, true);
    assert.equal(calls, 1, 'one accepted envelope is one model call, not two');
    assert.equal(started.result.content, 'the review');
    assert.equal(started.result.port, 'spec.reviewer', 'the port that was invoked is the one the envelope named');
    // An invalid envelope is refused before anything is invoked.
    const invalid = await F.handoff.start({});
    assert.equal(invalid.ok, false);
    assert.equal(invalid.code, 'E_HANDOFF_INVALID');
    assert.equal(calls, 1, 'a refused envelope never reaches a model');
    // With no model port installed the start stops and says which piece is missing, instead of reporting success.
    delete F.modelInvoke;
    const stopped = await F.handoff.start(made.envelope);
    assert.equal(stopped.ok, false);
    assert.equal(stopped.code, 'E_HANDOFF_INVOKE_FAILED');
    assert.match(stopped.reason, /no model is connected/i);
    // A model call that came back refused is not a run: the gateway says state 'refused', and reporting that as started
    // would be a green over work that never happened.
    F.modelInvoke = () => Promise.resolve({ state: 'refused', code: 'E_NO_LOCAL_MODEL', reason: 'no local model answered' });
    const refused = await F.handoff.start(made.envelope);
    assert.equal(refused.ok, false, 'a refused model call is a stop');
    assert.equal(refused.code, 'E_HANDOFF_INVOKE_FAILED');
    assert.match(refused.reason, /no local model answered/);
  } finally { rt.destroy(); }
});
