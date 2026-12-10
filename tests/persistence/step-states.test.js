// The nineteen states and the decider: the table against the strings, every state reached from facts, the precedence between rows,
// the properties that must hold for EVERY combination of facts (no old store once the move is complete, none when the key store cannot
// be opened), and fail closed on facts that cannot be read.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { STEP_STATES, STEP_VARIANTS, decideStepStore } from '../../packages/persistence/step-store-states.js';
import { shellT } from '../../packages/tool-runtime/shell.js';

const FLAGS = ['started', 'cutoverStarted', 'cutover', 'manifest', 'complete', 'aborted', 'reset', 'sealed', 'runningHere', 'runningElsewhere', 'hint', 'marker', 'markerChanged', 'resumeFailed', 'oldRemovalPending', 'oldChanged', 'abortUnfinished', 'oldLostRows', 'migrated'];
const base = () => ({ keyStore: 'ok', integrity: 'ok', takeover: 'ok', abortedBy: null, oldOnlySteps: 0, ...Object.fromEntries(FLAGS.map((k) => [k, false])) });
const f = (o) => ({ ...base(), ...o });
const sentences = () => [...Object.values(STEP_STATES), ...Object.values(STEP_VARIANTS)].map((s) => s.sentence).filter(Boolean);

test('the table has exactly the states 1 to 19; only state 1 has no sentence; every sentence has ar and en text, and state 19 draws its count', () => {
  assert.deepEqual(Object.keys(STEP_STATES).map(Number), Array.from({ length: 19 }, (_, i) => i + 1));
  for (const [n, s] of Object.entries(STEP_STATES)) assert.equal(s.sentence === null, n === '1', `state ${n}`);
  for (const key of sentences()) for (const lang of ['ar', 'en']) {
    const v = shellT(lang, key, { n: 7 });
    assert.ok(v && v !== key && v.length > 15, `${lang} ${key}`);
    assert.equal(/forge\.|\.js\b|undefined|null|E_[A-Z]|fold:|steps:|\{n\}/.test(v), false, `${lang} ${key}: ${v}`);
  }
  for (const lang of ['ar', 'en']) assert.match(shellT(lang, STEP_STATES[19].sentence, { n: 7 }), /7/);
});
test('the reverse: every shell.steps.state.* key belongs to a state or a variant', () => {
  // The table lives in shell-strings.js since the split and in shell.js before it; reading both means this scan
  // holds either way and does not have to change with the file layout.
  const src = [fs.readFileSync(new URL('../../packages/tool-runtime/shell.js', import.meta.url), 'utf8'),
    fs.readFileSync(new URL('../../packages/tool-runtime/shell-strings.js', import.meta.url), 'utf8')].join('\n');
  // 'unknown' and 'unreadable' belong to the launcher's catch-all, not to a state: they are what a state nobody drew, or a failed read, shows.
  const keys = [...new Set([...src.matchAll(/'(shell\.steps\.state\.[^']+)'/g)].map((m) => m[1]))].filter((k) => !/state\.(unknown|unreadable)$/.test(k));
  assert.equal(keys.length, sentences().length, 'every sentence has a key and every key a sentence');
  for (const k of keys) assert.ok(sentences().includes(k), k);
});
test('a sentence offers a way forward only when the state has an action, and an action always has its sentence (no promise with no path)', () => {
  for (const s of [...Object.values(STEP_STATES), ...Object.values(STEP_VARIANTS)]) {
    if (!s.sentence) continue;
    const en = shellT('en', s.sentence, { n: 1 });
    const promises = /continue|start the move again|reopen the app|finish moving back/i.test(en);
    // 'resume' is the app finishing the move on its own: no button, so no promise
    assert.equal(promises, s.action !== null && s.action !== 'resume', `${s.sentence}: ${en} / action ${s.action}`);
  }
});

const CASES = [
  [1, null, f({ migrated: true })], [1, 'unmigrated', f({})], [2, null, f({ runningHere: true, started: true })], [3, null, f({ runningElsewhere: true, started: true })],
  [4, null, f({ started: true })], [4, 'cutover-unsure', f({ started: true, cutoverStarted: true })],
  [5, null, f({ started: true, cutoverStarted: true, cutover: true })], [5, 'resume-failed', f({ cutover: true, resumeFailed: true })],
  [6, null, f({ cutover: true, sealed: true })], [7, null, f({ complete: true })], [8, null, f({ complete: true, oldRemovalPending: true })],
  [9, null, f({ complete: true, aborted: true })], [10, null, f({ aborted: true, abortedBy: 'reset' })],
  [1, 'sealed-unrecorded', f({ sealed: true })], [11, 'unswitched', f({ keyStore: 'unavailable' })], [11, null, f({ keyStore: 'unavailable', sealed: true })], [11, 'hint', f({ keyStore: 'unavailable', hint: true })],
  [12, null, f({ complete: true, integrity: 'missing' })], [13, null, f({ complete: true, integrity: 'damaged' })], [14, null, f({ complete: true, integrity: 'rewound' })],
  [15, null, f({ reset: true })], [16, null, f({ complete: true, takeover: 'failed' })], [17, null, f({ aborted: true, abortedBy: 'user' })],
  [18, null, f({ complete: true, markerChanged: true })], [19, null, f({ complete: true, marker: true, oldOnlySteps: 3 })],
];
test('every state and every variant is decided from its facts, with the store and action the table says', () => {
  for (const [state, variant, facts] of CASES) {
    const d = decideStepStore(facts); const t = variant ? STEP_VARIANTS[variant] : STEP_STATES[state];
    assert.deepEqual([d.state, d.variant, d.store, d.sentence, d.action], [state, variant, t.store, t.sentence, t.action], `${state}/${variant}`);
  }
  assert.equal(decideStepStore(CASES[CASES.length - 1][2]).n, 3);
});
test('precedence: unavailable beats reset beats complete; integrity beats takeover beats marker-changed beats 19 beats 8 and 7; running beats interrupted; the hint only changes the sentence', () => {
  const d = (o) => decideStepStore(f(o)).state;
  assert.equal(d({ keyStore: 'unavailable', reset: true, complete: true }), 11);
  assert.equal(d({ reset: true, complete: true, aborted: true }), 15);
  assert.equal(d({ complete: true, integrity: 'damaged', takeover: 'failed', markerChanged: true }), 13);
  assert.equal(d({ complete: true, takeover: 'failed', markerChanged: true, marker: true, oldOnlySteps: 2 }), 16);
  assert.equal(d({ complete: true, markerChanged: true, marker: true, oldOnlySteps: 2 }), 18);
  assert.equal(d({ complete: true, marker: true, oldOnlySteps: 2, oldRemovalPending: true }), 19);
  assert.equal(d({ complete: true, marker: true, oldOnlySteps: 1 }), 19, 'one step is enough (the boundary is > 0, not > 1)');
  assert.equal(d({ complete: true, marker: true, oldOnlySteps: 0 }), 7);
  assert.equal(d({ complete: true, marker: false, oldOnlySteps: 1 }), 7, 'with no marker the count is not drawn');
  assert.equal(d({ complete: true, marker: true, oldOnlySteps: 0 }), 7, 'an acknowledged signature (no unacknowledged old steps) draws no state 19');
  assert.equal(d({ complete: true, marker: false, oldOnlySteps: 2 }), 7, 'old steps with no step written after the move are the fold\'s own business, not state 19');
  assert.equal(d({ runningHere: true, cutover: true, sealed: true }), 2);
  assert.equal(d({ runningElsewhere: true, aborted: true }), 3);
  const a = decideStepStore(f({ keyStore: 'unavailable' })); const b = decideStepStore(f({ keyStore: 'unavailable', hint: true }));
  assert.deepEqual([a.state, a.store, b.state, b.store], [11, 'old', 11, 'none']); assert.notEqual(a.sentence, b.sentence);
});
test('for EVERY combination of facts: the answer is a table state, no old store once complete, none when the key store is unavailable or a reset is open; every state and variant is reached', () => {
  const seen = new Set(); const seenVariant = new Set(); let n = 0;
  const masks = 1 << FLAGS.length;
  for (let m = 0; m < masks; m += 1) {
    const flags = Object.fromEntries(FLAGS.map((k, i) => [k, !!(m & (1 << i))]));
    for (const keyStore of ['ok', 'unavailable']) for (const integrity of ['ok', 'missing', 'damaged', 'rewound']) for (const takeover of ['ok', 'failed']) for (const abortedBy of [null, 'user', 'reset']) for (const oldOnlySteps of [0, 2]) {
      const facts = { ...flags, keyStore, integrity, takeover, abortedBy, oldOnlySteps }; const d = decideStepStore(facts); n += 1;
      assert.ok(d.state >= 1 && d.state <= 19 && ['old', 'new', 'none', 'keep'].includes(d.store));
      if ((keyStore === 'ok' && flags.reset) || (keyStore === 'unavailable' && (flags.hint || flags.sealed))) assert.equal(d.store, 'none');
      if (keyStore === 'unavailable' && !flags.hint && !flags.sealed) assert.equal(d.store, 'old', 'D1: never switched, key store slow: the old store saves');
      if (flags.complete && keyStore === 'ok' && !flags.reset) assert.notEqual(d.store, 'old');
      if (d.store === 'old') assert.equal(flags.complete && keyStore === 'ok', false); // with the key store unavailable the reader sets no row flag at all
      seen.add(d.state); if (d.variant) seenVariant.add(d.variant);
    }
  }
  assert.deepEqual([...seen].sort((a, b) => a - b), Array.from({ length: 19 }, (_, i) => i + 1), `reached ${n} combinations`);
  assert.deepEqual([...seenVariant].sort(), Object.keys(STEP_VARIANTS).sort());
});
test('fail closed: a missing, mistyped or unknown fact throws steps:bad-facts, and never picks a store', () => {
  const bad = [undefined, null, 'x', f({ keyStore: undefined }), f({ keyStore: 'maybe' }), f({ integrity: 'fine' }), f({ takeover: null }), f({ abortedBy: 'me' }), f({ oldOnlySteps: -1 }), f({ oldOnlySteps: 1.5 }), f({ complete: 'yes' }), { ...f({}), reset: undefined }];
  for (const x of bad) assert.throws(() => decideStepStore(x), (e) => e.code === 'steps:bad-facts');
});
