// P7 post-10, idea 2, slice 2: the counter says what the loop did, in both languages, from the string table - and the line
// about changes follows the write, not the stop reason.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fixLoopLines, fixLoopText, attemptLabel, stopLabel, fixLoopProgressLine, fixLoopElapsedLine, fixLoopAttemptLines } from '../../packages/fixloop/counter.js';
import { STOPPED, NO_PROPOSER, MAX_ATTEMPTS, runFixLoop } from '../../packages/fixloop/loop.js';
import { TIMEOUT_REASON } from '../../packages/fixloop/propose.js';
import { APPROVAL_REASON, REFUSED_REASON } from '../../packages/fixloop/apply.js';
import { createFixApplier } from '../../packages/fixloop/apply.js';
import { t, MESSAGES, LANGS } from '../../packages/tool-runtime/strings.js';

// The line the panel shows while a run is in flight: which attempt, and what it is doing. It has to be one honest sentence per
// step, in both languages, with no internal code in it - and nothing at all for a step it does not know, so a future step
// cannot leave a stale or invented sentence on the screen.
test('counter: the progress line names the attempt and the step, in both languages, and says nothing for an unknown step', () => {
  const steps = ['check', 'propose', 'apply'];
  for (const lang of LANGS) {
    const said = steps.map((step) => fixLoopProgressLine(lang, { attempt: 2, maxAttempts: 3, step }));
    assert.equal(new Set(said).size, steps.length, `${lang}: each step is its own sentence`);
    for (const line of said) {
      assert.ok(typeof line === 'string' && line.length > 0, `${lang}: a known step has a sentence`);
      assert.ok(line.includes('2') && line.includes('3'), `${lang}: "${line}" carries the attempt and the total`);
      assert.equal(/E_[A-Z_]+|window\.|undefined|null|NaN/.test(line), false, `${lang}: no internal code in "${line}"`);
    }
    assert.equal(fixLoopProgressLine(lang, { attempt: 1, maxAttempts: 3, step: 'nonsense' }), '', `${lang}: an unknown step says nothing`);
    assert.equal(fixLoopProgressLine(lang, null), '', `${lang}: no progress, no line`);
  }
});

/** A result shaped exactly like runFixLoop's, so nothing here depends on a field the loop does not produce. */
function result(over) {
  return { attempts: [], stopped: 'max', reason: 'stopped after 3 attempts, still failing', maxAttempts: MAX_ATTEMPTS, final: null, ...(over || {}) };
}
const wrote = { attempt: 1, state: 'fail', written: ['src/a.js'] };
const failed = { state: 'fail', failures: [{ id: 't1', message: 'expected 2 got 3' }, { id: 't2', message: 'boom' }] };

// Check results in the quality vocabulary, from the real runner's shape: the loop reads `state`, and only the judge passes.
const failWith = (ids) => ({ id: 'p6:test', kind: 'test', state: 'fail', reason: 'failed', exitCode: 1, counts: { unit: 'executed test', total: 2, passed: 1, failed: 1, skipped: 0 }, failures: ids.map((id) => ({ id, message: 'boom' })) });
const passRes = () => ({ id: 'p6:test', kind: 'test', state: 'pass', reason: 'all passed', exitCode: 0, counts: { unit: 'executed test', total: 2, passed: 2, failed: 0, skipped: 0 } });
const patchOf = (...paths) => ({ files: paths.map((path) => ({ path, content: 'ok' })) });

test('fixloop: the counter says "attempt 2 of 3" in both languages, through the string table', () => {
  const r = result({ attempts: [{ attempt: 1 }, { attempt: 2 }], stopped: 'pass', reason: 'the check passed' });
  assert.equal(attemptLabel(r, 'en'), 'Attempt 2 of 3');
  assert.equal(attemptLabel(r, 'ar'), 'المحاولة 2 من 3');
  assert.equal(attemptLabel(r, 'en'), t('en', 'fixloop.attempt', { n: 2, max: 3 }), 'the words come from the table, not from here');
});

test('fixloop: the max in the counter is the loop\'s own, not a literal in the counter', () => {
  const r = result({ attempts: [{ attempt: 1 }], maxAttempts: 2 });
  assert.equal(attemptLabel(r, 'en'), 'Attempt 1 of 2');
  assert.match(stopLabel(r, 'en'), /2 attempts/);
});

test('fixloop: every stop reason has its own sentence, and Arabic is not English', () => {
  const samples = {
    pass: result({ stopped: 'pass', attempts: [{ attempt: 1 }], final: { state: 'pass' } }),
    max: result({ attempts: [{ attempt: 1 }] }),
    repeated: result({ stopped: 'repeated', reason: 'the same failure came back: t1' }),
    budget: result({ stopped: 'budget', reason: 'not enough time left for another attempt' }),
    inconclusive: result({ stopped: 'inconclusive', reason: 'the check could not measure a failure' }),
    refused: result({ stopped: 'refused', reason: NO_PROPOSER }),
    error: result({ stopped: 'error', reason: 'the proposer threw: nope' }),
  };
  assert.deepEqual(Object.keys(samples).sort(), [...STOPPED].sort(), 'every closed stop reason is covered here');
  // `error` keeps the loop's own words, so it is the one reason whose text is not translated: everything a person sees for the
  // other six comes from the table and must exist in both languages.
  for (const [name, r] of Object.entries(samples)) {
    if (name === 'error') continue;
    const en = stopLabel(r, 'en');
    const ar = stopLabel(r, 'ar');
    assert.equal(typeof en, 'string', name);
    assert.ok(en.trim().length > 0, name);
    assert.notEqual(ar, en, `${name}: the Arabic line is the English one`);
    assert.match(ar, /[\u0600-\u06FF]/, `${name}: the Arabic line has no Arabic`);
  }
});

test('fixloop: each reason gets its OWN sentence - no two reasons share one', () => {
  // The mapping, reason by reason: a budget stop drawn with the pass sentence tells a reader the opposite of what happened.
  const keyOf = { pass: 'fixloop.stopped.pass', max: 'fixloop.stopped.max', repeated: 'fixloop.stopped.repeated', budget: 'fixloop.stopped.budget', inconclusive: 'fixloop.stopped.inconclusive', refused: 'fixloop.refused.noModel' };
  for (const [reason, key] of Object.entries(keyOf)) {
    const r = result({ stopped: reason, reason: reason === 'refused' ? NO_PROPOSER : 'whatever the loop said' });
    for (const lang of LANGS) assert.equal(stopLabel(r, lang), t(lang, key, { max: MAX_ATTEMPTS }), `${lang} ${reason}`);
  }
  const en = Object.keys(keyOf).map((reason) => stopLabel(result({ stopped: reason, reason: reason === 'refused' ? NO_PROPOSER : 'x' }), 'en'));
  assert.equal(new Set(en).size, en.length, `two stop reasons read the same: ${en.join(' / ')}`);
});

test('fixloop: a timed-out fix attempt has its own sentence, and it is not the no-model one', () => {
  const timedOut = result({ stopped: 'refused', reason: TIMEOUT_REASON });
  for (const lang of LANGS) {
    const line = stopLabel(timedOut, lang);
    assert.equal(line, t(lang, 'fixloop.refused.timeout'), `${lang}: the timeout sentence`);
    assert.notEqual(line, t(lang, 'fixloop.refused.noModel'), `${lang}: a timeout is not a missing model`);
  }
});

test('fixloop: an unavailable proposer uses its own sentence, any other refusal is wrapped and keeps its reason', () => {
  assert.equal(stopLabel(result({ stopped: 'refused', reason: NO_PROPOSER }), 'en'), t('en', 'fixloop.refused.noModel'));
  assert.equal(stopLabel(result({ stopped: 'refused', reason: NO_PROPOSER }), 'ar'), t('ar', 'fixloop.refused.noModel'));
  // The wrapper is translated; the reason after it is the guard's or the project's own words, unchanged.
  for (const lang of LANGS) {
    const line = stopLabel(result({ stopped: 'refused', reason: 'the patch would delete the only copy' }), lang);
    assert.equal(line, t(lang, 'fixloop.refused.withReason', { reason: 'the patch would delete the only copy' }));
    assert.ok(line.includes('the patch would delete the only copy'), `${lang}: the reason survives the wrapper`);
  }
});

test('fixloop: an error speaks in the loop\'s own words, and an unknown stop reason is an error', () => {
  assert.equal(stopLabel(result({ stopped: 'error', reason: 'the proposer threw: nope' }), 'en'), 'the proposer threw: nope');
  assert.throws(() => stopLabel(result({ stopped: 'finished' }), 'en'), /not a stop reason/);
  assert.throws(() => fixLoopLines(null, 'en'), /a loop result is required/);
});

test('fixloop: a budget stop after a write that landed does not read as "nothing changed"', () => {
  const r = result({ attempts: [wrote], stopped: 'budget', reason: 'this attempt took longer than its time limit', final: failed });
  const lines = fixLoopLines(r, 'en');
  assert.ok(lines.includes(t('en', 'fixloop.changes.kept')), 'the attempt cap is tested after the write, so the patch is on disk and the reader is told');
  // And no sentence in the table may claim otherwise: a stop reason is not evidence about the files.
  const claims = /nothing (?:was )?changed|no (?:files?|changes?)(?: were)? (?:changed|written)|لم يتغير|مفيش حاجة اتغيرت/i;
  for (const lang of LANGS) {
    for (const [key, value] of Object.entries(MESSAGES[lang])) {
      if (!key.startsWith('fixloop.')) continue;
      assert.equal(claims.test(value), false, `${lang} ${key} claims something about the files: ${value}`);
    }
  }
});

test('fixloop: a pass after a writing attempt still says the changes are on disk, and blames no attempt for them', async () => {
  // The main success path: attempt 1 fails and writes, attempt 2 passes and writes nothing. "The last attempt's changes" would
  // be a false sentence here - the last attempt changed nothing - so the line is about the run's writes, not the last attempt.
  let n = 0;
  const runtime = { run: async () => ({ ok: true }) };
  const r = await runFixLoop({
    check: async () => (n++ === 0 ? failWith(['a.test']) : passRes()),
    propose: async () => ({ patch: patchOf('src/a.js') }),
    apply: createFixApplier({ runtime }),
  });
  assert.equal(r.stopped, 'pass');
  assert.deepEqual(r.attempts.map((a) => a.written || null), [['src/a.js'], null], 'attempt 1 wrote, attempt 2 wrote nothing');
  const lines = fixLoopLines(r, 'en');
  assert.ok(lines.includes(t('en', 'fixloop.changes.kept')), 'the files on disk are still attempt 1\'s, and the reader is told');
  assert.equal(lines.some((l) => /last attempt/i.test(l)), false, 'no line blames the last attempt for changes it did not make');
});

test('counter: a refusal in the panel is said in the panel\'s own language, not as an English sentence inside an Arabic line', () => {
  // Run #25: the row showed «رُفض الإصلاح: the fix was refused in the panel» - an Arabic wrapper around the applier's English
  // constant. The person who refused knows what they pressed; the line has to say it in the language the rest of the panel uses.
  for (const lang of LANGS) {
    const line = stopLabel(result({ stopped: 'refused', reason: REFUSED_REASON }), lang);
    assert.equal(line, t(lang, 'fixloop.refused.inPanel'), `${lang}: the panel-refusal sentence`);
    assert.notEqual(line, t(lang, 'fixloop.refused.withReason', { reason: REFUSED_REASON }), `${lang}: not the wrapper around the English constant`);
    if (lang === 'ar') assert.equal(/[A-Za-z]/.test(line), false, `ar: no Latin text in "${line}"`);
  }
});

test('fixloop: a refused patch that wrote some files first reports those writes instead of hiding them', async () => {
  // A two-file patch where the second file is refused: the first file IS on disk, so the record must say so.
  let call = 0;
  const runtime = { run: async () => { call += 1; return call === 1 ? { ok: true } : { ok: false, reason: 'host not in the record' }; } };
  const r = await runFixLoop({
    check: async () => failWith(['a.test']),
    propose: async () => ({ patch: patchOf('one.js', 'two.js') }),
    apply: createFixApplier({ runtime }),
  });
  assert.equal(r.stopped, 'error');
  assert.deepEqual(r.attempts[0].written, ['one.js'], 'the file written before the refusal is in the record');
  assert.ok(fixLoopLines(r, 'en').includes(t('en', 'fixloop.changes.kept')));
});

test('fixloop: a run that wrote nothing says nothing about changes', () => {
  const lines = fixLoopLines(result({ attempts: [{ attempt: 1, state: 'fail' }], stopped: 'repeated' }), 'en');
  assert.equal(lines.some((l) => l.includes(t('en', 'fixloop.changes.kept'))), false);
});

test('fixloop: the last check result is what is reported as still failing, and a pass reports none', () => {
  const lines = fixLoopLines(result({ attempts: [wrote], stopped: 'max', final: failed }), 'en');
  assert.deepEqual(lines, [
    'Attempt 1 of 3',
    t('en', 'fixloop.stopped.max', { max: MAX_ATTEMPTS }),
    t('en', 'fixloop.stillFailing', { ids: 't1, t2' }),
    t('en', 'fixloop.changes.kept'),
  ], 'in order: the attempt, why it stopped, what still fails, what happened to the files');
  const passed = fixLoopLines(result({ attempts: [{ attempt: 1, state: 'pass' }], stopped: 'pass', final: { state: 'pass' } }), 'en');
  assert.deepEqual(passed, ['Attempt 1 of 3', t('en', 'fixloop.stopped.pass')]);
});

test('fixloop: the lines are plain text a chat can show, in both languages', () => {
  const r = result({ attempts: [wrote], stopped: 'budget', final: failed });
  const text = fixLoopText(r, 'ar');
  assert.equal(text.split('\n').length, fixLoopLines(r, 'ar').length);
  assert.match(text, /المحاولة 1 من 3/);
  assert.equal(/<[a-z]/i.test(text), false, 'no markup reaches the reader');
});

// The line a person reads while a long call is still running: how long it has been going, so five minutes never looks like a
// hang, and never a number that claims more than elapsed time.
test('counter: the elapsed line says how many seconds the work has been going, in both languages', () => {
  for (const lang of LANGS) {
    const line = fixLoopElapsedLine(lang, 45);
    assert.ok(typeof line === 'string' && line.length > 0, `${lang}: a sentence`);
    assert.ok(line.includes('45'), `${lang}: "${line}" carries the seconds`);
    assert.equal(/E_[A-Z_]+|undefined|null|NaN/.test(line), false, `${lang}: no internal code in "${line}"`);
    assert.ok(fixLoopElapsedLine(lang, 0).length > 0, `${lang}: zero is a number, not an error`);
  }
});

// A write the app is waiting to be allowed is not a fault and must not read as one: the sentence says whose move it is, and
// names the control that is already on the panel, in the same register as the rest.
test('counter: a write waiting on a permission says so, and names what to press', () => {
  const ar = stopLabel({ stopped: 'error', reason: APPROVAL_REASON, maxAttempts: 3, attempts: [] }, 'ar');
  const en = stopLabel({ stopped: 'error', reason: APPROVAL_REASON, maxAttempts: 3, attempts: [] }, 'en');
  assert.equal(ar, t('ar', 'fixloop.stopped.needsApproval'));
  assert.equal(en, t('en', 'fixloop.stopped.needsApproval'));
  for (const line of [ar, en]) {
    assert.equal(/E_[A-Z_]+|undefined|null|fs\.write|project\.write/.test(line), false, `no internal code in "${line}"`);
  }
  assert.ok(/إذن|السماح/.test(ar), 'the Arabic names the permission and the control');
  assert.ok(/permission|Allow/.test(en), 'the English names the permission and the control');
});

// The waiting step has its own sentence, and it carries the attempt number: a second Allow is for the second attempt, and the
// line has to say so or it reads as the app forgetting the first one.
test('counter: the waiting line names the attempt and points at the panel control, in both languages', () => {
  for (const lang of LANGS) {
    const line = fixLoopProgressLine(lang, { attempt: 2, maxAttempts: 3, step: 'waiting' });
    assert.ok(line.length > 0, `${lang}: a waiting step has a sentence`);
    assert.match(line, /2/, `${lang}: the attempt number is in the line`);
    assert.match(line, /3/, `${lang}: the attempt total is in the line`);
  }
  assert.match(fixLoopProgressLine('ar', { attempt: 2, maxAttempts: 3, step: 'waiting' }), /السماح/, 'ar: it says what to press');
  assert.match(fixLoopProgressLine('en', { attempt: 2, maxAttempts: 3, step: 'waiting' }), /Allow/, 'en: it says what to press');
});

// Each attempt has to say both halves: what it changed, and what the check said once it had. A run that wrote a fix and still
// fails must not read like one that wrote nothing, and the attempt that writes nothing must not claim a write either.
test('counter: every attempt says what it wrote and what the check said, in both languages', () => {
  const gate = 'Gate: the page failed in a browser - app.js is not defined.';
  const r = result({
    attempts: [
      { attempt: 1, state: 'fail', written: ['index.html', 'app.js'], result: { state: 'fail', reason: gate } },
      { attempt: 2, state: 'fail', written: [], result: { state: 'fail', reason: gate } },
    ],
  });
  for (const lang of LANGS) {
    const lines = fixLoopAttemptLines(r, lang);
    assert.equal(lines.length, 2, `${lang}: one line per attempt`);
    assert.ok(lines[0].includes('1') && lines[0].includes(String(MAX_ATTEMPTS)), `${lang}: "${lines[0]}" carries the attempt and the limit`);
    assert.ok(lines[0].includes('index.html') && lines[0].includes('app.js'), `${lang}: what it wrote`);
    assert.ok(lines[0].includes(gate), `${lang}: and what the gate said`);
    assert.ok(lines[1].includes(gate), `${lang}: the attempt that wrote nothing still says what the gate said`);
    assert.equal(lines[1].includes('index.html'), false, `${lang}: and does not claim a write it did not make`);
    assert.equal(/undefined|null|NaN/.test(lines.join(' ')), false, `${lang}: no placeholder text in "${lines.join(' | ')}"`);
  }
  assert.equal(fixLoopAttemptLines(result(), 'en').length, 0, 'no attempts, no lines');
});
