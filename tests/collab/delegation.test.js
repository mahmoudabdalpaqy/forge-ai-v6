import test from 'node:test';
import assert from 'node:assert/strict';
import { canDelegate, MAX_DELEGATION_DEPTH } from '../../packages/collab/index.js';

const parent = () => ({ constraints: { scopes: ['src/**'], budget: { tokens: 100, refs: 3 } } });
const child = (over = {}) => ({
  from: { role: 'architect' }, to: { role: 'frontend' }, intent: 'build the panel', requestedAction: 'write-file',
  constraints: { scopes: ['src/ui/a.js'], budget: { tokens: 20, refs: 1 } }, ...over,
});
const allow = () => ({ allowed: true });

test('P4 slice 3: a delegation inside the parent scopes and budget, allowed by the broker, is allowed', () => {
  const seen = [];
  const r = canDelegate({ parent: parent(), child: child(), action: 'write-file', broker: (req) => { seen.push(req); return allow(); } });
  assert.equal(r.allowed, true);
  assert.deepEqual(r.checks, { broker: 'allowed', scopes: 'ok', budget: 'ok', depth: 'ok' });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].action, 'write-file');
  assert.deepEqual(seen[0].scopes, ['src/ui/a.js']);
  assert.equal(seen[0].depth, 1);
});

test('P4 slice 3: no broker means no delegation - the rule fails closed', () => {
  const r = canDelegate({ parent: parent(), child: child(), action: 'write-file', broker: undefined });
  assert.equal(r.allowed, false);
  assert.match(r.reason, /no policy broker/);
  // A broker that is not callable is the same as no broker.
  const notFn = canDelegate({ parent: parent(), child: child(), action: 'write-file', broker: /** @type {any} */ ({}) });
  assert.equal(notFn.allowed, false);
  assert.match(notFn.reason, /no policy broker/);
});

test('P4 slice 3: a broker refusal or a thrown broker is a refusal, never an allow', () => {
  const denied = canDelegate({ parent: parent(), child: child(), action: 'write-file', broker: () => ({ allowed: false, reason: 'role not permitted' }) });
  assert.equal(denied.allowed, false);
  assert.match(denied.reason, /role not permitted/);
  const thrown = canDelegate({ parent: parent(), child: child(), action: 'write-file', broker: () => { throw new Error('broker exploded'); } });
  assert.equal(thrown.allowed, false);
  assert.match(thrown.reason, /broker threw/);
  assert.equal(thrown.checks.broker, 'threw');
  // Anything other than a literal allowed:true is a refusal (no truthy shortcuts).
  const vague = canDelegate({ parent: parent(), child: child(), action: 'write-file', broker: () => /** @type {any} */ ({ allowed: 'yes' }) });
  assert.equal(vague.allowed, false);
});

test('P4 slice 3: a delegation cannot widen scopes past the parent', () => {
  const wide = canDelegate({ parent: parent(), child: child({ constraints: { scopes: ['lib/b.js'], budget: {} } }), action: 'write-file', broker: allow });
  assert.equal(wide.allowed, false);
  assert.match(wide.reason, /wider than anything the parent held/);
  assert.equal(wide.checks.scopes, 'refused');
  // A path that merely starts with the same characters is not inside the scope.
  const sneaky = canDelegate({ parent: parent(), child: child({ constraints: { scopes: ['srcX/b.js'], budget: {} } }), action: 'write-file', broker: allow });
  assert.equal(sneaky.allowed, false);
  // The parent's own dir/** scope still admits a nested file.
  const nested = canDelegate({ parent: parent(), child: child({ constraints: { scopes: ['src/deep/x.js'], budget: {} } }), action: 'write-file', broker: allow });
  assert.equal(nested.allowed, true);
});

test('P4 slice 3: a delegation cannot grow the parent budget', () => {
  const r = canDelegate({ parent: parent(), child: child({ constraints: { scopes: ['src/a.js'], budget: { tokens: 500 } } }), action: 'write-file', broker: allow });
  assert.equal(r.allowed, false);
  assert.match(r.reason, /exceeds the parent's remaining 100/);
  assert.equal(r.checks.budget, 'refused');
});

test('P4 slice 3: a broker cannot widen what it was asked to allow', () => {
  const r = canDelegate({ parent: parent(), child: child(), action: 'write-file', broker: () => ({ allowed: true, scopes: ['src/ui/a.js', 'lib/escape.js'] }) });
  assert.equal(r.allowed, false);
  assert.match(r.reason, /widened the delegation/);
});

test('P4 slice 3: delegation depth is bounded, and the check happens before the broker is asked', () => {
  let asked = 0;
  const broker = () => { asked += 1; return allow(); };
  const deep = canDelegate({ parent: parent(), child: child(), action: 'write-file', broker, depth: MAX_DELEGATION_DEPTH });
  assert.equal(deep.allowed, false);
  assert.match(deep.reason, /exceeds the limit/);
  assert.equal(asked, 0, 'the broker is not consulted for a chain that is already too deep');
  const ok = canDelegate({ parent: parent(), child: child(), action: 'write-file', broker, depth: MAX_DELEGATION_DEPTH - 1 });
  assert.equal(ok.allowed, true);
  const bad = canDelegate({ parent: parent(), child: child(), action: 'write-file', broker, depth: /** @type {any} */ (-1) });
  assert.equal(bad.allowed, false);
  assert.match(bad.reason, /depth must be/);
});

test('P4 slice 3: a missing parent, child or action is refused with a reason, not a crash', () => {
  assert.match(canDelegate({ parent: null, child: child(), action: 'a', broker: allow }).reason, /no parent envelope/);
  assert.match(canDelegate({ parent: parent(), child: null, action: 'a', broker: allow }).reason, /no child envelope/);
  assert.match(canDelegate({ parent: parent(), child: child(), action: '   ', broker: allow }).reason, /no action/);
  // A parent with no scopes at all cannot delegate anything that asks for a scope.
  const noScopes = canDelegate({ parent: { constraints: {} }, child: child(), action: 'a', broker: allow });
  assert.equal(noScopes.allowed, false);
});

test('P4 slice 3 (review defects 1, 4, 5): malformed scopes, an unstated parent budget and a non-envelope child refuse', () => {
  // Defect 1: a malformed scope is a refusal, not a throw.
  const globChild = child({ constraints: { scopes: ['**'], budget: { tokens: 1 } } });
  let r;
  assert.doesNotThrow(() => { r = canDelegate({ parent: parent(), child: globChild, action: 'write-file', broker: allow }); });
  assert.equal(r.allowed, false);
  assert.equal(r.checks.scopes, 'refused');
  const globParent = { constraints: { scopes: ['src/*'], budget: { tokens: 100 } } };
  assert.doesNotThrow(() => { r = canDelegate({ parent: globParent, child: child(), action: 'write-file', broker: allow }); });
  assert.equal(r.allowed, false);
  // Defect 4: a parent with no budget cannot hand a budget on.
  const noBudgetParent = { constraints: { scopes: ['src/**'] } };
  r = canDelegate({ parent: noBudgetParent, child: child(), action: 'write-file', broker: allow });
  assert.equal(r.allowed, false);
  assert.match(r.reason, /never stated a tokens budget/);
  // Defect 5: a child object that is only a scope is not a handoff, even when the scope sits inside the parent.
  const notAnEnvelope = { constraints: { scopes: ['src/ui/a.js'] } };
  r = canDelegate({ parent: parent(), child: notAnEnvelope, action: 'write-file', broker: allow });
  assert.equal(r.allowed, false);
  assert.match(r.reason, /not a handoff envelope/);
  // A child that carries an intent of the wrong type is refused too: a half-formed envelope is not a delegation.
  const badIntent = child({ intent: /** @type {any} */ (7) });
  r = canDelegate({ parent: parent(), child: badIntent, action: 'write-file', broker: allow });
  assert.equal(r.allowed, false);
  assert.match(r.reason, /not a handoff envelope/);
});

test('P4 slice 3 (review residual 1): non-finite, negative and non-numeric budgets are refused, never read', () => {
  const cases = [NaN, -5, true, '5', Infinity, null];
  for (const bad of cases) {
    const c = child({ constraints: { scopes: ['src/ui/a.js'], budget: { tokens: bad } } });
    const r = canDelegate({ parent: parent(), child: c, action: 'write-file', broker: allow });
    assert.equal(r.allowed, false, `child budget ${String(bad)} must be refused`);
    assert.equal(r.checks.budget, 'refused');
  }
  const badParent = { constraints: { scopes: ['src/**'], budget: { tokens: NaN } } };
  const r = canDelegate({ parent: badParent, child: child(), action: 'write-file', broker: allow });
  assert.equal(r.allowed, false);
  assert.match(r.reason, /parent budget tokens must be a finite number/);
  const notObject = child({ constraints: { scopes: ['src/ui/a.js'], budget: 5 } });
  const r2 = canDelegate({ parent: parent(), child: notObject, action: 'write-file', broker: allow });
  assert.equal(r2.allowed, false);
  assert.match(r2.reason, /child budget must be an object/);
});
