// P7 post-10, idea 2, slice 1: the fix loop and its digest.
// Every case here fails on a loop that trusts an exit code, compares only with the previous attempt, or starts without a
// guarded write path.
import test from 'node:test';
import assert from 'node:assert/strict';
import { runFixLoop, isGuardedApply, GUARDED_APPLY, MAX_ATTEMPTS, NO_PROPOSER, STOPPED } from '../../packages/fixloop/loop.js';
import { createFixApplier, APPROVAL_REASON, REFUSED_REASON } from '../../packages/fixloop/apply.js';
import { failureDigest, normaliseLine } from '../../packages/fixloop/digest.js';
import { fixLoopLines } from '../../packages/fixloop/counter.js';
import { t, LANGS } from '../../packages/tool-runtime/strings.js';

// A fake guarded runtime: it records every call and answers however the test needs.
function fakeRuntime(answer = () => ({ ok: true })) {
  const calls = [];
  return {
    calls,
    run: async (id, args, ctx) => { calls.push({ id, args, ctx }); return answer(id, args, ctx); },
  };
}
const applier = (runtime, log) => createFixApplier({ runtime, log });

// A check result in the quality vocabulary. The loop reads `state`; nothing else may produce a pass.
const fail = (id, reason, extra = {}) => ({ id, kind: 'test', state: 'fail', reason, counts: { unit: 'executed test', total: 3, passed: 2, failed: 1, skipped: 0 }, exitCode: 1, ...extra });
const pass = (id = 'p6:test') => ({ id, kind: 'test', state: 'pass', reason: 'all passed', counts: { unit: 'executed test', total: 3, passed: 3, failed: 0, skipped: 0 }, exitCode: 0 });
const patch = { files: [{ path: 'src/a.js', content: 'ok' }] };

test('fixloop: a pass stops the loop and only the judge can say pass', async () => {
  const rt = fakeRuntime();
  const r = await runFixLoop({ check: async () => pass(), propose: async () => { throw new Error('never'); }, apply: applier(rt) });
  assert.equal(r.stopped, 'pass');
  assert.equal(r.attempts.length, 1);
  // A result whose state is not in the closed vocabulary is inconclusive, never a pass - an exit code alone proves nothing.
  const odd = await runFixLoop({ check: async () => ({ id: 'x', kind: 'test', state: 'ok', reason: 'exit 0', exitCode: 0 }), propose: async () => ({}), apply: applier(rt) });
  assert.equal(odd.stopped, 'inconclusive', 'state "ok" is not a pass');
  assert.equal(STOPPED.includes(odd.stopped), true);
});

test('fixloop: an inconclusive check stops the loop and is not treated as a failure', async () => {
  let proposed = 0;
  const r = await runFixLoop({
    check: async () => ({ id: 'p6:test', kind: 'test', state: 'inconclusive', reason: 'zero tests executed (Q1)', counts: { unit: 'executed test', total: 0, passed: 0, failed: 0, skipped: 0 }, exitCode: 0 }),
    propose: async () => { proposed += 1; return { patch }; },
    apply: applier(fakeRuntime()),
  });
  assert.equal(r.stopped, 'inconclusive');
  assert.equal(proposed, 0, 'nothing is proposed for a measurement that failed, not the code');
  assert.equal(r.attempts.length, 1);
});

test('fixloop: a digest that repeats any earlier attempt stops the loop (A, B, A)', async () => {
  const results = [fail('p6:test', 'one fails', { failures: [{ id: 't1', message: 'expected 1 got 2' }] }), fail('p6:test', 'another fails', { failures: [{ id: 't2', message: 'boom' }] }), fail('p6:test', 'one fails', { failures: [{ id: 't1', message: 'expected 1 got 2' }] })];
  let i = 0;
  let proposed = 0;
  const r = await runFixLoop({ check: async () => results[i++], propose: async () => { proposed += 1; return { patch }; }, apply: applier(fakeRuntime()) });
  assert.equal(r.stopped, 'repeated', 'A, B, A is the same failure coming back');
  assert.match(r.reason, /t1/, 'the reason names the failure that came back');
  assert.equal(r.attempts.length, 3);
  assert.equal(proposed, 2, 'it proposed for A and for B, and stopped before proposing for the repeat');
});

test('fixloop: alternating digests A, B, A stop on the third attempt, not after it', async () => {
  const a = fail('p6:test', 'a', { failures: [{ id: 't1', message: 'a' }] });
  const b = fail('p6:test', 'b', { failures: [{ id: 't2', message: 'b' }] });
  const seq = [a, b, a];
  let i = 0;
  const r = await runFixLoop({ check: async () => seq[i++], propose: async () => ({ patch }), apply: applier(fakeRuntime()) });
  assert.equal(r.stopped, 'repeated');
  assert.equal(i, 3, 'the third check ran and stopped the loop; no fourth attempt started');
});

test('fixloop: the same digest twice stops before attempt 3', async () => {
  let i = 0;
  const r = await runFixLoop({ check: async () => fail('p6:test', `failure ${(i += 1)}`), propose: async () => ({ patch }), apply: applier(fakeRuntime()) });
  // The reason differs, so the digest differs: this one runs to max. The identical case is the A, B, A test above; here we pin
  // that a DIFFERENT reason is a different digest and does not stop early.
  assert.equal(r.stopped, 'max');
  assert.equal(r.attempts.length, 3);
});

test('fixloop: a refusing proposer stops with its reason', async () => {
  const r = await runFixLoop({ check: async () => fail('p6:test', 'x'), propose: async () => ({ refuse: true, why: 'the fix needs a decision from you' }), apply: applier(fakeRuntime()) });
  assert.equal(r.stopped, 'refused');
  assert.equal(r.reason, 'the fix needs a decision from you');
});

test('fixloop: an unavailable proposer stops as refused with "no model available to propose a fix", not as error', async () => {
  const r = await runFixLoop({ check: async () => fail('p6:test', 'x'), propose: async () => ({ refuse: true }), apply: applier(fakeRuntime()) });
  assert.equal(r.stopped, 'refused', 'nothing broke: there is simply nothing that can propose');
  assert.equal(r.reason, NO_PROPOSER);
  assert.equal(r.stopped === 'error', false);
});

test('fixloop: a proposer that throws stops as error', async () => {
  const r = await runFixLoop({ check: async () => fail('p6:test', 'x'), propose: async () => { throw new Error('provider exploded'); }, apply: applier(fakeRuntime()) });
  assert.equal(r.stopped, 'error');
  assert.match(r.reason, /provider exploded/);
});

test('fixloop: three attempts, then stop, with what is still failing', async () => {
  let n = 0;
  const r = await runFixLoop({ check: async () => fail('p6:test', `still broken ${(n += 1)}`), propose: async () => ({ patch }), apply: applier(fakeRuntime()) });
  assert.equal(r.stopped, 'max');
  assert.equal(r.attempts.length, 3);
  assert.equal(r.final.state, 'fail', 'the final state is the last check, unchanged');
  assert.match(r.reason, /3 attempts/);
});

test('fixloop: maxAttempts is clamped to 1..3', async () => {
  const run = (maxAttempts) => runFixLoop({ check: async () => fail('p6:test', `x${Math.random()}`), propose: async () => ({ patch }), apply: applier(fakeRuntime()), maxAttempts });
  assert.equal((await run(0)).attempts.length, 1, '0 becomes 1');
  assert.equal((await run(99)).attempts.length, MAX_ATTEMPTS, '99 becomes 3');
  assert.equal((await run(-5)).attempts.length, 1);
  assert.equal((await run(2)).attempts.length, 2);
});

test('fixloop: the per-attempt cap stops with reason budget, and it covers the whole attempt', async () => {
  let t = 0;
  const slowCheck = await runFixLoop({
    check: async () => { t += 120_000; return fail('p6:test', 'slow'); },
    propose: async () => ({ patch }),
    apply: applier(fakeRuntime()),
    now: () => t,
  });
  assert.equal(slowCheck.stopped, 'budget');
  assert.equal(slowCheck.cap, 'attempt');
  assert.equal(slowCheck.attempts.length, 1);
  // A fast check with a slow PROPOSER is just as much of an attempt: the clock covers check, propose and apply.
  let t2 = 0;
  const slowPropose = await runFixLoop({
    check: async () => fail('p6:test', 'x'),
    propose: async () => { t2 += 100_000; return { patch }; },
    apply: applier(fakeRuntime()),
    now: () => t2,
  });
  assert.equal(slowPropose.stopped, 'budget');
  assert.equal(slowPropose.cap, 'attempt');
  assert.equal(slowPropose.attempts[0].ms >= 100_000, true, 'the recorded ms covers the proposal');
});

test('fixloop: a pass that took longer than the attempt cap is still a pass', async () => {
  let t = 0;
  const r = await runFixLoop({
    check: async () => { t += 200_000; return pass(); },
    propose: async () => ({ patch }),
    apply: applier(fakeRuntime()),
    now: () => t,
  });
  assert.equal(r.stopped, 'pass', 'the state is judged first: a slow green run is not a budget stop');
  assert.equal(r.cap, undefined);
});

test('fixloop: the total cap stops with reason budget even when each attempt was short', async () => {
  let t = 0;
  const r = await runFixLoop({
    check: async () => { t += 60_000; return fail('p6:test', `short ${t}`); },
    propose: async () => ({ patch }),
    apply: applier(fakeRuntime()),
    now: () => t,
    totalMs: 120_000,
  });
  assert.equal(r.stopped, 'budget');
  assert.equal(r.cap, 'total');
  assert.equal(r.attempts.length <= 3, true);
});

test('fixloop: an attempt cap larger than the total budget is clamped to it, so the loop still runs once', async () => {
  let t = 0;
  const r = await runFixLoop({
    check: async () => { t += 1_000; return fail(['t1']); },
    propose: async () => ({ patch }),
    apply: applier(fakeRuntime()),
    now: () => t,
    attemptMs: 90_000,
    totalMs: 2_000,
  });
  assert.equal(r.attempts.length, 1, 'a 90s attempt cap inside a 2s total must not refuse to start anything');
  assert.equal(r.stopped, 'budget');
  assert.equal(r.cap, 'total', 'the loop then stops on the real total, not on an attempt cap larger than it');
});

test('fixloop: the total cap is not overshot by starting an attempt that cannot fit', async () => {
  let t = 0;
  const r = await runFixLoop({
    check: async () => { t += 40_000; return fail('p6:test', `short ${t}`); },
    propose: async () => ({ patch }),
    apply: applier(fakeRuntime()),
    now: () => t,
    attemptMs: 90_000,
    totalMs: 120_000,
  });
  // 40s spent of 120s leaves 80s, which cannot hold a 90s attempt: the loop stops instead of starting one and running over.
  assert.equal(r.stopped, 'budget');
  assert.equal(r.cap, 'total');
  assert.equal(r.attempts.length, 1, 'no attempt was started that could not finish inside the total');
  assert.equal(t <= 120_000, true, `the clock never ran past the total (${t})`);
});

test('fixloop: apply goes through the guarded write path and cannot bypass it', async () => {
  // A plain function is not the guarded seam: the loop refuses to start and never runs a check.
  let checked = 0;
  const bare = await runFixLoop({ check: async () => { checked += 1; return fail('p6:test', 'x'); }, propose: async () => ({ patch }), apply: async () => ({ ok: true }) });
  assert.equal(bare.stopped, 'error');
  assert.match(bare.reason, /not the guarded write path/);
  assert.equal(checked, 0, 'nothing ran without a guarded write path');
  assert.equal(isGuardedApply(async () => ({ ok: true })), false);
  // An object that merely looks like one is not one either.
  const lookalike = await runFixLoop({ check: async () => { checked += 1; return fail('p6:test', 'x'); }, propose: async () => ({ patch }), apply: { write: async () => ({ ok: true }) } });
  assert.equal(lookalike.stopped, 'error');
  assert.equal(checked, 0);
  // The real applier carries the seam and writes through the runtime, with the attempt number. Each attempt fails for a
  // different reason, so the loop runs to its limit and every write is visible.
  const rt = fakeRuntime();
  let n = 0;
  const r = await runFixLoop({ check: async () => fail('p6:test', `broken ${(n += 1)}`), propose: async () => ({ patch }), apply: applier(rt) });
  assert.equal(isGuardedApply(applier(rt)), true);
  assert.equal(rt.calls.length, 2, 'one write per attempt that proposed a patch');
  assert.equal(rt.calls[0].id, 'fs.write');
  assert.deepEqual(rt.calls[0].ctx, { attempt: 1 }, 'the attempt number travels with the write');
  assert.deepEqual(rt.calls[1].ctx, { attempt: 2 });
  assert.equal(r.stopped, 'max');
});

test('fixloop: a successful write leaves a trail entry with its attempt number', async () => {
  const log = [];
  const rt = fakeRuntime();
  let n = 0;
  const r = await runFixLoop({ check: async () => fail('p6:test', `broken ${(n += 1)}`), propose: async () => ({ patch }), apply: createFixApplier({ runtime: rt, log }) });
  assert.equal(r.stopped, 'max');
  const writes = log.filter((e) => e && e.kind === 'fixloop.write');
  assert.equal(writes.length, 2, 'one entry per applied patch');
  assert.equal(writes[0].attempt, 1, 'the trail says which attempt wrote');
  assert.equal(writes[1].attempt, 2);
  assert.equal(writes[0].path, 'src/a.js');
  assert.equal(writes[0].ok, true);
});

test('fixloop: a refused write stops the loop instead of checking code that was never written', async () => {
  const rt = fakeRuntime((id, args) => (args.path === 'src/a.js' ? { ok: true } : { ok: false, reason: 'host not in the record' }));
  const r = await runFixLoop({
    check: async () => fail('p6:test', 'x'),
    propose: async () => ({ patch: { files: [{ path: 'src/a.js', content: '1' }, { path: 'src/b.js', content: '2' }] } }),
    apply: applier(rt),
  });
  assert.equal(r.stopped, 'error');
  assert.match(r.reason, /host not in the record/);
  assert.equal(rt.calls.length, 2, 'it stopped at the refused write rather than trying the rest');
});

test('fixloop: an empty patch is a failure, not a success', async () => {
  const rt = fakeRuntime();
  const r = await runFixLoop({ check: async () => fail('p6:test', 'x'), propose: async () => ({ patch: { files: [] } }), apply: applier(rt) });
  assert.equal(r.stopped, 'error', 'checking code that was never written is not progress');
  assert.match(r.reason, /no files/);
  assert.equal(rt.calls.length, 0);
});

// The panel has to be able to say what the loop is doing while a model call is in flight: two minutes of silence reads as a hang.
// The listener hears each step BEFORE it runs, and hears nothing at all once the run has stopped.
test('fixloop: a listener is told each attempt and step, and hears nothing once the run has stopped', async () => {
  const said = [];
  const results = [fail('p6:test', 'still failing', { failures: [{ id: 't1', message: 'a' }] }), pass()];
  let i = 0;
  const r = await runFixLoop({
    check: async () => results[i++],
    propose: async () => ({ patch }),
    apply: applier(fakeRuntime()),
    onProgress: (p) => said.push(`${p.step}${p.attempt}/${p.maxAttempts}`),
  });
  assert.equal(r.stopped, 'pass');
  assert.deepEqual(said, ['check1/3', 'propose1/3', 'apply1/3', 'check2/3'], 'each step before it runs, and nothing after the run stopped');
});

// A panel that throws while drawing must not turn a working run into a broken one.
test('fixloop: a listener that throws does not stop or break the run', async () => {
  const results = [fail('p6:test', 'still failing', { failures: [{ id: 't1', message: 'a' }] }), pass()];
  let i = 0;
  const r = await runFixLoop({
    check: async () => results[i++],
    propose: async () => ({ patch }),
    apply: applier(fakeRuntime()),
    onProgress: () => { throw new Error('the panel broke'); },
  });
  assert.equal(r.stopped, 'pass');
  assert.equal(r.attempts.length, 2);
});

test('digest: the same failure normalises to one digest, and a different failure does not', () => {
  const one = failureDigest(fail('p6:test', 'AssertionError: expected 1 got 2 at /tmp/x/test.js:41:9 in 12ms'));
  const two = failureDigest(fail('p6:test', 'AssertionError: expected 1 got 2 at /home/me/build/test.js:88:3 in 340ms'));
  const other = failureDigest(fail('p6:test', 'AssertionError: expected 1 got 3'));
  assert.equal(one, two, 'paths, positions and timings are noise');
  assert.notEqual(one, other, 'a different expectation is a different failure');
  assert.equal(one.length, 64);
  assert.equal(normaliseLine('at Object.<anonymous> (/a/b/c.js:1:1)'), '');
  // A long run of digits is a value, not a hash: two different expected numbers must stay two different failures.
  assert.notEqual(failureDigest(fail('p6:test', 'expected 1234567890 got 7')), failureDigest(fail('p6:test', 'expected 1234567891 got 7')));
  // A real hex hash is noise and normalises away.
  assert.equal(normaliseLine('build 9f2c1ab7d3e4 done'), 'build <hash> done');
});

// The attempt cap has to fit inside the clock a real fix-sized model call runs on. A 90 s ceiling cut every honest proposal
// short before the port's own deadline could even fire, which would have wasted the port fix.
test('fixloop: an attempt cap sized for a fix-sized model call is honored, not clamped to 90 s', async () => {
  let clock = 0;
  const now = () => clock;
  const results = [fail('p6:test', 'still failing', { failures: [{ id: 't1', message: 'a' }] }), pass()];
  let i = 0;
  const r = await runFixLoop({
    // An attempt that costs 400 s: longer than the old 90 s ceiling, inside the 600 s cap this run asks for.
    check: async () => { clock += 200000; return results[i++]; },
    propose: async () => { clock += 200000; return { patch }; },
    apply: applier(fakeRuntime()),
    attemptMs: 600000,
    totalMs: 1500000,
    now,
  });
  assert.equal(r.stopped, 'pass', 'the first attempt was inside its own cap, so the loop went on to attempt 2');
  assert.equal(r.attempts.length, 2);
});

test('fixloop: the attempt cap still clamps at its ceiling, and an absurd cap is still a bound', async () => {
  let clock = 0;
  const now = () => clock;
  const results = [fail('p6:test', 'still failing', { failures: [{ id: 't1', message: 'a' }] }), pass()];
  let i = 0;
  const r = await runFixLoop({
    check: async () => { clock += 200000; return results[i++]; },
    propose: async () => { clock += 200000; return { patch }; },
    apply: applier(fakeRuntime()),
    attemptMs: 99999999,
    totalMs: 99999999,
    now,
  });
  assert.equal(r.stopped, 'pass', 'an absurd cap is clamped to the ceiling, which still fits one real attempt');
});

// A write the app holds for a person's permission is a WAIT, not the end of the run. The loop keeps the attempt alive, tells
// the panel which attempt is waiting, and carries on the moment the grant lands - so one repair costs one press of Allow,
// not a stop and then a second press of Fix it.
test('fixloop: a write held for permission waits, says which attempt is waiting, and continues when the grant lands', async () => {
  let clock = 0;
  const now = () => clock;
  let calls = 0;
  const runtime = {
    run: async () => {
      calls += 1;
      if (calls === 1) return { ok: false, code: 'E_TOOL_PENDING_APPROVAL', why: 'write', pendingId: 'pending-1' };
      return { ok: true };
    },
    resolution: (id) => (id !== 'pending-1' || clock < 1500 ? null : { granted: true, ok: true, result: { ok: true } }),
  };
  const progress = [];
  const results = [fail('p6:test', 'still failing', { failures: [{ id: 't1', message: 'a' }] }), pass()];
  let i = 0;
  const r = await runFixLoop({
    check: async () => results[i++],
    propose: async () => ({ patch }),
    apply: createFixApplier({ runtime, sleep: async (ms) => { clock += ms; } }),
    now,
    onProgress: (p) => progress.push(p),
  });
  assert.equal(r.stopped, 'pass', 'the run went on after the grant and the second check passed');
  assert.equal(r.attempts.length, 2);
  assert.deepEqual(r.attempts[0].written, ['src/a.js'], 'the granted write counts as written in the attempt it belongs to');
  const waiting = progress.filter((p) => p.step === 'waiting');
  assert.equal(waiting.length, 1, 'the panel was told the attempt is waiting');
  assert.equal(waiting[0].attempt, 1);
  assert.equal(waiting[0].maxAttempts, MAX_ATTEMPTS);
});

// Nobody answered. An attempt cannot wait forever: the run's own clock is the bound, and the stop says what to press.
test('fixloop: a write nobody answers stops the loop at the clock with the sentence a person can act on', async () => {
  let clock = 0;
  const runtime = {
    run: async () => ({ ok: false, code: 'E_TOOL_PENDING_APPROVAL', reason: 'this call is waiting for approval', pendingId: 'pending-1' }),
    resolution: () => null,
  };
  const r = await runFixLoop({
    check: async () => fail('p6:test', 'still failing', { failures: [{ id: 't1', message: 'a' }] }),
    propose: async () => ({ patch }),
    apply: createFixApplier({ runtime, sleep: async (ms) => { clock += ms; } }),
    now: () => clock,
    attemptMs: 60000,
    totalMs: 300000,
  });
  assert.equal(r.stopped, 'error');
  assert.equal(r.reason, APPROVAL_REASON, 'the reason is the sentence a person reads, not the code');
  assert.equal(r.attempts.length, 1);
  assert.deepEqual(r.attempts[0].written, [], 'nothing was written');
});

// The person said no. The run stops on the refusal itself, so the panel can say the fix was refused instead of leaving the
// waiting sentence on the screen.
test('fixloop: a refusal in the panel stops the run with the refusal as its reason', async () => {
  let clock = 0;
  const runtime = {
    run: async () => ({ ok: false, code: 'E_TOOL_PENDING_APPROVAL', pendingId: 'pending-1' }),
    resolution: () => ({ granted: false }),
  };
  const r = await runFixLoop({
    check: async () => fail('p6:test', 'still failing', { failures: [{ id: 't1', message: 'a' }] }),
    propose: async () => ({ patch }),
    apply: createFixApplier({ runtime, sleep: async (ms) => { clock += ms; } }),
    now: () => clock,
  });
  assert.equal(r.stopped, 'refused', 'a refusal is its own stop reason, not an error');
  assert.equal(r.reason, REFUSED_REASON);
  assert.deepEqual(r.attempts[0].written, [], 'nothing was written');
});

test('fixloop: an attempt says how long the proposer took, and says nothing when it never asked', async () => {
  // Why: a slow runner can time out the model port, and the only way to tell a slow proposer from a wrong patch is to have the
  // attempt carry the proposal's own time next to the attempt's total.
  let n = 0;
  const r = await runFixLoop({
    check: async () => fail('p6:test', `still ${n}`),
    propose: async () => { await new Promise((res) => setTimeout(res, 40)); n += 1; return { patch }; },
    apply: applier(fakeRuntime()),
    maxAttempts: 2,
    attemptMs: 5000,
    totalMs: 20000,
  });
  assert.equal(r.attempts.length, 2);
  const first = r.attempts[0];
  assert.equal(typeof first.proposeMs, 'number', 'the attempt that asked the proposer records how long it took');
  assert.ok(first.proposeMs >= 30, 'the recorded time is the proposer call itself, not a placeholder: ' + first.proposeMs);
  assert.ok(first.proposeMs <= first.ms, 'the proposal time is part of the attempt, never more than it');
  assert.equal(r.attempts[1].proposeMs, null, 'the attempt that stopped at the cap never asked the proposer, so it reports null rather than 0');
  // A passing check never asks either.
  const green = await runFixLoop({ check: async () => pass(), propose: async () => { throw new Error('never'); }, apply: applier(fakeRuntime()) });
  assert.equal(green.attempts[0].proposeMs, null);
});

// The limit must reach the person before the loop does any work, not only in the sentence after it stops: a run that starts
// silently and announces "3 attempts" at the end told them nothing while it was spending their time and their model calls.
test('fixloop: the attempt limit is announced before the first attempt does any work', async () => {
  const rt = fakeRuntime();
  const events = [];
  const order = [];
  let n = 0;
  let k = 0;
  const r = await runFixLoop({
    // A different failure each time, so the loop keeps trying: the same failure twice is its own (correct) early stop.
    check: async () => { order.push('check'); k += 1; return fail('p6:test', 'boom ' + k); },
    propose: async () => { order.push('propose'); n += 1; return { patch: { files: [{ path: 'src/a.js', content: 'v' + n }] } }; },
    apply: applier(rt),
    onProgress: (e) => { events.push(e); order.push('progress:' + e.step); },
  });
  assert.equal(r.stopped, 'max');
  assert.ok(events.length > 0, 'the loop reported progress at all');
  assert.equal(events[0].attempt, 1, 'the first event is attempt 1');
  assert.equal(events[0].maxAttempts, MAX_ATTEMPTS, 'and it carries the loop\'s own limit');
  assert.equal(order[0], 'progress:check', 'the limit is on screen before the first check runs, not after it');
});

// A loop that ends without a passing check is a stop, and it must read like the other refusals: the last attempt is not a
// result, and nothing in the lines says the work is done.
test('fixloop: a loop that ends at the limit says so, and never reports its last attempt as a result', async () => {
  const rt = fakeRuntime();
  let n = 0;
  let k = 0;
  const r = await runFixLoop({
    check: async () => { k += 1; return fail('p6:test', 'still broken ' + k); },
    propose: async () => { n += 1; return { patch: { files: [{ path: 'src/a.js', content: 'attempt-' + n }] } }; },
    apply: applier(rt),
  });
  assert.equal(r.stopped, 'max');
  assert.equal(r.attempts.length, MAX_ATTEMPTS, 'it used the whole announced budget');
  for (const lang of LANGS) {
    const lines = fixLoopLines(r, lang);
    assert.ok(lines.includes(t(lang, 'fixloop.stopped.max', { max: MAX_ATTEMPTS })), `${lang}: the stop names the limit`);
    assert.equal(lines.includes(t(lang, 'fixloop.stopped.pass')), false, `${lang}: a stop is not a pass`);
  }
  assert.equal(r.verified === true, false, 'the loop result is not a verified result');
});
