// The launcher for moving the step history: one object that reads the facts, decides with the table, draws a sentence for EVERY
// answer (never a blank panel, never a throw), and runs the one action the decision offers through the real engine.
//
// What it will not do: guess. It switches only when it was handed, explicitly, a live `canWrite` (writerOf(lock).canWrite) and an
// `isSealed(old)` for the step switch; without either it refuses and says which is missing. It never draws a state it cannot back:
// a state the table can decide that it does not know gets the generic sentence and no action.
import { runFold, abortFold, resetFold, readStepFacts, acknowledgeOldSteps, FoldError, FOLD_KEYS } from './snapshot-fold.js';
import { decideStepStore } from './step-store-states.js';
import { resumeAtOpen } from './step-resume.js';
import { createStepSwitch, SWITCH_REASONS } from '../snapshots/switch.js';
import { shellT } from '../tool-runtime/shell.js';
import { MESSAGES } from '../tool-runtime/strings.js';

const MB = 1048576;
/** Measured once: a 24 MiB single blob made a backup 1.31 times its size. The fold keeps at most four backups. An estimate, said as one. */
export const BACKUP_FACTOR = 1.31;
export const BACKUPS_KEPT = 4;
const MOVE_ACTIONS = new Set(['start', 'continue', 'reset', 'resume-reset', 'finish-abort', 'retry-store']);

/** Bytes in the person's units: megabytes under a gigabyte, gigabytes above, rounded UP so the figure is never smaller than the cost. */
export function sizeText(lang, bytes) {
  const n = Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
  if (n >= 1024 * MB) return `${Math.ceil((n / (1024 * MB)) * 10) / 10} ${shellT(lang, 'shell.launcher.unit.gb')}`;
  return `${Math.max(1, Math.ceil(n / MB))} ${shellT(lang, 'shell.launcher.unit.mb')}`;
}

/** The sentence for a decision. Anything the table decides that has no sentence of its own, or a decision that is not one, still reads. */
export function sentenceOf(lang, d) {
  try {
    if (d && d.state === 1 && !d.variant) return shellT(lang, 'shell.launcher.state1');
    if (d && typeof d.sentence === 'string') {
      const v = shellT(lang, d.sentence, { n: d.n });
      // A sentence with a value nobody filled in (a count missing) is not shown: it would read as a broken template.
      if (typeof v === 'string' && v.trim() && v !== d.sentence && !/\{[a-z]+\}/.test(v)) return v;
    }
  } catch { /* an unknown key falls through to the generic sentence */ }
  return shellT(lang, 'shell.steps.state.unknown');
}

/** Actions the launcher knows how to run, with the decision action they come from. Anything else is not offered. */
const KNOWN = new Set(['continue', 'resume', 'reset', 'resume-reset', 'finish-abort', 'reopen']);

/**
 * E: the sentence for a step that could not be saved. The page's own failure map knew sealed, moved and kept; `moving` and `no-store`
 * (the switch's refusals) have their own sentences, and `moving` says no copy of this step was saved. Anything else still reads.
 */
export function stepFailureSentence(lang, err) {
  const code = err && typeof err === 'object' ? err.code : null;
  const L = lang === 'en' ? 'en' : 'ar';
  const own = { sealed: 'snap.refused.sealedBegin', moved: 'snap.moved', kept: 'snap.kept' };
  if (code === 'moving' || code === 'no-store') return shellT(L, SWITCH_REASONS[code]);
  return MESSAGES[L][own[code] || 'snap.storeFailed'];
}

/**
 * @param {any} input source, target, hash, lock-less deps: `canWrite()` (live), `isSealed(adapter)`, `initial` (the old adapter or null),
 *   `reopenOld()`, `buildNew()`, `cutover()`, `uncutover()`, `clearHint()`, `now`, `lang`, `keyStore` ('ok'|'unavailable' or a function), `hint`.
 */
export function createFoldLauncher(input) {
  const i = /** @type {any} */ (input || {});
  const lang = () => (typeof i.lang === 'function' ? i.lang() : i.lang) || 'ar';
  const sw = createStepSwitch({ initial: i.initial || null, reopenOld: i.reopenOld || (async () => { throw new Error('no reopenOld'); }), buildNew: i.buildNew || (async () => { throw new Error('no buildNew'); }), isSealed: typeof i.isSealed === 'function' ? i.isSealed : undefined, allowMove: () => i.lockMechanism === 'navigator.locks' });
  let markerAtOpen; let resumeFailed = false; let lastFacts = null; let ownMove = false; let costBytes = null;
  const keyStore = () => (typeof i.keyStore === 'function' ? i.keyStore() : i.keyStore) === 'ok' ? 'ok' : 'unavailable';
  const lockNow = () => ({ mode: typeof i.canWrite === 'function' && i.canWrite() === true ? 'read-write' : 'read-only' });
  const base = () => ({ source: i.source, target: i.target, hash: i.hash, now: i.now, lock: lockNow() });

  async function readFacts() {
    // A window that moved the steps itself is the writer of the first step after the move: the marker that step writes is its own news,
    // not another window's. Only a window that did NOT move can be told the place changed under it.
    // The same holds for a window that adopted the new store after another window moved and now holds it as the writer (it is granted
    // the lock when the writer goes away): its steps save in the right place, so "the place changed, reopen" would be false.
    if ((ownMove || sw.which() === 'new') && keyStore() === 'ok' && typeof i.canWrite === 'function' && i.canWrite() === true) { const row = await i.target.get('meta', 'steps:first-after-move'); markerAtOpen = row ? row.value : null; }
    const facts = await readStepFacts({ target: i.target, source: i.source, hash: i.hash, keyStore: keyStore(), hint: i.hint === true, lockElsewhere: i.lockElsewhere === true, markerAtOpen, resumeFailed });
    if (markerAtOpen === undefined && keyStore() === 'ok') { const row = await i.target.get('meta', 'steps:first-after-move'); markerAtOpen = row ? row.value : null; }
    lastFacts = facts;
    return facts;
  }

  /** UTF-8 bytes of what a backup would hold, read once and kept until an action changes something. */
  async function costText() {
    try {
      if (costBytes === null) {
        let bytes = 0; const enc = new globalThis.TextEncoder();
        for (const store of ['blobs', 'snapshots', 'journal', 'meta']) bytes += enc.encode(JSON.stringify(await i.source.readStore(store))).length;
        costBytes = bytes;
      }
      return shellT(lang(), 'shell.launcher.cost', { size: sizeText(lang(), costBytes * BACKUP_FACTOR * BACKUPS_KEPT) });
    } catch { return null; }
  }

  /** What the screen shows now: one sentence always, the actions that can be run, and the warning before any move. */
  async function view() {
    let facts; let d;
    try { facts = await readFacts(); d = decideStepStore(facts); } catch (e) {
      // FoldError or a bad-facts throw: nothing is changed, nothing is offered, and the person is told so.
      return { state: null, variant: null, store: 'none', sentence: shellT(lang(), 'shell.steps.state.unreadable'), actions: [], warning: null, cost: null, n: 0, error: e instanceof FoldError ? e.code : (e && e.code) || 'unreadable' };
    }
    await adoptFinishedMove(d);
    const actions = [];
    const offered = d.action && KNOWN.has(d.action) ? d.action : null;
    if (offered) actions.push(offered === 'resume' ? 'continue' : offered);
    if ((d.state === 1 && !d.variant) || ((d.state === 10 || d.state === 17) && !d.variant)) actions.push('start');
    if (d.state === 19 && !d.variant) actions.push('acknowledge');
    const mechOk = i.lockMechanism === 'navigator.locks';
    let sentence = sentenceOf(lang(), d);
    // The screen must not say a store is in use while the switch holds none: steps would be refused with no word on screen.
    if ((d.store === 'old' || d.store === 'new') && sw.which() === 'none') {
      sentence += ' ' + shellT(lang(), 'shell.launcher.noSave');
      if (mechOk) actions.push('retry-store');
    }
    // A lock that is not exclusive moves nothing, so no button that moves anything is drawn: only the sentence and the way out.
    if (!mechOk) {
      const dropped = actions.filter((a) => MOVE_ACTIONS.has(a));
      for (const a of dropped) actions.splice(actions.indexOf(a), 1);
      if (dropped.length || d.store === 'old' || d.store === 'new') {
        // State 5 is a move left half-done: this window cannot know whether it finished, and the sentence must say exactly that.
        sentence += ' ' + shellT(lang(), d.state === 5 ? 'shell.launcher.heartbeat.move-uncertain' : 'shell.launcher.refuse.heartbeat');
      }
    }
    const moves = actions.some((a) => a === 'start' || a === 'continue' || a === 'reset' || a === 'resume-reset');
    return {
      state: d.state, variant: d.variant, store: d.store, n: d.n || 0,
      sentence, actions,
      labels: Object.fromEntries(actions.map((a) => [a, shellT(lang(), `shell.launcher.action.${a}`)])),
      warning: moves ? shellT(lang(), 'shell.launcher.warning') : null,
      cost: moves ? await costText() : null,
      seenSum: facts && typeof facts.oldOnlySum === 'string' ? facts.oldOnlySum : null,
    };
  }

  const refused = (reason) => ({ ok: false, reason, sentence: shellT(lang(), `shell.launcher.refuse.${reason}`) });
  const engineCall = (name) => {
    const cutover = i.cutover; const uncutover = i.uncutover;
    const common = { ...base() };
    if (name === 'finish-abort') return () => abortFold({ ...common, uncutover });
    if (name === 'reset' || name === 'resume-reset') {
      return async () => {
        const row = await i.target.get('meta', FOLD_KEYS.reset);
        let recorded = null; try { recorded = row ? JSON.parse(row.value).mode : null; } catch { recorded = null; }
        return resetFold({ ...common, mode: recorded || 'fresh', clearHint: i.clearHint, refold: (p) => runFold({ ...common, cutover, keepOld: true, ...p }) });
      };
    }
    return () => runFold({ ...common, cutover, keepOld: true });
  };

  /** Run one action. `seenSum` is the sum from the view the person saw, needed to acknowledge. */
  async function act(name, opts) {
    try {
      const v = await view();
      if (MOVE_ACTIONS.has(name) && i.lockMechanism !== 'navigator.locks') return { ...refused('heartbeat'), view: v };
      if (!v.actions.includes(name)) return { ...refused('not-offered'), view: v };
      if (name === 'reopen') return { ok: true, view: await view() };
      if (name === 'acknowledge') {
        if (typeof i.canWrite !== 'function' || i.canWrite() !== true) return { ...refused('no-writer'), view: v };
        const out = await acknowledgeOldSteps({ target: i.target, source: i.source, hash: i.hash, seenSum: opts && opts.seenSum });
        return { ok: out.acknowledged > 0, result: out, view: await view(), ...(out.refused ? { reason: 'changed', sentence: shellT(lang(), 'shell.launcher.refuse.changed') } : {}) };
      }
      // Everything below can move or close a store: it needs a live writer answer and a seal check, handed in, never guessed.
      if (typeof i.canWrite !== 'function') return { ...refused('no-writer-check'), view: v };
      if (i.canWrite() !== true) return { ...refused('no-writer'), view: v };
      // A: the heartbeat fallback is not exclusive (three windows can all say yes after one timer stalls). Only a real browser lock moves anything.
      if (i.lockMechanism !== 'navigator.locks') return { ...refused('heartbeat'), view: v };
      if (typeof i.isSealed !== 'function') return { ...refused('no-seal-check'), view: v };
      if (name === 'start' && typeof i.cutover !== 'function') return { ...refused('no-cutover'), view: v };
      if (name === 'retry-store') {
        const want = v.store === 'old' || v.store === 'new' ? v.store : null;
        const got = want ? await sw.adopt(want) : { state: 'refused', reason: 'not-moved' };
        const after = await view();
        return { ok: got.state === 'switched', view: after, ...(got.state === 'switched' ? {} : { reason: got.reason, sentence: shellT(lang(), SWITCH_REASONS[got.reason] || 'shell.launcher.refuse.failed') }) };
      }
      costBytes = null;
      const call = engineCall(name === 'start' ? 'continue' : name);
      const ran = await sw.run(call);
      // A reset or an abort that worked is a success of its own kind (the switch only knows 'done'); the store the decider now names is opened when none is.
      // 'no-store' old-sealed with a reset/aborted result is the same success: a fresh reset re-folds onto a store the move already sealed,
      // so the switch's reopen-old was always going to fail - the adopt below opens the store the decider names instead.
      const worked = ran.state === 'switched' || !!(ran.result && (ran.result.state === 'reset' || ran.result.state === 'aborted') && (ran.state === 'stayed' || (ran.state === 'no-store' && ran.reason === 'old-sealed')));
      let after = await view();
      if (worked && sw.which() === 'none' && (after.store === 'old' || after.store === 'new')) { await sw.adopt(after.store); after = await view(); }
      if (sw.which() === 'new') ownMove = true;
      const why = (ran.result && ran.result.reason) || ran.reason;
      // A refusal is said in the words the engine's reason has. A reason with no sentence still reads: the failure sentence.
      let sentence = null;
      if (why && !worked) { try { sentence = shellT(lang(), SWITCH_REASONS[why] || ('shell.fold.reason.' + why)); } catch { sentence = shellT(lang(), 'shell.launcher.refuse.failed'); } }
      return { ok: !!worked, switched: ran, view: after, ...(sentence ? { reason: why, sentence } : {}), mismatch: after.store !== 'keep' && after.store !== sw.which() };
    } catch (e) {
      return { ok: false, reason: 'failed', sentence: shellT(lang(), 'shell.launcher.refuse.failed'), error: e instanceof FoldError ? e.code : String(e && e.message), view: await view().catch(() => null) };
    }
  }

  // Facts that say the steps are in the new place while this window HOLDS the old store mean a finished move this window has not
  // adopted: adopt first, then answer. view() does it, so no reader - a refusal path or a plain redraw - can read a view that
  // names the new place while the window holds the old one. The switch only ever lets adopt replace a SEALED old store, and a
  // failed adopt leaves which() honest. A window holding NO store is a different truth: the view keeps its own sentence and the
  // retry-store action for it, and an adopt here would hide that path behind repeated failures.
  async function adoptFinishedMove(d) {
    if (d && d.store === 'new' && sw.which() === 'old') { try { await sw.adopt('new'); } catch { /* the view reads what is true */ } }
  }

  /** At open: finish only what may finish by itself (state 5), remember a failure for the session, then say what is true now. */
  async function open() {
    const facts = await readFacts();
    if (i.lockMechanism === 'navigator.locks' && typeof i.canWrite === 'function' && i.canWrite() === true && typeof i.isSealed === 'function' && typeof i.cutover === 'function') {
      // resumeAtOpen judges the FOLD's result, not the switch's wrapper: 'switched' is a success, anything else a failure to remember.
      const r = await resumeAtOpen({ facts, run: async (o) => { const out = await sw.run(() => runFold({ ...base(), cutover: i.cutover, keepOld: true, ...o })); return out.state === 'switched' ? out.result : { state: 'refused', reason: out.reason || 'fold-not-done' }; } });
      if (r.resumeFailed) resumeFailed = true;
      if (sw.which() === 'new') ownMove = true;
    }
    // A window reloaded after a completed move holds the SEALED old store as its initial while the facts already say the steps
    // are in the new place: adopt it, or every step is refused behind a sentence that says otherwise. adopt only ever replaces a
    // sealed old store; a failed adopt leaves which() honest and the view says the store cannot be opened.
    const d = decideStepStore(await readFacts());
    if (d.store === 'new' && sw.which() !== 'new') { try { await sw.adopt('new'); } catch { /* the view reads what is true */ } }
    return view();
  }

  return { view, act, open, store: () => sw.which(), db: sw.db, reasons: SWITCH_REASONS, facts: () => lastFacts };
}
