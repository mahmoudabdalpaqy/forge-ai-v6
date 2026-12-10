// P7 post-10, idea 2, slice 3: the loop as the page uses it - one offer, one run, one snapshot before the first write.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPageFixLoop } from '../../packages/fixloop/page.js';
import { createFixApplier } from '../../packages/fixloop/apply.js';
import { GUARDED_APPLY } from '../../packages/fixloop/loop.js';
import { t } from '../../packages/tool-runtime/strings.js';

/** A project the "app" holds, and the calls it sees. */
function page(over) {
  const state = { files: { 'app.js': 'let a = 1;' }, snapshots: 0, checks: 0, model: 0, writes: [], checkAnswer: null };
  const runtime = {
    run: async (id, args) => {
      state.writes.push({ id, args });
      state.files[args.path] = args.content;
      return { ok: true };
    },
  };
  const loop = createPageFixLoop({
    check: async () => { state.checks += 1; return typeof state.checkAnswer === 'function' ? state.checkAnswer(state.checks) : state.checkAnswer; },
    propose: async () => { state.model += 1; return { patch: { files: [{ path: 'app.js', content: 'let a = 2;' }] } }; },
    apply: createFixApplier({ runtime, toolId: 'project.write' }),
    snapshot: async () => { state.snapshots += 1; },
    lang: 'en',
    ...(over || {}),
  });
  return { loop, state };
}

test('fixloop: the page loop offers the question and starts nothing', () => {
  const { loop, state } = page();
  assert.equal(loop.offer(), null, 'no check has failed yet, so there is nothing to offer');
  loop.afterCheck([]);
  assert.equal(loop.offer(), null, 'a pass offers nothing');
  const failed = loop.afterCheck(['ERROR boom']);
  assert.equal(failed, true);
  // The limit is in the question, before anything is spent: the person deciding whether to pay for a fix is told how many
  // attempts it can take.
  assert.equal(loop.offer(), t('en', 'fixloop.offer', { max: 3 }));
  assert.match(loop.offer(), /3 attempts/, 'the question carries the limit');
  assert.equal(state.checks + state.model + state.snapshots + state.writes.length, 0, 'offering started nothing');
});

// The gate's own result is already a check result: handed to afterCheck it must be judged as the failure it is, not mapped a
// second time into "the app's check returned [object Object]". Without this a failing gate offers nothing to fix.
test('fixloop: a quality-shaped check result is judged as itself, and a failing one offers the fix', () => {
  const { loop } = page();
  const gateFail = { id: 'p6:page-probe', kind: 'e2e', state: 'fail', reason: 'Gate: index.html asks for app.js, which is not in the project.', failures: [{ id: 'p6:missing:app.js', line: 'index.html asks for app.js' }], exitCode: 1, counts: { unit: 'page load', total: 1, passed: 0, failed: 1, skipped: 0 } };
  assert.equal(loop.afterCheck(gateFail), true, 'a failing gate is a failure to fix');
  assert.equal(loop.lastCheck().reason, gateFail.reason, 'its own reason travels, not a mapping of it');
  assert.equal(loop.lastCheck().failures.length, 1, 'and its failures');
  assert.equal(loop.offer(), t('en', 'fixloop.offer', { max: 3 }));
  const gateCouldNotRun = { id: 'p6:page-probe', kind: 'e2e', state: 'inconclusive', reason: 'no browser', exitCode: 1, counts: { unit: 'page load', total: 1, passed: 0, failed: 0, skipped: 1 } };
  assert.equal(loop.afterCheck(gateCouldNotRun), false, 'a gate that measured nothing offers nothing');
  assert.equal(loop.offer(), null);
});

test('fixloop: a page run with a failing check then a pass reports attempt 2 of 3 and passed', async () => {
  const { loop, state } = page();
  state.checkAnswer = (n) => (n === 1 ? ['ERROR app.js failed'] : []);
  loop.afterCheck(['ERROR app.js failed']);
  const out = await loop.run();
  assert.equal(out.started, true);
  assert.equal(out.result.stopped, 'pass');
  assert.deepEqual([...out.lines], ['Attempt 2 of 3', 'passed', t('en', 'fixloop.changes.kept')]);
  assert.equal(state.model, 1);
  assert.deepEqual(state.writes.map((w) => w.id), ['project.write'], 'the write goes through the page-local tool');
  assert.equal(state.files['app.js'], 'let a = 2;');
});

test('fixloop: a page run takes exactly one snapshot, before its first write, whatever the number of attempts', async () => {
  const order = [];
  const { loop, state } = page({
    snapshot: async () => { order.push('snapshot'); state.snapshots += 1; },
  });
  // A different failure each attempt, so the loop is not stopped by its own repeat rule and really writes more than once.
  let k = 0;
  const runtime = { run: async (id, args) => { order.push('write'); state.files[args.path] = args.content; return { ok: true }; } };
  const fresh = createPageFixLoop({
    check: async () => [`ERROR e${(k += 1)}`],
    propose: async () => ({ patch: { files: [{ path: 'app.js', content: 'let a = 3;' }] } }),
    apply: createFixApplier({ runtime, toolId: 'project.write' }),
    snapshot: async () => { order.push('snapshot'); },
    lang: 'en',
  });
  fresh.afterCheck(['ERROR still broken']);
  const out = await fresh.run();
  assert.ok(out.result.attempts.length >= 2, 'more than one attempt ran');
  assert.deepEqual(order.slice(0, 2), ['snapshot', 'write'], 'the snapshot comes before the first write');
  assert.equal(order.filter((x) => x === 'snapshot').length, 1, 'one snapshot for the run, not one per attempt');
});

test('fixloop: a page run without the guarded runtime refuses to start', () => {
  // A plain applier must not be wrapped into a "guarded" one: the constructor refuses it, so no run can ever be built on it.
  assert.throws(() => page({ apply: { write: async () => ({ ok: true }) } }), /must be the guarded write path/);
  assert.throws(() => page({ apply: null }), /must be the guarded write path/);
});

test('fixloop: a run with no failing check never starts, and says why', async () => {
  const { loop, state } = page();
  loop.afterCheck([]);
  const out = await loop.run();
  assert.equal(out.started, false);
  assert.match(out.why, /no failing check/);
  assert.equal(state.checks, 0);
});

test('fixloop: a snapshot that throws stops the run before anything is written', async () => {
  const state = { writes: 0 };
  const runtime = { run: async () => { state.writes += 1; return { ok: true }; } };
  const loop = createPageFixLoop({
    check: async () => ['ERROR boom'],
    propose: async () => ({ patch: { files: [{ path: 'app.js', content: 'x' }] } }),
    apply: createFixApplier({ runtime, toolId: 'project.write' }),
    snapshot: async () => { throw new Error('the undo stack is full'); },
    lang: 'en',
  });
  loop.afterCheck(['ERROR boom']);
  const out = await loop.run();
  assert.equal(state.writes, 0, 'no write without a way back');
  assert.equal(out.result.stopped, 'error');
  assert.match(out.result.reason, /could not be snapshotted/);
});

test('fixloop: the page loop hands the loop a check result it judged, never the raw array', async () => {
  const seen = [];
  const loop = createPageFixLoop({
    check: async () => [],
    propose: async () => ({ patch: { files: [{ path: 'app.js', content: 'x' }] } }),
    apply: { [GUARDED_APPLY]: true, write: async () => ({ ok: true, written: ['app.js'] }) },
    snapshot: async () => {},
    loop: async (input) => { const r = await input.check({ attempt: 1 }); seen.push(r); return { attempts: [], stopped: 'pass', reason: 'ok', maxAttempts: 3, final: r }; },
    lang: 'en',
  });
  loop.afterCheck(['ERROR boom']);
  await loop.run();
  assert.equal(seen.length, 1);
  assert.equal(seen[0].state, 'pass', 'the raw [] was mapped through the judge before the loop saw it');
});

// The clocks a fix-sized call needs travel with the page loop, so the caller sets them once and every run uses them; a run can
// still ask for its own.
test('fixloop: the page loop hands the fix-sized clocks it was given to the run', async () => {
  const seen = [];
  const stub = async (deps) => { seen.push({ attemptMs: deps.attemptMs, totalMs: deps.totalMs }); return { attempts: [], stopped: 'pass', reason: 'the check passed', maxAttempts: 3, final: null }; };
  const { loop } = page({ loop: stub, attemptMs: 600000, totalMs: 1500000 });
  loop.afterCheck(['ERROR boom']);
  await loop.run();
  assert.deepEqual(seen[0], { attemptMs: 600000, totalMs: 1500000 }, 'the loop ran under the clocks it was built with');
  await loop.run({ attemptMs: 120000 });
  assert.deepEqual(seen[1], { attemptMs: 120000, totalMs: 1500000 }, 'a run that asks for its own attempt cap gets it');
});
