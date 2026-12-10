// D2: the one sentence a person reads after accepting a handoff and running it. Pure wording, tested without a page: the model
// that answered is named when the answer carries it, an answer that names no model says so, and every way a start can stop has a
// sentence that names the missing piece instead of a code.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createForgeRuntime } from '../helpers/fixtures.js';

test('D2: the outcome sentence names the model that answered, and says so when none is named', () => {
  const rt = createForgeRuntime();
  try {
    const say = rt.ctx.Forge.handoff.outcomeLine;
    assert.equal(say({ ok: true, result: { model: 'llama3:8b' } }, 'en'), 'The brain ran through llama3:8b.');
    assert.equal(say({ ok: true, result: { provider: 'scripted' } }, 'en'), 'The brain ran through scripted.');
    assert.match(say({ ok: true, result: {} }, 'en'), /names no model/);
    // The gateway answers with the route it took, so a served answer names the model from there too.
    assert.equal(say({ ok: true, result: { state: 'served', via: { where: 'local', provider: 'ollama', model: 'scripted:1b' } } }, 'en'), 'The brain ran through scripted:1b.');
    // A served result names the model it used in servedModelId, which is the shape the gateway actually returns.
    assert.equal(say({ ok: true, result: { state: 'served', servedModelId: 'scripted:1b', requestedModelId: 'scripted:1b' } }, 'en'), 'The brain ran through scripted:1b.');
    assert.match(say({ ok: true, result: { model: 'm' } }, 'ar'), /عبر m/);
    assert.notEqual(say({ ok: true, result: { model: 'm' } }, 'ar'), say({ ok: true, result: { model: 'm' } }, 'en'));
  } finally { rt.destroy(); }
});

test('D2: every way a start stops has a sentence that names the missing piece', () => {
  const rt = createForgeRuntime();
  try {
    const say = rt.ctx.Forge.handoff.outcomeLine;
    const noModel = say({ ok: false, code: 'E_HANDOFF_INVOKE_FAILED', reason: 'brains port invoke is not wired to a model gateway yet' }, 'en');
    assert.match(noModel, /No model is connected/);
    // The card must not carry phase or slice numbers: those belong in the code comment and the report.
    assert.doesNotMatch(noModel, /\bP\d\b|slice/);
    assert.match(noModel, /Connect a model in Settings/);
    assert.doesNotMatch(noModel, /brains port invoke/, 'the port\'s internal name for itself is not shown to a person');
    // Any other cause keeps its detail: a person debugging a real model call still needs the address that refused.
    const refused = say({ ok: false, code: 'E_HANDOFF_INVOKE_FAILED', reason: 'fetch failed (P4 slice 7 wires the gateway): ECONNREFUSED 127.0.0.1:11434' }, 'en');
    assert.match(refused, /ECONNREFUSED 127\.0\.0\.1:11434/, 'a real cause keeps its detail');
    assert.doesNotMatch(refused, /slice|\bP\d\b/, 'and its phase reference is still dropped');
    assert.match(noModel, /scripted one/, 'and the sentence says what to do about it');
    assert.match(say({ ok: false, code: 'E_HANDOFF_NO_PORT', reason: 'no port for x' }, 'en'), /Nothing built here can run/);
    assert.match(say({ ok: false, code: 'E_HANDOFF_REFUSED', reason: 'Default-deny' }, 'en'), /did not start: Default-deny/);
    assert.match(say({ ok: false, code: 'E_HANDOFF_INVOKE_FAILED', reason: 'brains port invoke is not wired to a model gateway yet' }, 'ar'), /لا يوجد نموذج موصول/);
    assert.match(say({ ok: false, code: 'E_HANDOFF_INVOKE_FAILED', reason: 'r' }, 'ar'), /لم يجب أي نموذج/);
    assert.match(say({}, 'en'), /did not start/, 'a result with nothing in it still says something true');
  } finally { rt.destroy(); }
});
