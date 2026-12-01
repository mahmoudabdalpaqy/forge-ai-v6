import test from 'node:test';
import assert from 'node:assert/strict';
import { createPlan } from '../../packages/planning/dag.js';
import { createScheduler, initialState, reduce } from '../../packages/planning/scheduler.js';

const T = (id, deps = [], extra = {}) => ({ id, deps, ...extra });

test('gating: nothing starts before its dependencies are done', () => {
  const s = createScheduler(createPlan([T('a'), T('b', ['a']), T('c', ['b'])]));
  assert.deepEqual(s.next(), ['a']);
  assert.deepEqual(s.next(), [], 'b must wait while a is only running');
  s.complete('a');
  assert.deepEqual(s.next(), ['b']);
  s.complete('b');
  assert.deepEqual(s.next(), ['c']);
  s.complete('c');
  assert.equal(s.isFinished(), true);
});

test('locks: overlapping writes serialize, disjoint writes run in parallel, read/read shares', () => {
  const s = createScheduler(createPlan([
    T('w1', [], { writes: ['src/**'] }), T('w2', [], { writes: ['src/x.js'] }), T('w3', [], { writes: ['docs/**'] }),
    T('r1', [], { reads: ['lib/a.js'] }), T('r2', [], { reads: ['lib/a.js'] }),
  ]));
  assert.deepEqual(s.next().sort(), ['r1', 'r2', 'w1', 'w3'], 'w2 conflicts with w1 and waits');
  assert.equal(s.status('w2'), 'pending');
  s.complete('w1');
  assert.deepEqual(s.next(), ['w2']);
});

test('lock: a writer waits for a running reader of the same file', () => {
  const s = createScheduler(createPlan([T('r', [], { reads: ['a.js'] }), T('w', [], { writes: ['a.js'] })]));
  assert.deepEqual(s.next(), ['r']);
  s.complete('r');
  assert.deepEqual(s.next(), ['w']);
});

test('maxParallel caps concurrent tasks', () => {
  const s = createScheduler(createPlan([T('a'), T('b'), T('c')]), { maxParallel: 2 });
  assert.deepEqual(s.next(), ['a', 'b']);
  s.complete('a');
  assert.deepEqual(s.next(), ['c']);
});

test('retry limit boundary: retryLimit 2 allows exactly 3 attempts, then failed and dependants blocked', () => {
  const s = createScheduler(createPlan([T('a', [], { retryLimit: 2 }), T('b', ['a']), T('c', ['b']), T('free')]));
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    assert.ok(s.next().includes('a'), `attempt ${attempt} starts`);
    s.fail('a', `boom ${attempt}`);
    assert.equal(s.status('a'), attempt < 3 ? 'pending' : 'failed');
  }
  assert.equal(s.snapshot().tasks.a.attempts, 3);
  assert.equal(s.status('b'), 'blocked');
  assert.equal(s.status('c'), 'blocked');
  assert.deepEqual(s.next().filter((id) => id !== 'free'), [], 'a failed task is never re-attempted, blocked tasks never start');
});

test('retryLimit 0 means a single attempt', () => {
  const s = createScheduler(createPlan([T('a', [], { retryLimit: 0 })]));
  s.next(); s.fail('a', 'x');
  assert.equal(s.status('a'), 'failed');
  assert.equal(s.isFinished(), true);
});

test('cancel: no new task starts, running tasks are not interrupted by the scheduler (disclosed boundary)', () => {
  const s = createScheduler(createPlan([T('a'), T('b', ['a']), T('c')]));
  assert.deepEqual(s.next(), ['a', 'c']);
  s.cancel();
  assert.deepEqual(s.next(), []);
  s.complete('a');
  assert.deepEqual(s.next(), [], 'b never starts after cancel');
  assert.equal(s.status('b'), 'cancelled', 'pending work becomes cancelled (a terminal state)');
  assert.equal(s.status('a'), 'done', 'a running task still completes: cancel is cooperative');
  assert.equal(s.snapshot().cancelled, true);
  assert.equal(s.isFinished(), false, 'c was already running: cooperative cancel leaves it outstanding');
  s.complete('c');
  assert.equal(s.isFinished(), true, 'once the running task reports, a cancelled run finishes instead of waiting forever');
});

test('conflict pauses a task until resolved; it never starts while in conflict', () => {
  const s = createScheduler(createPlan([T('a'), T('b', ['a'])]));
  s.markConflict('a', 'src/x.js');
  assert.deepEqual(s.next(), []);
  s.resolveConflict('a');
  assert.deepEqual(s.next(), ['a']);
});

test('stale: a done task re-queues itself and everything behind it, attempts reset', () => {
  const s = createScheduler(createPlan([T('a'), T('b', ['a']), T('c', ['b']), T('x')]));
  s.next(); s.complete('a', { 'a.txt': 'h1' }); s.next(); s.complete('b'); s.next(); s.complete('x'); s.complete('c');
  s.markStale('a', 'output hash changed');
  assert.equal(s.status('a'), 'pending');
  assert.equal(s.status('b'), 'pending');
  assert.equal(s.status('c'), 'pending');
  assert.equal(s.status('x'), 'done', 'unrelated task untouched');
});

test('reducer rejects impossible transitions with E_CONFLICT', () => {
  const plan = createPlan([T('a')]);
  const st = initialState(plan);
  assert.throws(() => reduce(plan, st, { type: 'task-done', taskId: 'a' }), (e) => e.code === 'E_CONFLICT');
  assert.throws(() => reduce(plan, st, { type: 'task-started', taskId: 'a', attempt: 2 }), (e) => e.code === 'E_CONFLICT');
  assert.throws(() => reduce(plan, st, { type: 'task-started', taskId: 'zz', attempt: 1 }), (e) => e.code === 'E_NOT_FOUND');
});

test('replaying the emitted events rebuilds the identical state (event sourcing)', () => {
  const plan = createPlan([T('a'), T('b', ['a'], { writes: ['x'] }), T('c', ['a'], { writes: ['x'] })]);
  const events = [];
  const s = createScheduler(plan, { onEvent: (e) => events.push(e) });
  s.next(); s.fail('a', 'e1'); s.next(); s.complete('a', { f: 'h' }); s.next(); s.complete('b'); s.next();
  let st = initialState(plan);
  for (const e of events) st = reduce(plan, st, e);
  // compare values: initialState keeps a null-prototype task map (so an id can never hit Object.prototype)
  assert.deepEqual(JSON.parse(JSON.stringify(st)), JSON.parse(JSON.stringify(s.snapshot())));
});

test('invariant: random failures never start a task before its deps or beyond its attempt budget', () => {
  let seed = 12345;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
  for (let round = 0; round < 50; round += 1) {
    const n = 12;
    const tasks = Array.from({ length: n }, (_, i) => T(`t${i}`, Array.from({ length: i }, (_, j) => j).filter(() => rnd() < 0.25).map((j) => `t${j}`), { retryLimit: Math.floor(rnd() * 3), writes: rnd() < 0.3 ? ['shared/'] : [`own/${i}`] }));
    const plan = createPlan(tasks);
    const s = createScheduler(plan, { maxParallel: 3 });
    let guard = 0;
    while (!s.isFinished() && guard++ < 500) {
      const started = s.next();
      const snap = s.snapshot();
      for (const id of started) for (const d of plan.tasks.find((t) => t.id === id).deps) assert.equal(snap.tasks[d].status, 'done');
      const running = plan.tasks.filter((t) => snap.tasks[t.id].status === 'running');
      assert.ok(running.filter((t) => t.writes.includes('shared/')).length <= 1, 'lock violated');
      for (const t of running) if (rnd() < 0.5) { if (rnd() < 0.5) s.complete(t.id); else s.fail(t.id, 'x'); }
      for (const t of plan.tasks) assert.ok(s.snapshot().tasks[t.id].attempts <= 1 + t.retryLimit);
    }
    assert.ok(guard < 500, 'scheduler must terminate');
  }
});

test('review S4: maxParallel is validated, never coerced (0/NaN/negative/1.5/"2" are refused)', () => {
  const plan = createPlan([T('a'), T('b'), T('c')]);
  for (const bad of [0, -1, 1.5, NaN, Infinity, '2', null, {}]) {
    assert.throws(() => createScheduler(plan, { maxParallel: bad }), (e) => e.code === 'E_CONTRACT_INVALID', `maxParallel ${String(bad)} must be refused`);
  }
  assert.equal(createScheduler(plan, { maxParallel: 1 }).next().length, 1);
  assert.equal(createScheduler(plan, { maxParallel: 2 }).next().length, 2);
  assert.equal(createScheduler(plan).next().length, 3, 'omitted means no limit');
});

test('review S6: markStale resets a running or failed dependant instead of leaving it inconsistent', () => {
  const a = createScheduler(createPlan([T('a'), T('b', ['a'])]));
  a.next(); a.complete('a', { f: 'h1' }); a.next();
  assert.equal(a.status('b'), 'running');
  a.markStale('a', 'output changed');
  assert.equal(a.status('a'), 'pending');
  assert.equal(a.status('b'), 'pending', 'a running dependant cannot stay running behind a pending dep');
  const b = createScheduler(createPlan([T('a', [], { retryLimit: 0 }), T('b', ['a'], { retryLimit: 0 })]));
  b.next(); b.complete('a', { f: 'h' }); b.next(); b.fail('b', 'boom');
  assert.equal(b.status('b'), 'failed');
  b.markStale('a', 'output changed');
  assert.equal(b.status('b'), 'pending', 'a failed dependant re-runs when its dependency goes stale');
  assert.equal(b.isFinished(), false);
});
