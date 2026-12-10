// P1 integration: the SHIPPED app path, not a test-only install.
// index.html loads core/forge-v6-core.bundle.js (generated from packages/core)
// and core/forge-v6-loader.js, which installs forge.v6 on the live namespace at
// startup. These tests load every script the app loads and check the result.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createForgeRuntime } from '../helpers/fixtures.js';
import { FACADE_CONTRACT, STATE_KEYS } from '../../packages/core/index.js';

const json = (v) => JSON.parse(JSON.stringify(v));

test('the shipped app installs forge.v6 at startup', () => {
  const rt = createForgeRuntime();
  try {
    const F = rt.ctx.Forge;
    // 53 V5 scripts (48 + core/forge-broker.js + P5 slice 3's core/forge-exec-token.js, core/forge-sandbox.js and
    // core/forge-helper-trust.js + P5 slice 4's core/forge-policy.js + P5 review round 1's core/forge-helper-paths.js)
    // + 12 V6 scripts: core bundle, core loader, planning bundle, planning loader, brains bundle, brains wiring,
    // collab bundle, handoff wiring, harness, and P7 slice 5's model bundle and model port. 53 + 12 = 65.
    // P7 slice 5 adds two V6 scripts: the model bundle and the port wiring that installs Forge.modelInvoke behind
    // forge.model.enforce. P7 slice 10(d) adds two more: the tool-runtime bundle (the string table and the panel) and the
    // mount script that puts the panel in the app's own tab shell. V5 is untouched: 53 V5 scripts still, plus 14 V6 scripts.
    // P8 slice 2 adds four: the two vendored engine scripts (the sql.js loader and the base64 wasm asset the pin controls), the
    // persistence bundle, and the boot script that opens the database at startup. 53 V5 + 14 V6 + 4 = 71.
    // D3 adds one: core/forge-ai-pipeline.js, the explicit AI pipeline, loaded before the app scripts that register into it.
    // 53 V5 + 14 V6 + 4 + 1 = 72.
    // The factory scan adds one: brain/factory-scan.js, the two pure scans the brain factory runs over untrusted input,
    // which until now was registered and tested but never loaded by the page. 54 V5 + 14 V6 + 4 + 1 = 73.
    assert.equal(rt.scripts.length, 73, "54 V5 scripts + 14 V6 scripts + P8 slice 2's four (two engine scripts, the persistence bundle, the boot script) + D3's pipeline core");
    for (const f of ['core/forge-ai-pipeline.js', 'vendor/sqlite/sql-wasm.js', 'vendor/sqlite/sql-wasm-b64.js', 'core/forge-v6-persistence.bundle.js', 'core/forge-persistence-boot.js', 'core/forge-v6-core.bundle.js', 'core/forge-v6-loader.js', 'core/forge-v6-planning.bundle.js', 'core/forge-v6-planning-ui.js', 'core/forge-v6-brains.bundle.js', 'core/forge-brains.js', 'core/forge-v6-collab.bundle.js', 'core/forge-handoff.js', 'core/forge-harness.js', 'core/forge-v6-model.bundle.js', 'core/forge-model-port.js', 'core/forge-v6-tools.bundle.js', 'core/forge-tools-ui.js']) {
      assert.ok(rt.scripts.includes(f), `shipped app must load ${f}`);
    }
    assert.equal(F.v6Error, undefined, 'the loader reported no install error');
    assert.ok(F.v6, 'forge.v6 exists on the live namespace');
    assert.ok(F.modules.get('core/forge-v6-loader'), 'the loader registered itself as a module');
    assert.equal(F.v6.audit().ok, true);
    assert.equal(F.v6.describe().ownedStateOwner, 'editor');
  } finally { rt.destroy(); }
});

test('the committed bundle matches the ESM core (no stale build)', () => {
  const rt = createForgeRuntime();
  try {
    const bundled = rt.ctx.ForgeV6Core;
    assert.ok(bundled, 'the IIFE bundle exposed ForgeV6Core');
    assert.deepEqual(json(bundled.FACADE_CONTRACT), json(FACADE_CONTRACT));
    assert.deepEqual(json(bundled.STATE_KEYS), json(STATE_KEYS));
  } finally { rt.destroy(); }
});

test('every real V5 state key has exactly one declared owner', () => {
  const rt = createForgeRuntime();
  try {
    const F = rt.ctx.Forge;
    const live = Object.keys(F.state).filter((k) => typeof F.state[k] !== 'function').sort();
    assert.deepEqual(live, [...STATE_KEYS].sort(), 'STATE_KEYS tracks the live store');
    assert.deepEqual(Object.keys(F.v6.ownership.snapshot()).sort(), live, 'the loader declares all of them');
    assert.deepEqual(json(F.v6.ownership.unowned(live)), []);
  } finally { rt.destroy(); }
});

test('a real IDE file save goes through the gated owned-state path', () => {
  const rt = createForgeRuntime();
  try {
    const F = rt.ctx.Forge;
    const ws = F.ide.workspace;
    F.state.replaceFiles({ 'index.html': '<h1>a</h1>' }, 'test-seed');
    ws.syncFromFiles();
    ws.updateDraft('index.html', '<h1>edited</h1>');
    const before = F.v6.callCount();
    ws.saveFile('index.html');
    const log = json(F.v6.getCallLog()).slice(before);
    const write = log.find((e) => e.service === 'state' && e.method === 'replaceFiles');
    assert.ok(write, 'the IDE save is logged as an owned-state write');
    assert.equal(write.outcome, 'ok');
    assert.equal(F.state.getFiles()['index.html'], '<h1>edited</h1>', 'the write actually landed');
  } finally { rt.destroy(); }
});

test('a write the facade owner does not own is refused and never reaches V5', () => {
  const rt = createForgeRuntime();
  try {
    const F = rt.ctx.Forge;
    const before = json(F.state.getSummary());
    assert.throws(() => F.v6.ownedState.setHist([{ role: 'user' }]), (e) => e.code === 'E_POLICY_DENIED');
    assert.deepEqual(json(F.state.getSummary()), before, 'V5 state unchanged by the denied write');
    const denied = json(F.v6.getCallLog()).filter((e) => e.outcome === 'error');
    assert.equal(denied.length, 1);
    assert.equal(denied[0].service, 'state');
    assert.equal(denied[0].error.code, 'E_POLICY_DENIED');
  } finally { rt.destroy(); }
});

test('the shipped shim writes busy and mem through the gated handles', () => {
  const rt = createForgeRuntime();
  try {
    const F = rt.ctx.Forge;
    F.v6write('runtime', 'setBusy', true);
    assert.equal(F.state.getSummary().busy, true, 'setBusy works for the runtime writer (ui key)');
    F.v6write('memory', 'setMem', 'remembered');
    assert.equal(F.state.mem, 'remembered', 'setMem works for the memory owner');
    assert.throws(() => F.v6write('editor', 'setHist', []), (e) => e.code === 'E_POLICY_DENIED');
    const writes = json(F.v6.getCallLog()).filter((e) => e.service === 'state');
    assert.ok(writes.some((e) => e.method === 'setBusy' && e.outcome === 'ok'));
    assert.ok(writes.some((e) => e.method === 'setMem' && e.outcome === 'ok'));
  } finally { rt.destroy(); }
});

test('kill switch: FORGE_V6_DISABLE keeps the facade out and V5 running', () => {
  const rt = createForgeRuntime({ skip: ['core/forge-v6-loader.js'] });
  try {
    rt.ctx.FORGE_V6_DISABLE = true;
    rt.run(readFileSync('core/forge-v6-loader.js', 'utf8'));
    const F = rt.ctx.Forge;
    assert.equal(F.v6, undefined);
    assert.equal(F.v6Disabled, true);
    assert.equal(typeof F.state.setFiles, 'function', 'V5 still works with the facade off');
    F.v6write('runtime', 'setBusy', true);
    assert.equal(F.state.getSummary().busy, true, 'the shim falls back to the V5 setter with no facade');
  } finally { rt.destroy(); }
});
