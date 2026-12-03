// The launcher: every answer the table can give is drawn as a sentence (never blank, never a throw); a move is refused unless a live
// writer answer and a seal check were handed in; the warning and the cost are on the view before the move; each action runs the engine.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createFoldLauncher, sentenceOf, sizeText, stepFailureSentence } from '../../packages/persistence/fold-launcher.js';
import { STEP_STATES, STEP_VARIANTS, decideStepStore } from '../../packages/persistence/step-store-states.js';
import { SWITCH_REASONS } from '../../packages/snapshots/switch.js';
import { memoryTarget, memorySource } from '../../packages/persistence/snapshot-fold-targets.js';
import { runFold, abortFold, FOLD_KEYS } from '../../packages/persistence/snapshot-fold.js';
import { shellT } from '../../packages/tool-runtime/shell.js';

const hash = (t) => createHash('sha256').update(t, 'utf8').digest('hex');
const fixture = () => ({ blobs: [], snapshots: [{ id: 'step-1', stepId: 'step-1', at: 1, order: 1, entries: [], written: null, deleted: null, created: null, kind: 'step', boundary: null, conversation: null, status: 'complete' }], journal: [], meta: [{ id: 'usage', bytes: 0, order: 1 }] });
const crashAt = (name) => { let fired = false; return (n) => { if (n === name && !fired) { fired = true; throw new Error(`crash@${name}`); } }; };
const adapter = () => ({ closed: false, async get() { return null; }, async put() {}, async del() {}, async all() { return []; }, close() { this.closed = true; } });

async function rig(over = {}) {
  const target = memoryTarget(); await target.transaction((tx) => tx.put('meta', { key: 'migration', value: JSON.stringify({ state: 'complete' }) }));
  const source = memorySource(fixture()); const calls = { cutover: 0, uncutover: 0 }; let t = 10000; const old = adapter();
  const deps = {
    source, target, hash, now: () => ++t, lang: 'en', keyStore: 'ok', initial: old,
    canWrite: () => true, lockMechanism: 'navigator.locks', isSealed: async () => source.isSealed(),
    reopenOld: async () => { old.closed = false; return old; }, buildNew: async () => adapter(),
    cutover: async () => { calls.cutover += 1; }, uncutover: async () => { calls.uncutover += 1; }, clearHint: async () => {},
    ...over,
  };
  const engine = (o = {}) => runFold({ source, target, hash, lock: { mode: 'read-write' }, cutover: deps.cutover, now: deps.now, keepOld: true, ...o });
  return { deps, launcher: createFoldLauncher(deps), source, target, calls, engine, old };
}

test('catch-all: every state and variant in the table, a state the launcher does not know, and garbage all render a non-empty sentence in both languages and never throw', () => {
  const decisions = [
    ...Object.entries(STEP_STATES).map(([n, s]) => ({ state: Number(n), sentence: s.sentence, action: s.action })),
    ...Object.values(STEP_VARIANTS).map((v) => ({ state: v.state, variant: 'v', sentence: v.sentence, action: v.action })),
    { state: 99, sentence: 'shell.steps.state.99', action: 'explode' }, { state: 20, sentence: null }, { state: 5, sentence: 'shell.not.a.key' },
    { state: 7, sentence: 12 }, null, undefined, 'text', {}, [], { sentence: () => 1 },
  ];
  for (const lang of ['ar', 'en']) for (const d of decisions) {
    let out; assert.doesNotThrow(() => { out = sentenceOf(lang, d); }, JSON.stringify(d));
    assert.equal(typeof out, 'string'); assert.ok(out.trim().length > 10, `${lang} ${JSON.stringify(d)}`);
    assert.equal(/shell\.|undefined|null|\{n\}/.test(out), false, out);
  }
  assert.equal(sentenceOf('en', { state: 99, sentence: 'shell.steps.state.99' }), shellT('en', 'shell.steps.state.unknown'));
});
test('catch-all, over the decider itself: a spread of fact combinations all give a sentence, and an action only from the known set', () => {
  const flags = ['started', 'cutoverStarted', 'cutover', 'manifest', 'complete', 'aborted', 'reset', 'sealed', 'runningHere', 'runningElsewhere', 'hint', 'marker', 'markerChanged', 'resumeFailed', 'oldRemovalPending', 'oldChanged', 'abortUnfinished'];
  let seed = 7; const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const known = new Set([null, 'continue', 'resume', 'reset', 'resume-reset', 'finish-abort', 'reopen']);
  for (let n = 0; n < 6000; n += 1) {
    const f = { keyStore: rnd() < 0.9 ? 'ok' : 'unavailable', integrity: ['ok', 'missing', 'damaged', 'rewound'][Math.floor(rnd() * 4)], takeover: rnd() < 0.8 ? 'ok' : 'failed', abortedBy: [null, 'user', 'reset'][Math.floor(rnd() * 3)], oldOnlySteps: Math.floor(rnd() * 3), ...Object.fromEntries(flags.map((k) => [k, rnd() < 0.3])) };
    const d = decideStepStore(f);
    assert.ok(sentenceOf('ar', d).trim().length > 10); assert.ok(sentenceOf('en', d).trim().length > 10);
    assert.ok(known.has(d.action), `the table offers ${d.action} and the launcher does not know it`);
  }
});
test('sizeText: megabytes rounded up, gigabytes above a gigabyte, in the language asked', () => {
  assert.equal(sizeText('en', 1), '1 MB'); assert.equal(sizeText('en', 1048577), '2 MB'); assert.equal(sizeText('en', 32910213 * 4), '126 MB');
  assert.equal(sizeText('en', 3 * 1024 * 1048576), '3 GB'); assert.equal(sizeText('ar', 5 * 1048576), `5 ${shellT('ar', 'shell.launcher.unit.mb')}`);
  assert.equal(sizeText('en', NaN), '1 MB');
});
test('view: state 1 draws its sentence, the warning about no restore or rollback and the backup cost in MB BEFORE any move', async () => {
  const r = await rig(); const v = await r.launcher.view();
  assert.deepEqual([v.state, v.store], [1, 'old']); assert.ok(v.actions.includes('start'));
  assert.match(v.warning, /cannot restore a step or go back to the old place until merging exists/); assert.match(v.cost, /\d+ MB/);
  assert.equal(r.calls.cutover, 0, 'reading moved nothing');
  const ar = await (await rig({ lang: 'ar' })).launcher.view(); assert.match(ar.warning, /الدمج/); assert.match(ar.cost, /ميغابايت/);
});
test('refuses to move without a live writer answer or a seal check, and says which; nothing runs', async () => {
  for (const [over, reason] of [[{ canWrite: undefined }, 'no-writer-check'], [{ canWrite: () => false }, 'no-writer'], [{ isSealed: undefined }, 'no-seal-check'], [{ cutover: undefined }, 'no-cutover'], [{ lockMechanism: 'heartbeat' }, 'heartbeat'], [{ lockMechanism: undefined }, 'heartbeat']]) {
    const r = await rig(over); const out = await r.launcher.act('start');
    assert.equal(out.ok, false); assert.equal(out.reason, reason); assert.ok(out.sentence.length > 10);
    assert.equal(r.calls.cutover, 0, reason); assert.equal(await r.target.get('meta', FOLD_KEYS.started), null, reason);
    assert.equal(r.launcher.switch.which(), 'old', 'the old store keeps saving');
  }
});
test('start: a real move through the engine and the switch; the view then reads moved', async () => {
  const r = await rig(); const out = await r.launcher.act('start');
  assert.equal(out.ok, true); assert.equal(r.calls.cutover, 1); assert.equal(r.launcher.switch.which(), 'new');
  assert.equal(out.view.state, 7); assert.equal(out.view.warning, null, 'no warning once nothing is left to move');
  const again = await r.launcher.act('start'); assert.equal(again.reason, 'not-offered');
});
test('continue: a stopped move (state 4) with the old copy changed since is carried to the end by the offered action', async () => {
  const r = await rig();
  await assert.rejects(r.engine({ hook: crashAt('after-manifest') }), /crash/);
  r.source.forceWrite('snapshots', { id: 'late', stepId: 'late', at: 9, order: 2, entries: [], kind: 'step', status: 'complete' });
  const v = await r.launcher.view(); assert.deepEqual([v.state, v.actions.includes('continue')], [4, true]);
  const out = await r.launcher.act('continue'); assert.equal(out.ok, true); assert.equal(out.view.state, 7);
});
test('a refusal is said in words: an emptied old copy refuses the move and the person reads why, and the old store is back', async () => {
  const r = await rig();
  await assert.rejects(r.engine({ hook: crashAt('after-manifest') }), /crash/);
  r.source.emptyOut();
  const out = await r.launcher.act('continue');
  assert.equal(out.ok, false); assert.ok(out.sentence && out.sentence.length > 10, 'the engine reason has a sentence'); assert.equal(r.launcher.switch.which(), 'old');
});
test('finish-abort: an abort whose un-doing failed is offered the action that finishes it, and it is carried out', async () => {
  const r = await rig();
  await assert.rejects(r.engine({ hook: crashAt('after-seal') }), /crash/);
  await assert.rejects(abortFold({ source: r.source, target: r.target, lock: { mode: 'read-write' }, uncutover: async () => { throw new Error('no'); } }), /no/);
  const v = await r.launcher.view(); assert.deepEqual([v.state, v.variant, v.store], [17, 'abort-unfinished', 'none']); assert.ok(v.actions.includes('finish-abort'));
  assert.equal(v.actions.includes('start'), false, 'no start from an unfinished abort');
  const out = await r.launcher.act('finish-abort'); assert.equal(r.calls.uncutover, 1); assert.deepEqual([out.view.state, out.view.variant], [17, null]);
});
test('reset (start again) from a changed-after-cutover move (state 16) runs the engine reset', async () => {
  const r = await rig();
  await assert.rejects(r.engine({ hook: crashAt('after-seal') }), /crash/);
  r.source.forceWrite('snapshots', { id: 'late', stepId: 'late', at: 9, order: 2, entries: [], kind: 'step', status: 'complete' });
  const v = await r.launcher.view(); assert.deepEqual([v.state, v.store], [16, 'none']); assert.ok(v.actions.includes('reset'));
  const out = await r.launcher.act('reset'); assert.notEqual(out.reason, 'failed', String(out.error));
  assert.notEqual((await r.launcher.view()).state, 16);
});
test('acknowledge: needs the sum from the view the person saw; a stale sum records nothing; a non-writer cannot', async () => {
  const r = await rig(); await r.launcher.act('start');
  // a step saved after the move (marker), then one landing in the old copy
  await r.target.transaction((tx) => tx.put('meta', { key: 'steps:first-after-move', value: '1' }));
  r.source.forceWrite('snapshots', { id: 'late', stepId: 'late', at: 9, order: 2, entries: [], kind: 'step', status: 'complete' });
  // the window is opened after the step was saved (a window that watched the marker appear would rightly say 18)
  const first = createFoldLauncher(r.deps); await first.view(); r.launcher = first;
  const v = await r.launcher.view(); assert.deepEqual([v.state, v.n], [19, 1]); assert.ok(v.actions.includes('acknowledge')); assert.equal(typeof v.seenSum, 'string');
  r.source.forceWrite('snapshots', { id: 'late2', stepId: 'late2', at: 10, order: 3, entries: [], kind: 'step', status: 'complete' });
  const stale = await r.launcher.act('acknowledge', { seenSum: v.seenSum }); assert.equal(stale.ok, false); assert.equal(stale.reason, 'changed');
  const fresh = await r.launcher.view(); assert.equal(fresh.n, 2);
  const nw = await rig({ canWrite: () => false });
  assert.equal((await createFoldLauncher({ ...r.deps, canWrite: () => false }).act('acknowledge', { seenSum: fresh.seenSum })).reason, 'no-writer');
  const ok = await r.launcher.act('acknowledge', { seenSum: fresh.seenSum }); assert.equal(ok.ok, true); assert.equal(ok.view.state, 7); assert.ok(nw);
});
test('a store that cannot be read gives the unreadable sentence, no action, and changes nothing', async () => {
  const r = await rig(); r.target.get = async () => { throw new Error('disk gone'); };
  const v = await r.launcher.view(); assert.equal(v.state, null); assert.deepEqual(v.actions, []); assert.equal(v.sentence, shellT('en', 'shell.steps.state.unreadable'));
  const out = await r.launcher.act('start'); assert.equal(out.ok, false); assert.equal(r.calls.cutover, 0);
});
test('open: only state 5 is finished by itself, once; a failed resume is remembered and not retried', async () => {
  let r = await rig(); await assert.rejects(r.engine({ hook: crashAt('after-cutover') }), /crash/);
  const v = await r.launcher.open(); assert.equal(v.state, 7); assert.equal(r.calls.cutover, 1);
  assert.equal((await r.launcher.open()).state, 7, 'a second open runs nothing more');
  r = await rig(); await assert.rejects(r.engine({ hook: crashAt('after-manifest') }), /crash/);
  assert.equal((await r.launcher.open()).state, 4); assert.equal(r.calls.cutover, 0, 'state 4 waits for the person');
  r = await rig(); await assert.rejects(r.engine({ hook: crashAt('after-cutover') }), /crash/);
  r.source.writeSeal = async () => {}; // the seal never lands: the resume is refused (seal-missing)
  const v2 = await r.launcher.open(); assert.equal(v2.variant, 'resume-failed'); assert.equal(v2.store, 'none');
  await r.launcher.open();
  assert.equal((await r.launcher.view()).variant, 'resume-failed', 'remembered for the session');
});
test('resume-reset: a reset that stopped midway (state 15) is finished by the offered action, whatever mode was recorded', async () => {
  let fail = true;
  const r = await rig({ clearHint: async () => { if (fail) throw new Error('stop here'); } });
  assert.equal((await r.launcher.act('start')).ok, true);
  // make the next state a start-over so reset is offered: the old copy changes after the move, with no step saved since (state 16)
  r.source.forceWrite('snapshots', { id: 'late', stepId: 'late', at: 9, order: 2, entries: [], kind: 'step', status: 'complete' });
  const l2 = createFoldLauncher(r.deps); const v = await l2.view(); assert.deepEqual([v.state, v.actions.includes('reset')], [16, true]);
  const stopped = await l2.act('reset'); assert.equal(stopped.ok, false);
  const mid = await l2.view(); assert.deepEqual([mid.state, mid.actions.includes('resume-reset')], [15, true]);
  fail = false;
  const done = await l2.act('resume-reset'); assert.notEqual(done.reason, 'failed', String(done.error));
  assert.notEqual((await l2.view()).state, 15, 'the reset finished');
});

test('A: a heartbeat lock is not exclusive, so the launcher refuses every move on it, in words that say where to open the app, also at open', async () => {
  const r = await rig({ lockMechanism: 'heartbeat' });
  for (const lang of ['ar', 'en']) {
    const out = await createFoldLauncher({ ...r.deps, lang }).act('start');
    assert.equal(out.reason, 'heartbeat'); assert.ok(out.sentence.length > 20);
  }
  await r.launcher.open();
  assert.equal(r.calls.cutover, 0); assert.equal(await r.target.get('meta', FOLD_KEYS.started), null);
  // and a state-5 move (cut over, not finished) is NOT finished by itself on a heartbeat lock
  const q = await rig({ lockMechanism: 'heartbeat' }); await assert.rejects(q.engine({ hook: crashAt('after-cutover') }), /crash/);
  assert.equal(q.calls.cutover, 1); await q.launcher.open();
  assert.equal(await q.target.get('meta', FOLD_KEYS.complete), null, 'nothing was completed at open');
});
test('E: a step that cannot be saved while moving, or with no store, is said in its own sentence, and moving says no copy was saved', () => {
  for (const lang of ['ar', 'en']) {
    const m = stepFailureSentence(lang, { code: 'moving' }); const n = stepFailureSentence(lang, { code: 'no-store' });
    assert.notEqual(m, n); assert.ok(m.length > 20 && n.length > 20);
    assert.notEqual(m, stepFailureSentence(lang, { code: 'sealed' }));
    assert.ok(stepFailureSentence(lang, new Error('x')).length > 10, 'any other failure still reads');
    assert.ok(stepFailureSentence(lang, null).length > 10);
  }
  assert.match(stepFailureSentence('en', { code: 'moving' }), /no copy of this step was saved/);
});
test('F: the view carries the sum as a plain string (a clone keeps it); a view that lost it, or a sum from another list, records nothing', async () => {
  const r = await rig(); await r.launcher.act('start');
  await r.target.transaction((tx) => tx.put('meta', { key: 'steps:first-after-move', value: '1' }));
  r.source.forceWrite('snapshots', { id: 'late', stepId: 'late', at: 9, order: 2, entries: [], kind: 'step', status: 'complete' });
  const first = createFoldLauncher(r.deps); const v = await first.view(); assert.equal(v.state, 19);
  for (const copy of [{ ...v, seenSum: undefined }, { seenSum: 'x'.repeat(64) }, {}, JSON.parse(JSON.stringify({ ...v, seenSum: undefined }))]) {
    const out = await first.act('acknowledge', { seenSum: copy.seenSum });
    assert.equal(out.ok, false); assert.equal((await first.view()).state, 19, 'nothing was recorded');
  }
  assert.equal(typeof JSON.parse(JSON.stringify(v)).seenSum, 'string', 'a plain string survives a clone');
  assert.equal((await first.act('acknowledge', { seenSum: v.seenSum })).ok, true);
});
