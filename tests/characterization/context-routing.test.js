// P0 characterization: app10 context engine + app11 spec parsing + app12 routing (pure functions).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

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
  // D3: app12 registers its ask step into the explicit pipeline, so the harness must load it the way index.html does.
  vm.runInNewContext(fs.readFileSync('core/forge-ai-pipeline.js', 'utf8'), ctx);
  return ctx;
}
function loadAppChain() {
  const ctx = baseCtx();
  ctx.files = {};
  ctx.ctx = () => 'base-ctx';
  ctx.ask = async () => 'base-ask';
  ctx.send = async () => {};
  ctx.stream = async () => {};
  ctx.chainList = async () => [];
  ctx.postChecks = () => {};
  ctx.failIt = () => {};
  ctx.runCheck = () => {};
  ctx.listModels = async () => [];
  ctx.hist = [];
  ctx.$ = () => ({ options: [], appendChild() {} });
  ctx.Option = function () {};
  vm.runInNewContext(fs.readFileSync('app10.js', 'utf8'), ctx);
  vm.runInNewContext(fs.readFileSync('app11.js', 'utf8'), ctx);
  vm.runInNewContext(fs.readFileSync('app12.js', 'utf8'), ctx);
  return ctx;
}

const J = x => JSON.parse(JSON.stringify(x));

test('parseTasks: parses "- [ ] T<n>:" checklist lines only', () => {
  const ctx = loadAppChain();
  const md = '# Tasks\n- [ ] T1: create index.html (files: index)\n- [x] done already\n- [ ] T2 add tests\nplain line\n- [ ] write docs';
  assert.deepEqual(J(ctx.parseTasks(md)), ['create index.html (files: index)', 'add tests', 'write docs']);
  assert.deepEqual(J(ctx.parseTasks('')), []);
  assert.deepEqual(J(ctx.parseTasks(null)), []);
});
test('words: lowercase unicode tokens of 3+ chars', () => {
  const ctx = loadAppChain();
  assert.deepEqual(J(ctx.words('Hello, WORLD! a ab abc')), ['hello', 'world', 'abc']);
  assert.ok(ctx.words('قاعدة البيانات').includes('قاعدة'), 'Arabic tokens work');
});
test('relevance: path > symbol > content weighting, entry bonus, empty query', () => {
  const ctx = loadAppChain();
  const q = new Set(['login']);
  assert.equal(ctx.relevance('src/login.js', 'x', [], q), 6, 'path match = 6');
  assert.equal(ctx.relevance('src/a.js', 'x', ['loginHandler'], q), 3, 'symbol match = 3');
  assert.equal(ctx.relevance('src/b.js', 'function login() {}', [], q), 1, 'content match = 1');
  assert.equal(ctx.relevance('package.json', 'x', [], q), 2, 'entry file bonus = +2 (unconditional)');
  assert.equal(ctx.relevance('src/c.js', 'x', [], new Set()), 0);
});
test('repoMap: respects MAP_BUDGET, omits zero-relevance files, marks truncation', () => {
  const ctx = loadAppChain();
  ctx.files = { 'src/login.js': 'function login(){}'.repeat(10), 'src/zzz.js': 'unrelated '.repeat(5000) };
  const r = ctx.repoMap(new Set(['login']));
  assert.ok(r.full.includes('src/login.js'), 'relevant file included in full');
  assert.ok(r.omit.includes('src/zzz.js'), 'irrelevant file omitted');
  assert.ok(r.map.length <= 9100, 'map capped');
});
test('repoMap: no relevant file still includes best candidate truncated', () => {
  const ctx = loadAppChain();
  ctx.files = { 'a.js': 'x'.repeat(50000) };
  const r = ctx.repoMap(new Set(['nomatch']));
  assert.ok(r.full.length > 0 && r.full.length <= 24000 + 30, 'fallback file within budget');
});
test('cheapFirst: local models (ollama/lmstudio) sort before cloud, then weaker first', () => {
  const ctx = loadAppChain();
  const local = { e: { kind: 'ollama' }, m: 'qwen-7b' };
  const cloud = { e: { kind: 'gemini' }, m: 'gemini-flash-lite' };
  assert.ok(ctx.cheapFirst(local, cloud) < 0, 'local before cloud (V6-relevant)');
  const strong = { e: { kind: 'ollama' }, m: 'qwen-72b' };
  assert.ok(ctx.cheapFirst(local, strong) < 0, 'weaker local first for cheap steps');
});
test('strength: size/name heuristics score big models higher', () => {
  const ctx = loadAppChain();
  const e = { kind: 'gemini' };
  assert.ok(ctx.strength(e, 'deepseek-coder-70b') > ctx.strength(e, 'mini-1b'));
  assert.equal(ctx.strength({ kind: 'lmstudio' }, 'nano-2b'), 0, 'small local scores 0 (cheapest)');
});
test('recentlyBad: 3+ streak within 30min is bad, old or low streak is not', () => {
  const ctx = loadAppChain();
  const e = { kind: 'ollama' };
  vm.runInNewContext("MST['ollama|m1']={streak:3,at:Date.now()};MST['ollama|m2']={streak:3,at:Date.now()-31*60e3};MST['ollama|m3']={streak:2,at:Date.now()}", ctx);
  assert.equal(ctx.recentlyBad(e, 'm1'), true);
  assert.equal(ctx.recentlyBad(e, 'm2'), false);
  assert.equal(ctx.recentlyBad(e, 'm3'), false);
});
