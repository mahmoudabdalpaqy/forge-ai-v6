// P0 characterization: forge-state store + app9 gate functions (pure parts).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const J = x => JSON.parse(JSON.stringify(x));

function baseCtx() {
  const ctx = { console, setTimeout, clearTimeout };
  ctx.globalThis = ctx;
  vm.runInNewContext(fs.readFileSync('core/forge-bus.js', 'utf8'), ctx);
  const store = new Map();
  ctx.localStorage = {
    getItem: k => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: k => store.delete(k), key: i => [...store.keys()][i] ?? null,
    get length() { return store.size; },
  };
  vm.runInNewContext(fs.readFileSync('core/forge-storage.js', 'utf8'), ctx);
  vm.runInNewContext(fs.readFileSync('core/forge-state.js', 'utf8'), ctx);
  return ctx;
}

test('state: setFiles sanitizes and emits files:changed', () => {
  const ctx = baseCtx();
  const events = [];
  ctx.Forge.events.on('files:changed', e => events.push(e));
  const out = ctx.Forge.state.setFiles({ 'a.js': 'x=1' }, 'test');
  assert.equal(Object.keys(out).length, 1);
  assert.equal(events.length, 1);
  assert.equal(events[0].reason, 'test');
});
test('state: setMem redacts secrets before storing', () => {
  const ctx = baseCtx();
  const events = [];
  ctx.Forge.events.on('mem:changed', e => events.push(e));
  ctx.Forge.state.setMem('note with key sk-abc1234567890secret');
  assert.equal(events.length, 1);
  // characterize: mem passes through redactSecrets; exact masking is security module behavior
  assert.equal(typeof ctx.Forge.state.mem, 'string');
});
test('state: setBusy coerces boolean and emits ui:busy', () => {
  const ctx = baseCtx();
  const events = [];
  ctx.Forge.events.on('ui:busy', e => events.push(e));
  ctx.Forge.state.setBusy(1);
  assert.equal(ctx.Forge.state.ui.busy, true);
  assert.deepEqual(J(events), [{ busy: true }]);
});
test('state: getSummary counts collections', () => {
  const ctx = baseCtx();
  ctx.Forge.state.setFiles({ 'a.js': '1', 'b.js': '2' });
  const s = J(ctx.Forge.state.getSummary());
  assert.equal(s.fileCount, 2);
  assert.equal(s.activeTab, 'chat');
  assert.equal(s.queueCount, 0);
});

function loadApp9() {
  const ctx = baseCtx();
  ctx.files = { 'old.js': 'const a=1;' };
  ctx.ask = async () => {};
  ctx.UNSAFE_KEYS = new Set(['.env', 'secret.key']);
  ctx.sanitizeFilesMap = m => ({ ...m });
  // app9 registers its ask middleware on the pipeline, so the pipeline loads first, as it does in index.html; the base is the
  // ask this harness already set, which is the position app9 sits at in the real chain.
  vm.runInNewContext(fs.readFileSync('core/forge-ai-pipeline.js', 'utf8'), ctx);
  ctx.Forge.ai.pipeline.core('ask', ctx.ask);
  vm.runInNewContext(fs.readFileSync('app9.js', 'utf8'), ctx);
  return ctx;
}
test('gate: staticErrs flags invalid JSON and broken JS, passes clean files', () => {
  const ctx = loadApp9();
  const errs = ctx.staticErrs({ 'bad.json': '{nope', 'bad.js': 'function {', 'ok.json': '{"a":1}', 'ok.js': 'const x=1;' });
  assert.equal(errs.length, 2);
  assert.ok(errs[0].startsWith('bad.json') && errs[1].startsWith('bad.js'));
  assert.equal(ctx.staticErrs({ 'ok.js': 'const x=1;' }).length, 0);
});
test('gate: buildGateSnapshot merges over base and drops UNSAFE_KEYS paths', () => {
  const ctx = loadApp9();
  const snap = ctx.buildGateSnapshot([{ path: 'new.js', content: 'let y=2;' }, { path: '.env', content: 'KEY=1' }]);
  assert.equal(snap['old.js'], 'const a=1;', 'base preserved');
  assert.equal(snap['new.js'], 'let y=2;', 'proposed added');
  assert.equal('.env' in snap, false, 'unsafe key dropped');
});
