import test from 'node:test';
import assert from 'node:assert/strict';
import { validatePlan, createPlan, scopesOverlap, tasksConflict, normalizeScope } from '../../packages/planning/dag.js';

const T = (id, deps = [], extra = {}) => ({ id, deps, ...extra });

test('valid DAG: topological order and WBS levels, deterministic', () => {
  const v = validatePlan([T('c', ['a', 'b']), T('b', ['a']), T('a'), T('d')]);
  assert.equal(v.valid, true);
  assert.deepEqual(v.levels, [['a', 'd'], ['b'], ['c']]);
  assert.deepEqual(v.order, ['a', 'd', 'b', 'c']);
});

test('cycle detection names the cycle: self, 2-cycle, long cycle behind a valid prefix', () => {
  assert.equal(validatePlan([T('a', ['a'])]).errors[0].code, 'self-dependency');
  const two = validatePlan([T('a', ['b']), T('b', ['a'])]);
  assert.equal(two.valid, false);
  assert.deepEqual(two.errors.find((e) => e.code === 'cycle').cycle, ['a', 'b', 'a']);
  const long = validatePlan([T('root'), T('a', ['root', 'd']), T('b', ['a']), T('c', ['b']), T('d', ['c'])]);
  const cyc = long.errors.find((e) => e.code === 'cycle').cycle;
  assert.deepEqual(cyc, ['a', 'd', 'c', 'b', 'a']);
  assert.deepEqual(long.order, []);
});

test('unknown dependency, duplicate id, bad retry limit, bad scopes are all reported together', () => {
  const v = validatePlan([T('a', ['zzz']), T('a'), T('b', [], { retryLimit: -1 }), T('c', [], { writes: ['/etc/passwd'] }), T('d', [], { reads: ['../x'] }), T('e', [], { reads: [''] })]);
  const codes = v.errors.map((e) => e.code).sort();
  assert.deepEqual(codes, ['bad-retry-limit', 'bad-scope', 'bad-scope', 'bad-scope', 'duplicate-id', 'unknown-dependency']);
});

test('createPlan throws one ForgeError for an invalid plan and freezes a valid one', () => {
  assert.throws(() => createPlan([T('a', ['b']), T('b', ['a'])]), (e) => e.code === 'E_CONTRACT_INVALID' && /cycle/.test(e.message));
  const p = createPlan([T('a'), T('b', ['a'], { retryLimit: 0 })]);
  assert.equal(p.tasks[0].retryLimit, 2);
  assert.equal(p.tasks[1].retryLimit, 0);
  assert.ok(Object.isFrozen(p.tasks[0]));
});

test('file scopes: equality, directory containment, root, no false prefix match', () => {
  assert.equal(scopesOverlap('src/a.js', 'src/a.js'), true);
  assert.equal(scopesOverlap('src/**', 'src/deep/a.js'), true);
  assert.equal(scopesOverlap('src/', 'src/a.js'), true);
  assert.equal(scopesOverlap('src/a.js', 'src/ab.js'), false);
  assert.equal(scopesOverlap('src', 'src/a.js'), false, 'a bare name is a file scope, not a directory');
  assert.equal(scopesOverlap('lib/**', 'src/a.js'), false);
  assert.deepEqual(normalizeScope('./src\\x/**'), { path: 'src/x', dir: true });
});

test('tasksConflict: write/write and write/read conflict, read/read does not', () => {
  assert.equal(tasksConflict({ id: 'a', writes: ['src/**'] }, { id: 'b', writes: ['src/x.js'] }), true);
  assert.equal(tasksConflict({ id: 'a', writes: ['src/x.js'] }, { id: 'b', reads: ['src/x.js'] }), true);
  assert.equal(tasksConflict({ id: 'a', reads: ['src/x.js'] }, { id: 'b', reads: ['src/x.js'] }), false);
  assert.equal(tasksConflict({ id: 'a', writes: ['a/'] }, { id: 'b', writes: ['b/'] }), false);
});
