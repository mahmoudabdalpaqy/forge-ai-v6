// The one object the step store writes through. It points at the old adapter until a fold is DONE, at the key-store adapter after,
// and at nothing while the fold runs or when no store can be opened: a write then is refused with a code, never sent to a store
// that is closed, sealed or not the chosen one (D4 and rev4 C). `db` is handed to createSnapshotStore once; switching needs no
// rebuild of the store and no reload, because the store keeps calling the same `db` and it forwards to the current adapter.
/** Every reason the switch hands back or throws, with the sentence key a screen uses. A reason without a sentence is silence. */
export const SWITCH_REASONS = Object.freeze({
  moving: 'shell.switch.reason.moving',
  'no-store': 'shell.switch.reason.no-store',
  'already-running': 'shell.switch.reason.already-running',
  'already-moved': 'shell.switch.reason.already-moved',
  busy: 'shell.switch.reason.busy',
  'new-unavailable': 'shell.switch.reason.new-unavailable',
  'old-unavailable': 'shell.switch.reason.old-unavailable',
  'old-sealed': 'shell.switch.reason.old-sealed',
  'fold-threw': 'shell.switch.reason.fold-threw',
  'fold-not-done': 'shell.switch.reason.fold-not-done',
  'not-moved': 'shell.switch.reason.not-moved',
  heartbeat: 'shell.launcher.refuse.heartbeat',
});
const refuse = (code, message) => Object.assign(new Error(message), { code });

export function createStepSwitch(input) {
  const { initial, reopenOld, buildNew, isSealed } = input;
  const allowMove = typeof input.allowMove === 'function' ? input.allowMove : () => true;
  const drainMs = Number.isFinite(input.drainMs) ? input.drainMs : 30000;
  if (typeof reopenOld !== 'function' || typeof buildNew !== 'function') throw new Error('createStepSwitch needs reopenOld and buildNew');
  let current = initial || null;
  let which = initial ? 'old' : 'none';
  let moving = false;
  let moved = false; // the fold finished and the new store is the one to use, even while it cannot be opened
  let closing = false; // the fold has been asked for and is waiting for running operations to finish: no NEW operation starts
  let holds = 0; let drained = null;
  const settle = () => { if (!holds && drained) { const d = drained; drained = null; d(); } };
  /** An operation that spans several calls (a capture, a record, a restore) holds the switch for its whole length. Refused whole, before it writes, when a move is waiting or running. */
  const hold = () => {
    if (moving || closing) throw refuse('moving', 'the step history is being moved');
    if (!current) throw refuse('no-store', 'no step store is open');
    holds += 1; let done = false;
    return () => { if (!done) { done = true; holds -= 1; settle(); } };
  };
  const forward = (name) => async (...a) => {
    if (moving) throw refuse('moving', 'the step history is being moved');
    if (!current) throw refuse('no-store', 'no step store is open');
    return current[name](...a);
  };
  const db = { hold, get: forward('get'), put: forward('put'), del: forward('del'), all: forward('all'), close() {} };
  return {
    db,
    which: () => which,
    /** The fold is done but the new store could not be opened: try again. Never touches the old store. */
    async retryNew() {
      if (!moved || which === 'new' || moving || closing) return { state: 'refused', reason: moved ? 'busy' : 'not-moved' };
      try { current = await buildNew(); which = 'new'; return { state: 'switched' }; } catch (e) { current = null; which = 'none'; return { state: 'no-store', reason: 'new-unavailable', error: e }; }
    },
    /**
     * Close the old adapter, run the fold, and choose the store from its result. `fold` is the caller's runFold call.
     * done -> the key-store adapter. Anything else, including a throw -> the old adapter REOPENED so steps keep saving.
     * If the old one cannot be reopened, or the new one cannot be built, no store is chosen and writes are refused, never guessed.
     */
    /**
     * A session that holds NO store opens the one the decider names, when the fold has already decided it: the old store after an abort
     * (never a sealed one), the new store after a reset or a failed open. Never replaces a store that is open, and never while moving.
     */
    async adopt(name) {
      // One replacement is ever made: the SEALED old store a move finished in another session left behind, for the new store.
      // That is a read of a finished move, not a move - nothing is folded, sealed or cut over - so a heartbeat window may do it
      // too; a window that reloads after the move holds exactly that store, and a write into it is refused while the screen says
      // the steps are in the new place. An unsealed old store, or no seal check, is never replaced.
      const replacingSealedOld = name === 'new' && which === 'old' && typeof isSealed === 'function' && await isSealed(current);
      if (!allowMove() && !replacingSealedOld) return { state: 'refused', reason: 'heartbeat' };
      if (moving || closing || holds) return { state: 'refused', reason: 'busy' };
      if (which !== 'none') {
        if (!replacingSealedOld) return { state: 'refused', reason: 'busy' };
        try { if (current && typeof current.close === 'function') await current.close(); } catch { /* a sealed store still lets go */ }
        current = null; which = 'none';
      }
      moving = true;
      try {
        if (name === 'old') {
          try { current = await reopenOld(); which = 'old'; } catch (e) { current = null; which = 'none'; return { state: 'no-store', reason: 'old-unavailable', error: e }; }
          if (typeof isSealed === 'function' && await isSealed(current)) { current = null; which = 'none'; return { state: 'no-store', reason: 'old-sealed' }; }
          return { state: 'switched' };
        }
        if (name === 'new') {
          try { current = await buildNew(); which = 'new'; moved = true; return { state: 'switched' }; } catch (e) { current = null; which = 'none'; return { state: 'no-store', reason: 'new-unavailable', error: e }; }
        }
        return { state: 'refused', reason: 'not-moved' };
      } finally { moving = false; }
    },
    async run(fold) {
      // The rule lives here, not in a caller: a lock that is not exclusive moves nothing.
      if (!allowMove()) return { state: 'refused', reason: 'heartbeat' };
      if (moving || closing) return { state: 'refused', reason: 'already-running' };
      // Only a session on the OLD store can fold: one on the new store has already moved, and one with no store chose none (D4, states 6/15/16).
      if (which === 'new' || moved) return { state: 'refused', reason: 'already-moved' };
      const startedOnOld = which === 'old';
      closing = true;
      // An operation already running finishes first, so none is cut in half; a new one is refused (hold). The wait is bounded.
      if (holds) {
        let timer;
        const finished = new Promise((res) => { drained = () => res(true); });
        const waited = await Promise.race([finished, new Promise((res) => { timer = globalThis.setTimeout(() => res(false), drainMs); })]);
        globalThis.clearTimeout(timer);
        if (!waited) { drained = null; closing = false; return { state: 'refused', reason: 'busy' }; }
      }
      closing = false; moving = true;
      const old = current; current = null; which = 'none';
      let result; let thrown = null;
      try { if (old && typeof old.close === 'function') await old.close(); result = await fold(); } catch (e) { thrown = e; }
      try {
        if (!thrown && result && result.state === 'done') {
          try { moved = true; current = await buildNew(); which = 'new'; return { state: 'switched', result }; } catch (e) { current = null; which = 'none'; return { state: 'no-store', reason: 'new-unavailable', error: e }; }
        }
        // A session that started with no store stays with none: a failed fold never promotes it to the old store.
        if (!startedOnOld) return thrown ? { state: 'stayed', reason: 'fold-threw', error: thrown } : { state: 'stayed', reason: (result && result.reason) || 'fold-not-done', result };
        try {
          current = await reopenOld(); which = 'old';
          if (typeof isSealed === 'function' && await isSealed(current)) { current = null; which = 'none'; return { state: 'no-store', reason: 'old-sealed', result, thrown }; }
        } catch (e) { current = null; which = 'none'; return { state: 'no-store', reason: 'old-unavailable', error: e, result, thrown }; }
        return thrown ? { state: 'stayed', reason: 'fold-threw', error: thrown } : { state: 'stayed', reason: (result && result.reason) || 'fold-not-done', result };
      } finally { moving = false; }
    },
  };
}
