// P7 post-10, idea 2, slice 3: project.write is the page-local write the fix loop uses, and it writes the map the app's check
// reads. Loaded through the REAL registry, so the id, the tier, the risk and the argument checks are the ones the page gets.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const ROOT = path.resolve(import.meta.dirname, '../..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

function pageWith(files, opts) {
  const o = opts || {};
  const state = { files: { ...files }, saves: 0, renders: 0 };
  const ls = {};
  const root = {
    localStorage: { getItem: (k) => (k in ls ? ls[k] : null), setItem: (k, v) => { ls[k] = String(v); }, removeItem: (k) => { delete ls[k]; } },
    console,
    setTimeout,
    clearTimeout,
    URL,
    TextEncoder,
    AbortController,
    fetch: async () => { throw new Error('no network in this test'); },
  };
  root.window = root;
  root.globalThis = root;
  root.Forge = {
    state: { getFiles: () => state.files, snaps: [] },
    modules: { register() {} },
  };
  root.save = () => { state.saves += 1; if (o.saveThrows) throw new Error('QuotaExceededError'); };
  // V5's own replace: the closure map and the mirror move together, exactly as app.js does it, and save() may throw after both
  // have moved (a full store), which is the case the rollback exists for.
  root.Forge.state.replaceFiles = (next, reason) => {
    state.files = Object.assign({}, next);
    state.reason = reason;
    root.save();
    return state.files;
  };
  root.Forge.v6write = (owner, method, value, reason) => {
    if (owner !== 'brain') throw new Error('undeclared owner ' + owner);
    return root.Forge.state[method](value, reason);
  };
  root.render = () => { state.renders += 1; };
  vm.createContext(root);
  vm.runInContext(read('core/forge-tools.js'), root, { filename: 'core/forge-tools.js' });
  vm.runInContext(read('tools/web-tools.js'), root, { filename: 'tools/web-tools.js' });
  return { root, state, tools: root.Forge.tools };
}

// The bug this test exists for: writing one file through the fix loop DROPPED every other file, because the write went into a
// map the app had already replaced and the next save() repointed the project at that stale map. A single-file write must never
// cost the project its other files.
test('project.write: writing one file never drops another, and the write goes through the declared owner', async () => {
  const start = { 'index.html': '<html></html>', 'styles.css': 'body{color:red}', 'app.js': 'let old = 1;' };
  const { tools, state } = pageWith(start);
  const r = await tools.run('project.write', { path: 'app.js', content: 'let fresh = 1;' });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(Object.keys(state.files).sort(), ['app.js', 'index.html', 'styles.css'], 'every other file is still there');
  assert.equal(state.files['index.html'], start['index.html']);
  assert.equal(state.files['styles.css'], start['styles.css']);
  assert.equal(state.files['app.js'], 'let fresh = 1;');
  assert.equal(state.reason, 'fix write', 'and it is the declared write, not a second path into the store');
});

test('project.write: it writes the map the check reads, and refuses a path it must not write', async () => {
  const { tools, state } = pageWith({ 'index.html': '<html></html>' });
  const ok = await tools.run('project.write', { path: 'app.js', content: 'let a = 1;' });
  assert.equal(ok.ok, true, JSON.stringify(ok));
  assert.equal(state.files['app.js'], 'let a = 1;', 'the file is in the map the check and the preview read');
  assert.equal(state.saves, 1);
  assert.equal(state.renders, 1);

  for (const bad of ['', '/etc/passwd', 'C:\\\\x.js', '../outside.js', 'a/../../b.js', 'x'.repeat(400)]) {
    const r = await tools.run('project.write', { path: bad, content: 'x' });
    assert.equal(r.ok, false, `refused: ${JSON.stringify(bad)}`);
    assert.equal(state.files[bad], undefined);
  }
});

test('project.write: it refuses a prototype-family key and leaves the map untouched', async () => {
  const { tools, state } = pageWith({ 'index.html': 'x' });
  for (const key of ['__proto__', 'constructor', 'prototype']) {
    const r = await tools.run('project.write', { path: key, content: 'polluted' });
    assert.equal(r.ok, false, key);
  }
  assert.equal(Object.prototype.polluted, undefined, 'the object prototype is untouched');
  assert.equal(Object.keys(state.files).includes('__proto__'), false);
});

test('project.write: the registry\'s own size limit is the one limit, and it refuses rather than writing half a file', async () => {
  const { tools, state } = pageWith({});
  // checkArgs refuses a string argument over 20,000 characters before the tool runs; the proposer refuses that size first, so a
  // person reads a named limit instead of this one.
  const r = await tools.run('project.write', { path: 'big.js', content: 'x'.repeat(20_001) });
  assert.equal(r.ok, false);
  assert.match(r.error, /argument too long: content/);
  assert.equal(state.files['big.js'], undefined);
  const atLimit = await tools.run('project.write', { path: 'ok.js', content: 'x'.repeat(20_000) });
  assert.equal(atLimit.ok, true, 'a file at the limit is written');
});

test('project.write: a save() that throws puts the entry back exactly and refuses, so nothing unpersisted is left', async () => {
  const { tools, state } = pageWith({ 'app.js': 'old' }, { saveThrows: true });
  const replace = await tools.run('project.write', { path: 'app.js', content: 'new' });
  assert.equal(replace.ok, false);
  assert.match(replace.error, /was not saved/);
  assert.equal(state.files['app.js'], 'old', 'the previous content is back');

  const create = await tools.run('project.write', { path: 'new.js', content: 'x' });
  assert.equal(create.ok, false);
  assert.equal(Object.prototype.hasOwnProperty.call(state.files, 'new.js'), false, 'a file that never existed is not left behind');
  assert.equal(state.renders, 0, 'nothing was drawn from a change that was not persisted');
});
