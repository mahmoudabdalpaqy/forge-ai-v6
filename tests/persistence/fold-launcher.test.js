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
  const flags = ['started', 'cutoverStarted', 'cutover', 'manifest', 'complete', 'aborted', 'reset', 'sealed', 'runningHere', 'runningElsewhere', 'hint', 'marker', 'markerChanged', 'resumeFailed', 'oldRemovalPending', 'oldChanged', 'abortUnfinished', 'oldLostRows', 'migrated'];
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
    assert.equal(r.launcher.store(), 'old', 'the old store keeps saving');
  }
});
test('start: a real move through the engine and the switch; the view then reads moved', async () => {
  const r = await rig(); const out = await r.launcher.act('start');
  assert.equal(out.ok, true); assert.equal(r.calls.cutover, 1); assert.equal(r.launcher.store(), 'new');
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
  assert.equal(out.ok, false); assert.ok(out.sentence && out.sentence.length > 10, 'the engine reason has a sentence'); assert.equal(r.launcher.store(), 'old');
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

test('1: the screen and the switch agree: finish-abort from a session that began with no store opens the old store the screen names, and the action is ok', async () => {
  const r = await rig({ initial: null });
  await assert.rejects(r.engine({ hook: crashAt('after-seal') }), /crash/);
  await assert.rejects(abortFold({ source: r.source, target: r.target, lock: { mode: 'read-write' }, uncutover: async () => { throw new Error('no'); } }), /no/);
  assert.equal(r.launcher.store(), 'none');
  const out = await r.launcher.act('finish-abort');
  assert.equal(out.ok, true, JSON.stringify([out.reason, out.sentence]));
  assert.equal(out.view.store, 'old'); assert.equal(r.launcher.store(), 'old', 'the screen says old and the switch holds old');
  await r.launcher.db.put('meta', { id: 'x' }); // a step saves: no no-store refusal
  assert.equal(out.mismatch, false);
});
test('1: a store the screen names but the switch does not hold has a button and a sentence that says steps are not being saved', async () => {
  const r = await rig({ initial: null });
  const v = await r.launcher.view();
  assert.equal(v.store, 'old'); assert.equal(r.launcher.store(), 'none');
  assert.ok(v.actions.includes('retry-store')); assert.match(v.sentence, /not open|not being saved/);
  const out = await r.launcher.act('retry-store'); assert.equal(out.ok, true); assert.equal(r.launcher.store(), 'old');
  assert.equal((await r.launcher.view()).actions.includes('retry-store'), false);
});
test('1: a reset that worked is reported as done, not as a failure with fold-not-done', async () => {
  const r = await rig(); await r.launcher.act('start');
  r.source.forceWrite('snapshots', { id: 'late', stepId: 'late', at: 9, order: 2, entries: [], kind: 'step', status: 'complete' });
  r.source.forceWrite('journal', { id: 'j-late', stepId: 'late', at: 9 });
  const l = createFoldLauncher({ ...r.deps, initial: null });
  const v = await l.view();
  assert.ok(v.actions.includes('reset'), `reset is offered (state ${v.state})`);
  const out = await l.act('reset'); assert.equal(out.ok, true, JSON.stringify([out.reason, out.sentence])); assert.equal(out.reason, undefined);
  assert.equal(out.mismatch, false); assert.equal(l.store(), out.view.store === 'keep' ? l.store() : out.view.store);
});
test('2: a person who moved in this window and typed the first step is not told the place changed; Check again agrees', async () => {
  const r = await rig(); await r.launcher.act('start');
  await r.target.transaction((tx) => tx.put('meta', { key: 'steps:first-after-move', value: '1' }));
  const v = await r.launcher.view(); assert.notEqual(v.state, 18, 'the app\'s own first step is not an alarm'); assert.equal(v.state, 7);
  assert.equal((await r.launcher.act('reopen')).view.state, 7);
});
test('3: the lost-rows state offers no action the engine would refuse', async () => {
  const r = await rig(); await assert.rejects(r.engine({ hook: crashAt('after-manifest') }), /crash/);
  r.source.forceRemove('snapshots', 'step-1');
  const v = await r.launcher.view(); assert.deepEqual([v.state, v.variant, v.actions], [4, 'lost-rows', []]);
  assert.ok(v.sentence.length > 20); assert.equal(v.warning, null);
});
test('5: the launcher hands out no switch; on a heartbeat lock no button that cannot work is drawn, in any state, and the sentence names the route out', async () => {
  const r = await rig({ lockMechanism: 'heartbeat' });
  assert.equal(r.launcher.switch, undefined);
  for (const crash of [null, 'after-manifest', 'after-cutover', 'after-seal']) {
    const q = await rig({ lockMechanism: 'heartbeat' }); if (crash) await assert.rejects(q.engine({ hook: crashAt(crash) }), /crash/);
    const v = await q.launcher.view();
    for (const move of ['start', 'continue', 'reset', 'resume-reset', 'finish-abort', 'retry-store']) assert.equal(v.actions.includes(move), false, `${crash}: ${move}`);
    assert.equal(v.warning, null); assert.equal(v.cost, null);
    assert.match(v.sentence, /https/, `${crash}: names the https route`);
  }
});
test('6: the cost counts UTF-8 bytes, rounded up, and is not read again by a second view', async () => {
  const text = 'ا'.repeat(600000); // 1.2 MB of bytes, 0.6 M characters
  const r = await rig(); await r.source.write('blobs', { id: 'big', sha256: 'big', text, bytes: 1200000 });
  let reads = 0; const real = r.source.readStore.bind(r.source); r.source.readStore = async (n) => { reads += 1; return real(n); };
  const v = await r.launcher.view();
  const bytes = ['blobs', 'snapshots', 'journal', 'meta'].reduce((a, n) => a, 0);
  const want = Math.ceil(new TextEncoder().encode(JSON.stringify(await real('blobs'))).length * 1.31 * 4 / 1048576);
  const got = Number((v.cost.match(/(\d+(?:\.\d+)?) MB/) || [])[1]);
  assert.ok(got >= want, `cost ${got} MB must cover ${want} MB of backups (${bytes})`);
  const after = reads; await r.launcher.view(); assert.equal(reads - after, 0, `a second view does not read the old stores again (${reads - after})`);
});
test('retry-store: after done with a failed buildNew the view offers retry and it works once the store opens', async () => {
  let ok = false; const r = await rig({ buildNew: async () => { if (!ok) throw new Error('no db'); return adapter(); } });
  const out = await r.launcher.act('start'); assert.equal(out.ok, false);
  const v = await r.launcher.view(); assert.equal(v.store, 'new'); assert.ok(v.actions.includes('retry-store'));
  assert.match(v.sentence, /./);
  ok = true; const again = await r.launcher.act('retry-store'); assert.equal(again.ok, true); assert.equal(r.launcher.store(), 'new');
});
test('heartbeat with a stopped move (state 5): the sentence says we cannot tell from here whether the move finished; it never claims the move did not happen here', async () => {
  for (const lang of ['ar', 'en']) {
    const q = await rig({ lockMechanism: 'heartbeat', lang });
    await assert.rejects(q.engine({ hook: crashAt('after-cutover') }), /crash/);
    const v = await q.launcher.view();
    assert.equal(v.state, 5);
    assert.equal(v.sentence.includes(shellT(lang, 'shell.launcher.refuse.heartbeat')), false, `${lang}: the plain heartbeat refusal sits next to a move nobody confirmed either way`);
    assert.ok(v.sentence.includes(shellT(lang, 'shell.launcher.heartbeat.move-uncertain')), `${lang}: the state-5 heartbeat sentence`);
    assert.equal(v.actions.some((a) => ['start', 'continue', 'reset', 'resume-reset', 'finish-abort'].includes(a)), false, 'no move button on a heartbeat lock');
    // Any other state keeps the plain heartbeat sentence: it names no half-done move, so "not moved here" is true there.
    const p = await rig({ lockMechanism: 'heartbeat', lang });
    const v1 = await p.launcher.view();
    assert.equal(v1.state, 1);
    assert.ok(v1.sentence.includes(shellT(lang, 'shell.launcher.refuse.heartbeat')), `${lang}: state 1 keeps the plain heartbeat sentence`);
  }
});

test('open: a reloaded window after a completed move adopts the new store - the sealed old one is closed and a write lands in the new one', async () => {
  const r = await rig(); assert.equal((await r.launcher.act('start')).ok, true); assert.equal(await r.source.isSealed(), true);
  let closedOld = 0; let builtNew = 0; const puts = [];
  const old2 = adapter(); old2.close = () => { closedOld += 1; };
  const fresh = adapter(); fresh.put = async (t, k) => { puts.push([t, k]); };
  // The reload, exactly as boot builds it: the old adapter as initial, the fold rows already complete, the hint set by the cutover.
  const r2 = await rig({ target: r.target, source: r.source, initial: old2, hint: true, isSealed: async () => r.source.isSealed(), buildNew: async () => { builtNew += 1; return fresh; } });
  assert.equal(r2.launcher.store(), 'old', 'creation still holds the old adapter, as boot hands it');
  await r2.launcher.open();
  assert.equal(r2.launcher.store(), 'new'); assert.equal(closedOld, 1, 'the sealed old adapter is closed, not held'); assert.equal(builtNew, 1);
  await r2.launcher.db.put('meta', { key: 'probe', value: '1' });
  assert.deepEqual(puts, [['meta', { key: 'probe', value: '1' }]], 'a write through the switch lands in the new store');
  const v = await r2.launcher.view(); assert.equal(v.store, 'new');
});
test('a window that did not move but now HOLDS the new store and can write is not told to reopen when the first step marker appears (run 8, msedge: the steps landed under the reopen sentence)', async () => {
  const r = await rig();
  let builtNew = 0; const old2 = adapter(); const fresh = adapter();
  // Window B was open before the move, on the old store; it saw no marker at open.
  const r2 = await rig({ target: r.target, source: r.source, initial: old2, isSealed: async () => r.source.isSealed(), buildNew: async () => { builtNew += 1; return fresh; } });
  assert.equal((await r2.launcher.view()).state, 1);
  assert.equal((await r.launcher.act('start')).ok, true);
  const adopted = await r2.launcher.view(); assert.equal(adopted.state, 7); assert.equal(r2.launcher.store(), 'new', 'B adopted the new store at the lock grant');
  // B (now the writer) saves its first step: the marker row appears.
  await r.target.transaction((tx) => tx.put('meta', { key: 'steps:first-after-move', value: '1' }));
  const v = await r2.launcher.view();
  assert.notEqual(v.state, 18, 'steps are saving in the right place: no reopen sentence'); assert.equal(v.state, 7); assert.deepEqual(v.actions, []);
  assert.equal(r2.launcher.store(), 'new');
});
test('control: a window that still holds the OLD store when the marker appears is still told the place changed (state 18)', async () => {
  const r = await rig();
  const old2 = adapter();
  const r2 = await rig({ target: r.target, source: r.source, initial: old2, canWrite: () => false, isSealed: async () => r.source.isSealed() });
  assert.equal((await r2.launcher.view()).state, 1);
  assert.equal((await r.launcher.act('start')).ok, true);
  await r.target.transaction((tx) => tx.put('meta', { key: 'steps:first-after-move', value: '1' }));
  const v = await r2.launcher.view(); assert.equal(v.state, 18); assert.deepEqual(v.actions, ['reopen']);
});
test('open: a window before any move keeps the old store and builds nothing', async () => {
  let builtNew = 0;
  const r = await rig({ buildNew: async () => { builtNew += 1; return adapter(); } });
  await r.launcher.open();
  assert.equal(r.launcher.store(), 'old'); assert.equal(builtNew, 0);
});

test('resume-reset after a completed move, holding the sealed old store (the real page at reload): the reset is the success it is, and the new store is adopted', async () => {
  const r = await rig(); assert.equal((await r.launcher.act('start')).ok, true); assert.equal(await r.source.isSealed(), true);
  // The reload: a new launcher holds a sealed old adapter, the reset row says a fresh reset was interrupted.
  const old2 = adapter();
  await r.target.transaction((tx) => tx.put('meta', { key: FOLD_KEYS.reset, value: JSON.stringify({ mode: 'fresh', at: 1 }) }));
  const r2 = await rig({ target: r.target, source: r.source, initial: old2, hint: true, isSealed: async () => r.source.isSealed() });
  const out = await r2.launcher.act('resume-reset');
  assert.equal(out.ok, true, JSON.stringify({ reason: out.reason, sentence: out.sentence }));
  assert.equal(r2.launcher.store(), 'new');
  await r2.launcher.db.put('meta', { key: 'probe', value: '1' });
});

test('no migration fact: state 1 does NOT draw the start button, the sentence says the steps are safe in the old place and keep saving there - and never names a copy no wired flow completes - and act("start") is refused not-offered', async () => {
  // The real page today: no flow has completed the project-copy migration, so the row the fold needs is absent.
  const target = memoryTarget();
  const source = memorySource(fixture()); let t = 10000; const old = adapter();
  const launcher = createFoldLauncher({
    source, target, hash, now: () => ++t, lang: 'en', keyStore: 'ok', initial: old,
    canWrite: () => true, lockMechanism: 'navigator.locks', isSealed: async () => source.isSealed(),
    reopenOld: async () => old, buildNew: async () => adapter(),
    cutover: async () => {}, uncutover: async () => {}, clearHint: async () => {},
  });
  const v = await launcher.view();
  assert.equal(v.state, 1); assert.equal(v.variant, 'unmigrated'); assert.equal(v.store, 'old');
  assert.equal(v.actions.includes('start'), false, JSON.stringify(v.actions));
  assert.match(v.sentence, /safe in the old place and keep saving there/i);
  assert.match(v.sentence, /not available yet in this version/i);
  assert.doesNotMatch(v.sentence, /copy|completed|preparing|project/i, 'no promise of progress and no named thing the user cannot see');
  const out = await launcher.act('start');
  assert.equal(out.ok, false); assert.equal(out.reason, 'not-offered');
  assert.equal(await target.get('meta', FOLD_KEYS.started), null, 'nothing moved');
});

test('open: a HEARTBEAT window reloaded after another window completed the move adopts the new store too - the sentence says the steps are in the new place and they really are saved there', async () => {
  const r = await rig(); assert.equal((await r.launcher.act('start')).ok, true); assert.equal(await r.source.isSealed(), true);
  const old2 = adapter(); const fresh = adapter(); const puts = [];
  fresh.put = async (t, k) => { puts.push([t, k]); };
  const r2 = await rig({ target: r.target, source: r.source, initial: old2, hint: true, isSealed: async () => r.source.isSealed(), lockMechanism: 'heartbeat', buildNew: async () => fresh });
  await r2.launcher.open();
  assert.equal(r2.launcher.store(), 'new', 'the heartbeat window reads the finished move');
  await r2.launcher.db.put('meta', { key: 'probe', value: '1' });
  assert.deepEqual(puts, [['meta', { key: 'probe', value: '1' }]], 'a write lands in the new store');
});

test('the backup cost is re-measured after an action: a figure cached before steps grew is never shown', async () => {
  const r = await rig();
  const v1 = await r.launcher.view();
  const m1 = v1.cost.match(/(\d+) MB/); assert.ok(m1, v1.cost);
  // An abort whose un-doing failed (as the finish-abort test seeds it), then steps keep arriving in the old store.
  await assert.rejects(r.engine({ hook: crashAt('after-seal') }), /crash/);
  await assert.rejects(abortFold({ source: r.source, target: r.target, lock: { mode: 'read-write' }, uncutover: async () => { throw new Error('no'); } }), /no/);
  r.source.forceWrite('snapshots', { id: 'step-big', stepId: 'step-big', at: 10, order: 3, entries: [], written: null, deleted: null, created: null, kind: 'step', boundary: null, conversation: 'x'.repeat(6 * 1024 * 1024), status: 'complete' });
  const out = await r.launcher.act('finish-abort'); assert.equal(out.ok, true, JSON.stringify(out));
  const v2 = await r.launcher.view();
  assert.ok(v2.actions.includes('start'), `state 17 offers start: ${JSON.stringify(v2.actions)}`);
  assert.ok(v2.cost, `cost shown after finish-abort: state ${v2.state}`);
  const m2 = v2.cost.match(/(\d+) MB/);
  assert.notEqual(m2[1], m1[1], `the cost must be re-measured after the action: before=${m1[1]}MB after=${m2[1]}MB`);
});
