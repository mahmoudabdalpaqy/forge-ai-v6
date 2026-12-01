// P4 slice 5: is every tool call actually decided by the Policy Broker, or is that only claimed?
// Three things are measured here, and none of them is a hand-written list of what to look at:
//   1. the tool entry points are DISCOVERED from index.html, so a new tool module cannot slip in unnoticed;
//   2. every tool id the registry actually holds at runtime resolves a broker decision (per-id, not a count);
//   3. a live bypass probe: with the broker switched on and nothing granted, a registered tool's own implementation
//      must not run. A text scan is kept for the manager's workspace bridge, and its limit is stated where it is used.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createForgeRuntime } from '../helpers/fixtures.js';

const ROOT = path.resolve(import.meta.dirname, '../..');
const BASELINE = path.join(ROOT, 'tests/architecture/tool-broker-baseline.txt');
const INDEX_HTML = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

/** Every script the app loads that can register or run a tool, discovered from index.html itself. */
const discoveredModules = () => [...INDEX_HTML.matchAll(/<script[^>]+src="([^"]+)"/g)]
  .map((m) => m[1])
  .filter((f) => f === 'core/forge-tools.js' || f === 'core/forge-broker.js' || /^tools\/[^/]+\.js$/.test(f));

test('P4 slice 5: the tool entry points are discovered from index.html, so a new module fails until it is accounted for', () => {
  const found = discoveredModules();
  assert.ok(found.includes('core/forge-tools.js'), 'the registry itself is discovered');
  assert.ok(found.includes('core/forge-broker.js'), 'the broker wrapper is discovered');
  const baseline = fs.readFileSync(BASELINE, 'utf8').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  assert.deepEqual(found, baseline, 'a tool entry point was added or removed: route it through the broker, then update tests/architecture/tool-broker-baseline.txt');
});

test('P4 slice 5: every registered tool id resolves a broker decision at runtime, one by one', () => {
  const rt = createForgeRuntime();
  try {
    const F = rt.ctx.Forge;
    const ids = F.tools.all().map((t) => t.id);
    assert.ok(ids.length > 0, 'the app registers tools');
    assert.equal(new Set(ids).size, ids.length, 'tool ids are unique');
    const CODES = new Set(['E_BROKER_UNKNOWN_TOOL', 'E_BROKER_NO_GUARD', 'E_BROKER_NO_PERMISSION', 'E_BROKER_GUARD_THREW', 'E_BROKER_DENIED']);
    const undecided = [];
    const noPermission = [];
    for (const id of ids) {
      const d = F.broker.decide(id);
      if (!d || typeof d.allowed !== 'boolean') { undecided.push(id); continue; }
      if (!d.allowed && !CODES.has(d.code)) undecided.push(id);
      if (d.allowed && typeof d.permission !== 'string') undecided.push(id);
      if (!F.broker.permissionFor(id)) noPermission.push(id);
    }
    assert.deepEqual(undecided, [], 'every tool id must resolve a broker decision');
    assert.deepEqual(noPermission, [], 'every tool id must map to a permission');
    const allowed = ids.filter((id) => F.broker.decide(id).allowed).length;
    console.log(`broker coverage: ${ids.length} tool ids, each resolves a decision; ${allowed} allowed under the default-deny policy`);
  } finally { rt.destroy(); }
});

test('P4 slice 5: a live bypass probe - with the broker on and nothing granted, a tool implementation must not run', async () => {
  const rt = createForgeRuntime();
  try {
    const F = rt.ctx.Forge;
    let ran = 0;
    F.tools.register({ id: 'probe.write', group: 'test', tier: 'browser', risk: 'write', run: () => { ran += 1; return 'wrote'; } });
    // Off by default: the wrapper passes straight through, so V5 behaviour is unchanged.
    assert.equal(F.broker.enforcing(), false);
    const passthrough = await F.tools.run('probe.write', {});
    assert.equal(passthrough.ok, true);
    assert.equal(ran, 1);
    // On, with nothing granted: the call is refused and the implementation is never reached.
    rt.ctx.localStorage.setItem(F.broker.flag, 'on');
    assert.equal(F.broker.enforcing(), true);
    const blocked = await F.tools.run('probe.write', {});
    assert.equal(blocked.ok, false);
    assert.equal(blocked.code, 'E_BROKER_DENIED');
    assert.match(blocked.error, /blocked by the policy broker/);
    assert.equal(ran, 1, 'a refused call must not reach the tool implementation');
    // An unknown tool is refused too, with its own code.
    const unknown = await F.tools.run('probe.nope', {});
    assert.equal(unknown.code, 'E_BROKER_UNKNOWN_TOOL');
    // Granted for the broker's own identity, the same call goes through again.
    const granted = F.brain.permissions.grantPermission(F.broker.deciderBrainId, 'file.write', { actor: 'system' });
    assert.equal(granted.ok, true);
    const allowed = await F.tools.run('probe.write', {});
    assert.equal(allowed.ok, true);
    assert.equal(ran, 2);
  } finally { rt.destroy(); }
});

test('P4 slice 5: no guard in the runtime means no tool call, and a throwing guard is a refusal', () => {
  const rt = createForgeRuntime();
  try {
    const F = rt.ctx.Forge;
    rt.ctx.localStorage.setItem(F.broker.flag, 'on');
    assert.equal(F.broker.decide('probe.x').code, 'E_BROKER_UNKNOWN_TOOL');
    const saved = F.brain.permissions;
    F.brain.permissions = undefined;
    const noGuard = F.broker.decide('github.repo');
    assert.equal(noGuard.allowed, false);
    assert.equal(noGuard.code, 'E_BROKER_NO_GUARD');
    F.brain.permissions = { authorize: () => { throw new Error('guard exploded'); } };
    const threw = F.broker.decide('github.repo');
    assert.equal(threw.allowed, false);
    assert.equal(threw.code, 'E_BROKER_GUARD_THREW');
    // A guard answer that is truthy but not ok:true is a refusal, never an allow.
    F.brain.permissions = { authorize: () => ({ ok: 'yes' }) };
    assert.equal(F.broker.decide('github.repo').allowed, false);
    F.brain.permissions = saved;
  } finally { rt.destroy(); }
});

test('P4 slice 5: the manager workspace bridge is a second file path, and its guard is a text check (limit stated)', () => {
  // The manager bridge is not loaded in this runtime (brain/brain-manager.js is not among the scripts index.html loads
  // here), so this is a source check, not a behavioural one: writeFile and deleteFile must each call the guard.
  const src = fs.readFileSync(path.join(ROOT, 'brain/brain-manager.js'), 'utf8');
  const writeStart = src.indexOf('writeFile(brainId, filePath');
  const write = src.slice(writeStart, src.indexOf('deleteFile(brainId', writeStart));
  const delStart = src.indexOf('deleteFile(brainId, filePath');
  const del = src.slice(delStart, delStart + 1200);
  assert.match(write, /Forge\.brain\.permissions\.authorize\(/, 'the bridge writeFile must ask the guard');
  assert.match(del, /Forge\.brain\.permissions\.authorize\(/, 'the bridge deleteFile must ask the guard');
  // A text match is not proof the guard sits on the only path through; it is a tripwire that fires if the call is removed.
});

test('P4 slice 6: the bypasses are closed - get(id).run, a captured run reference and run all hit the guard when on', async () => {
  const rt = createForgeRuntime();
  try {
    const F = rt.ctx.Forge;
    const capturedRun = F.tools.run; // a reference taken before the flag is turned on
    let ran = 0;
    F.tools.register({ id: 'probe.direct', group: 'test', tier: 'browser', risk: 'write', run: () => { ran += 1; return 'x'; } });
    // Off: V5 behaviour, every route works.
    assert.equal(F.tools.get('probe.direct').run({}), 'x');
    assert.equal(ran, 1);
    assert.equal(F.broker.enable(), true);
    // On, nothing granted: the direct implementation reference refuses and does not run.
    assert.throws(() => F.tools.get('probe.direct').run({}), /blocked by the policy broker/);
    assert.equal(ran, 1);
    const viaCaptured = await capturedRun('probe.direct', {});
    assert.equal(viaCaptured.ok, false);
    assert.equal(viaCaptured.code, 'E_BROKER_DENIED');
    assert.equal(ran, 1);
    // Real registered V5 tools are covered the same way: a direct run of a real read tool refuses.
    const real = F.tools.all().find((t) => t.risk === 'read');
    assert.throws(() => real.run({}), /blocked by the policy broker/);
    // Granting the matching permission opens exactly that risk class, through every route.
    assert.equal(F.broker.grant('file.write').ok, true);
    assert.equal(F.tools.get('probe.direct').run({}), 'x');
    assert.equal(ran, 2);
    assert.throws(() => real.run({}), /blocked by the policy broker/, 'a write grant does not open read tools');
    assert.equal(F.broker.grant('network.access').ok, false, 'only the three tool permissions can be granted');
    const st = F.broker.status();
    assert.equal(st.enforcing, true);
    assert.ok(st.allowed >= 1 && st.allowed < st.tools);
    assert.equal(F.broker.disable(), true);
    assert.equal(F.tools.get('probe.direct').run({}), 'x');
  } finally { rt.destroy(); }
});
