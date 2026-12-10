// P1 follow-through: the last direct property writes on the store go through the
// store's own setters, and every one of those setters is gated on the key it
// actually writes. This file is the count-at-zero guard for that list: the fields
// below may not be written directly anywhere outside app.js (which defines the
// project mirrors itself), and a setter that stops writing, stops copying, or stops
// being gated fails here by name.
//
// The scan is a CONVENTION CHECK, not a proof: it sees property writes, setter
// calls, namespace aliasing and bracket access in the V5 sources, and cannot see a
// dynamic access built from strings at runtime.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { scan } from '../../scripts/state-write-scan.mjs';
import { createOwnershipRegistry, createOwnedState } from '../../packages/core/index.js';
import { ERROR_CODES } from '../../packages/contracts/index.js';

const j = (v) => JSON.parse(JSON.stringify(v));

const FIELDS = ['mem', 'queue', 'checkpoints', 'ide', 'ide.diagnostics', 'ui.activeFile'];

function loadStore() {
  const events = [];
  const ctx = {
    Forge: {
      events: { emit: (name, payload) => events.push([name, payload]) },
      security: {
        sanitizeFilesMap: (m) => m,
        sanitizeHistList: (h) => h,
        redactSecrets: (s) => String(s),
      },
      errors: { safeTry: (fn) => fn() },
      modules: { register: () => {} },
      ai: {},
      preview: {},
      workflow: {},
    },
  };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(readFileSync(new URL('../../core/forge-state.js', import.meta.url), 'utf8'), ctx, { filename: 'core/forge-state.js' });
  // app.js adds these two on top of the store (they are the project mirrors it
  // defines itself); the owned handle requires them, so a bare store gets them here.
  ctx.Forge.state.getFiles = () => ctx.Forge.state.files;
  ctx.Forge.state.replaceFiles = (next) => { ctx.Forge.state.files = next; return next; };
  return { state: ctx.Forge.state, Forge: ctx.Forge, events };
}

test('no direct property writes remain for the follow-through fields', () => {
  const found = scan()
    .filter((e) => e.kind === 'property-write' && FIELDS.includes(e.target) && e.file !== 'app.js')
    .map((e) => `${e.file}:${e.line}|${e.target}`);
  assert.deepEqual(found, [], 'write these through Forge.v6write(owner, setter, value, reason)');
});

test('every migrated site calls the shim with the owner that declares the key', () => {
  const sites = [
    { file: 'app4.js', owner: 'memory', setter: 'setMem' },
    { file: 'app7.js', owner: 'queue', setter: 'setQueue' },
    { file: 'app9.js', owner: 'checkpoints', setter: 'setCheckpoints' },
    { file: 'editor/diagnostics.js', owner: 'ide', setter: 'setDiagnostics' },
    { file: 'editor/editor-state.js', owner: 'ui', setter: 'setActiveFile' },
    { file: 'editor/editor-state.js', owner: 'ide', setter: 'setIde' },
  ];
  for (const site of sites) {
    const src = readFileSync(new URL(`../../${site.file}`, import.meta.url), 'utf8');
    const call = new RegExp(`Forge\\.v6write\\(\\s*'${site.owner}'\\s*,\\s*'${site.setter}'`);
    assert.match(src, call, `${site.file} must route ${site.setter} through Forge.v6write('${site.owner}', ...)`);
  }
  const app9 = readFileSync(new URL('../../app9.js', import.meta.url), 'utf8');
  assert.equal((app9.match(/Forge\.v6write\('checkpoints','setCheckpoints'/g) || []).length, 2, 'both checkpoint writes are migrated');
});

test('the store setters write, copy, and announce what they wrote', () => {
  const { state, events } = loadStore();
  const queue = state.setQueue({ steps: [{ state: 'done' }, { state: 'run' }] });
  assert.equal(queue.steps.length, 2);
  assert.deepEqual(j(events.at(-1)), ['queue:changed', { total: 2, done: 1, reason: 'update' }]);
  assert.deepEqual(j(state.setQueue('not a queue')), { steps: [] }, 'a malformed queue is not stored as given');

  const list = [{ id: 1 }];
  const checkpoints = state.setCheckpoints(list);
  assert.equal(checkpoints.length, 1);
  assert.notEqual(checkpoints, list, 'the stored list is a copy, so the caller cannot mutate it behind the store');
  assert.deepEqual(j(events.at(-1)), ['checkpoints:changed', { count: 1, reason: 'update' }]);
  assert.deepEqual(j(state.setCheckpoints('nope')), []);

  assert.equal(state.setActiveFile('src/a.js'), 'src/a.js');
  assert.deepEqual(j(events.at(-1)), ['ui:active-file', { activeFile: 'src/a.js', reason: 'update' }]);
  assert.equal(state.setActiveFile(null), null);

  assert.equal(state.setDiagnostics([{ severity: 'error' }]), null, 'with no IDE store there is nothing to attach to');
  assert.equal(state.setIde({ raw: true }).raw, true);
  assert.deepEqual(j(events.at(-1)), ['ide:store', { present: true, reason: 'update' }]);
  const diagnostics = state.setDiagnostics([{ severity: 'error' }]);
  assert.equal(diagnostics.length, 1);
  assert.equal(state.ide.diagnostics.length, 1);
  assert.equal(events.at(-1)[0], 'ide:store-diagnostics');
});

test('the owned handle gates each new setter on the key it writes', () => {
  const { state } = loadStore();
  const ownership = createOwnershipRegistry({
    owners: { memory: ['mem'], queue: ['queue'], checkpoints: ['checkpoints'], ui: ['ui'], ide: ['ide'], runs: ['run'] },
    writers: { ui: ['ui', 'runtime'] },
  });
  const handle = (owner) => createOwnedState({ state, ownership, owner });
  const code = (fn) => { try { fn(); return null; } catch (e) { return e.code; } };

  assert.equal(handle('queue').setQueue({ steps: [] }).steps.length, 0);
  assert.equal(handle('checkpoints').setCheckpoints([]).length, 0);
  assert.equal(handle('ui').setActiveFile('b.js'), 'b.js');
  assert.equal(handle('ide').setIde({ raw: true }).raw, true);
  assert.equal(handle('ide').setDiagnostics([]).length, 0);

  assert.equal(code(() => handle('memory').setQueue({ steps: [] })), ERROR_CODES.POLICY_DENIED);
  assert.equal(code(() => handle('runs').setCheckpoints([])), ERROR_CODES.POLICY_DENIED);
  assert.equal(code(() => handle('editor').setActiveFile('c.js')), ERROR_CODES.POLICY_DENIED);
  assert.equal(code(() => handle('queue').setDiagnostics([])), ERROR_CODES.POLICY_DENIED);
});

test('the shim works before the facade installs, and gates once it has', () => {
  const { Forge, state } = loadStore();
  assert.equal(typeof Forge.v6write, 'function', 'the store defines the shim, because it loads before every call site');
  // No facade yet: this is where the load-time seeds in app4/app7/app9 and
  // editor-state run, so the shim has to work here.
  assert.equal(Forge.v6write('queue', 'setQueue', { steps: [{ state: 'run' }] }).steps.length, 1);
  assert.equal(state.queue.steps.length, 1, 'the fallback writes the real store');
  // With a facade the same call goes through the owned handle, which can refuse it.
  const ownership = createOwnershipRegistry({ owners: { memory: ['mem'], queue: ['queue'] } });
  Forge.v6 = { ownerFor: (name) => createOwnedState({ state, ownership, owner: name }) };
  assert.equal(Forge.v6write('queue', 'setQueue', { steps: [] }).steps.length, 0);
  let code = null;
  try { Forge.v6write('memory', 'setQueue', { steps: [] }); } catch (e) { code = e.code; }
  assert.equal(code, ERROR_CODES.POLICY_DENIED, 'the gated path refuses a foreign write');
});
