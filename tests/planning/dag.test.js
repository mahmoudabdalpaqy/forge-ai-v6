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

test('review B2: scope overlap covers real aliases and rejects everything that is not a literal path or dir/**', () => {
  const must = [
    ['.', 'src/a.js'], ['src/./a.js', 'src/a.js'], ['src//a.js/', 'src/a.js'], ['Src/a.js', 'src/a.js'],
    ['caf\u00e9/a.js', 'cafe\u0301/a.js'], ['src\\a.js', 'src/a.js'], ['src/**', 'src/deep/a.js'], ['src/**', 'src/a.js'],
  ];
  for (const [a, b] of must) assert.equal(scopesOverlap(a, b), true, `${a} vs ${b} must overlap`);
  for (const [a, b] of [['src/a.js', 'src/b.js'], ['src/**', 'src2/a.js'], ['src/a.js', 'lib/a.js']]) assert.equal(scopesOverlap(a, b), false, `${a} vs ${b} must not overlap`);
  const refused = ['src/*.js', 'src/**/*.ts', '**', 'src/**/', ' src/a.js', 'src/a.js.', 'src/a.js ', '../x', 'a/../../x', '/abs/x', 'C:/x', '~/x', '%2e%2e/x', 'file:///x', 'a\u0000b'];
  for (const s of refused) {
    assert.equal(scopesOverlap(s, 'src/a.js'), true, `${JSON.stringify(s)} must be fail-safe`);
    const v = validatePlan([T('a', [], { writes: [s] })]);
    assert.equal(v.valid, false, `${JSON.stringify(s)} must be rejected`);
    assert.equal(v.errors[0].code, 'bad-scope');
  }
  assert.deepEqual(normalizeScope('src/./a.js'), { path: 'src/a.js', dir: false });
  assert.deepEqual(normalizeScope('src/**'), { path: 'src', dir: true });
  assert.deepEqual(normalizeScope('.'), { path: '', dir: true });
  assert.throws(() => normalizeScope('src/*.js'), (e) => e.code === 'E_CONTRACT_INVALID');
});

test('review B3: validatePlan never throws, whatever the task fields are', () => {
  const bad = [
    [T('a', [], { deps: 'bc' })], [T('a', [], { deps: 5 })], [T('a', [], { deps: [null] })], [T('a', [], { deps: {} })],
    [T('a', [], { reads: 5 })], [T('a', [], { writes: {} })], [T('a', [], { reads: 'x' })], [T('a', [], { writes: 42 })],
    [T('a', [], { retryLimit: NaN })], [null], [undefined], [5], ['x'], [{}], [{ id: 5 }], [T('a'), null],
  ];
  for (const tasks of bad) {
    const v = validatePlan(tasks);
    assert.equal(v.valid, false, `must be invalid: ${JSON.stringify(tasks)}`);
    assert.ok(Array.isArray(v.errors) && v.errors.length > 0);
    assert.deepEqual(v.order, []);
  }
  for (const notArray of [null, undefined, 5, 'x', {}, new Set()]) assert.equal(validatePlan(notArray).errors[0].code, 'not-an-array');
  assert.ok(validatePlan([T('a', [], { deps: 'bc' })]).errors.some((e) => e.code === 'bad-field'));
});

test('review B3: ids that would collide with object internals are refused before the scheduler sees them', () => {
  for (const id of ['__proto__', 'prototype', 'constructor']) {
    const v = validatePlan([T(id)]);
    assert.equal(v.valid, false, `${id} must be refused`);
    assert.ok(v.errors.some((e) => e.code === 'bad-id'));
    assert.throws(() => createPlan([T(id)]), (e) => e.code === 'E_CONTRACT_INVALID');
  }
  assert.equal(validatePlan([T('a'.repeat(201))]).valid, false, 'over-long ids refused');
  assert.equal(validatePlan([T('a\u0001b')]).valid, false, 'control characters refused');
  assert.equal(validatePlan([T('مهمة١'), T('任务', ['مهمة١'])]).valid, true, 'unicode ids still work');
});
