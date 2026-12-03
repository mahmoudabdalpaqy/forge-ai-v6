// The decider: which step store a window uses, and which sentence it shows, from facts read at open. Pure: no I/O, so every state is
// a fixture in tests/persistence/step-states.test.js and nothing here can open a database. The facts are gathered by the launcher.
// Fail closed: when the facts cannot be read the answer is no store, never the old one by default (D4).
//   store: 'old' | 'new' | 'none' | 'keep' (keep: the session's current store stays, state 18)
//   action: what the person may do, or null (a sentence with no button promises nothing)
// State 8 is not the design's "bump did not happen": revision 5 withdrew the bump, so state 8 is now "complete, and the old copy's
// removal (chosen at the start) is still pending". That is a departure from D7, stated here and in the report.
export const STEP_STATES = Object.freeze({
  1: { name: 'none', store: 'old', sentence: null, action: null },
  2: { name: 'running-here', store: 'none', sentence: 'shell.steps.state.2', action: null },
  3: { name: 'running-elsewhere', store: 'none', sentence: 'shell.steps.state.3', action: 'reopen' },
  4: { name: 'interrupted-before-cutover', store: 'old', sentence: 'shell.steps.state.4', action: 'continue' },
  5: { name: 'cutover-recorded-not-sealed', store: 'old', sentence: 'shell.steps.state.5', action: 'resume' },
  6: { name: 'sealed-interrupted', store: 'none', sentence: 'shell.steps.state.6', action: 'continue' },
  7: { name: 'moved', store: 'new', sentence: 'shell.steps.state.7', action: null },
  8: { name: 'moved-old-removal-pending', store: 'new', sentence: 'shell.steps.state.8', action: null },
  // State 9 (complete AND aborted) cannot be produced by the engine: abortFold refuses a complete fold and every reset crash point has reset=true.
  // Only a corrupt or hand-edited store produces it; it is kept so that case fails closed (no store, reset offered), not because a flow reaches it.
  9: { name: 'complete-and-aborted', store: 'none', sentence: 'shell.steps.state.9', action: 'reset' },
  10: { name: 'moved-back', store: 'old', sentence: 'shell.steps.state.10', action: null },
  11: { name: 'new-store-unavailable', store: 'none', sentence: 'shell.steps.state.11', action: null },
  12: { name: 'new-rows-missing', store: 'none', sentence: 'shell.steps.state.12', action: null },
  13: { name: 'new-rows-damaged', store: 'none', sentence: 'shell.steps.state.13', action: null },
  14: { name: 'new-rows-rewound', store: 'none', sentence: 'shell.steps.state.14', action: null },
  15: { name: 'reset-interrupted', store: 'none', sentence: 'shell.steps.state.15', action: 'resume-reset' },
  16: { name: 'takeover-failed', store: 'none', sentence: 'shell.steps.state.16', action: 'reset' },
  17: { name: 'moved-back-by-you', store: 'old', sentence: 'shell.steps.state.17', action: null },
  18: { name: 'marker-changed-while-open', store: 'keep', sentence: 'shell.steps.state.18', action: 'reopen' },
  19: { name: 'steps-in-both-places', store: 'new', sentence: 'shell.steps.state.19', action: null },
});
/** The sentence variants a state can draw instead of its base sentence. */
export const STEP_VARIANTS = Object.freeze({
  'cutover-unsure': { state: 4, store: 'none', sentence: 'shell.steps.state.4.unsure', action: 'reset' },
  'resume-failed': { state: 5, store: 'none', sentence: 'shell.steps.state.5.held', action: 'continue' },
  // An abort that did not finish (it crashed, or un-doing the switch failed): the old copy may still be closed. Not 'moved back'.
  'abort-unfinished': { state: 17, store: 'none', sentence: 'shell.steps.state.17.unfinished', action: 'finish-abort' },
  // D1: the key store could not be opened, nothing says the person ever switched and the old copy is not closed: the old store keeps
  // saving. A closed old copy or the hint that steps are in the new place both keep it at none.
  'unswitched': { state: 11, store: 'old', sentence: 'shell.steps.state.11.unswitched', action: null },
  // D5: the old copy is closed and no fold row says why. Not state 1 with the old store: a closed store refuses every write.
  'sealed-unrecorded': { state: 1, store: 'none', sentence: 'shell.steps.state.1.sealed', action: null },
  // No migration row: the fold's own precondition would refuse the press, so the button is never drawn - a button the facts
  // already know will refuse is a lie with a label. The sentence says only what is true without the row: the steps are safe
  // where they are and keep saving there. It never names a project copy no wired flow completes; when a real flow completes
  // that copy, the sentence can name it, as its own piece with its own proof.
  'unmigrated': { state: 1, store: 'old', sentence: 'shell.steps.state.1.unmigrated', action: null },
  'hint': { state: 11, store: 'none', sentence: 'shell.steps.state.11.hint', action: null },
  // The old copy lost rows after the manifest and before the cutover: the engine refuses every retry (old-lost-rows), so no move is offered.
  'lost-rows': { state: 4, store: 'old', sentence: 'shell.steps.state.4.lost', action: null },
});

const FLAGS = ['started', 'cutoverStarted', 'cutover', 'manifest', 'complete', 'aborted', 'reset', 'sealed', 'runningHere', 'runningElsewhere', 'hint', 'marker', 'markerChanged', 'resumeFailed', 'oldRemovalPending', 'oldChanged', 'abortUnfinished', 'oldLostRows', 'migrated'];
const bad = (m) => { throw Object.assign(new TypeError(`step-store decider: ${m}`), { code: 'steps:bad-facts' }); };

/**
 * @param {any} f facts: keyStore 'ok'|'unavailable'; integrity 'ok'|'missing'|'damaged'|'rewound'; takeover 'ok'|'failed';
 *   abortedBy 'user'|'reset'|null; oldOnlySteps (steps in the old copy not brought across and not acknowledged, a number); and the
 *   boolean flags in FLAGS. A missing or mistyped fact throws, because a guess here could choose the wrong store.
 * @returns {{state:number, name:string, store:'old'|'new'|'none'|'keep', sentence:string|null, action:string|null, variant:string|null, n?:number}}
 */
export function decideStepStore(f) {
  if (!f || typeof f !== 'object') bad('no facts');
  for (const k of FLAGS) if (typeof f[k] !== 'boolean') bad(`${k} must be true or false`);
  if (!['ok', 'unavailable'].includes(f.keyStore)) bad('keyStore must be ok or unavailable');
  if (!['ok', 'missing', 'damaged', 'rewound'].includes(f.integrity)) bad('integrity is not a known value');
  if (!['ok', 'failed'].includes(f.takeover)) bad('takeover must be ok or failed');
  if (![null, 'user', 'reset'].includes(f.abortedBy)) bad('abortedBy is not a known value');
  if (!Number.isSafeInteger(f.oldOnlySteps) || f.oldOnlySteps < 0) bad('oldOnlySteps must be a count');
  const pick = (state, variant = null, extra = {}) => {
    const s = STEP_STATES[state]; const v = variant ? STEP_VARIANTS[variant] : null;
    return { state, name: s.name, store: v ? v.store : s.store, sentence: v ? v.sentence : s.sentence, action: v ? v.action : s.action, variant, ...extra };
  };
  // 1. the key store cannot be opened: no store, never the old one by default. The hint only changes the sentence.
  if (f.keyStore === 'unavailable') return pick(11, f.hint ? 'hint' : f.sealed ? null : 'unswitched');
  // 2. a reset that was started and not finished owns every fold row.
  if (f.reset) return pick(15);
  // 3. complete and aborted together cannot both be true.
  if (f.complete && f.aborted) return pick(9);
  if (f.complete) {
    if (f.integrity === 'missing') return pick(12);
    if (f.integrity === 'damaged') return pick(13);
    if (f.integrity === 'rewound') return pick(14);
    if (f.takeover === 'failed') return pick(16);
    if (f.markerChanged) return pick(18);
    if (f.marker && f.oldOnlySteps > 0) return pick(19, null, { n: f.oldOnlySteps });
    return pick(f.oldRemovalPending ? 8 : 7);
  }
  // 4. a fold that is running, here or in another window, before anything else about it.
  if (f.runningHere) return pick(2);
  if (f.runningElsewhere) return pick(3);
  // 5. the person undid it: aborted and not complete.
  if (f.aborted && (f.abortUnfinished || f.sealed)) return pick(17, 'abort-unfinished');
  if (f.aborted) return pick(f.abortedBy === 'user' ? 17 : 10);
  // 6. a fold that stopped part-way, by how far it got.
  // The old copy changed after the cutover was recorded: the engine refuses every retry from here (D13), so continue/resume would be a
  // promise it breaks. Only the start-over, which is the reset, is offered.
  if (f.cutover && f.oldChanged) return pick(16);
  if (f.cutover) return f.sealed ? pick(6) : f.resumeFailed ? pick(5, 'resume-failed') : pick(5);
  if (f.cutoverStarted) return pick(4, 'cutover-unsure');
  if (f.manifest && f.oldLostRows) return pick(4, 'lost-rows');
  if (f.started || f.manifest) return pick(4);
  return f.sealed ? pick(1, 'sealed-unrecorded') : f.migrated ? pick(1) : pick(1, 'unmigrated');
}
