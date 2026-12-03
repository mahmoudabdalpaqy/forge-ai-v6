// The one object the step store writes through. It points at the old adapter until a fold is DONE, at the key-store adapter after,
// and at nothing while the fold runs or when no store can be opened: a write then is refused with a code, never sent to a store
// that is closed, sealed or not the chosen one (D4 and rev4 C). `db` is handed to createSnapshotStore once; switching needs no
// rebuild of the store and no reload, because the store keeps calling the same `db` and it forwards to the current adapter.
const refuse = (code, message) => Object.assign(new Error(message), { code });

export function createStepSwitch(input) {
  const { initial, reopenOld, buildNew } = input;
  if (typeof reopenOld !== 'function' || typeof buildNew !== 'function') throw new Error('createStepSwitch needs reopenOld and buildNew');
  let current = initial || null;
  let which = initial ? 'old' : 'none';
  let moving = false;
  const forward = (name) => async (...a) => {
    if (moving) throw refuse('moving', 'the step history is being moved');
    if (!current) throw refuse('no-store', 'no step store is open');
    return current[name](...a);
  };
  const db = { get: forward('get'), put: forward('put'), del: forward('del'), all: forward('all'), close() {} };
  return {
    db,
    which: () => which,
    /**
     * Close the old adapter, run the fold, and choose the store from its result. `fold` is the caller's runFold call.
     * done -> the key-store adapter. Anything else, including a throw -> the old adapter REOPENED so steps keep saving.
     * If the old one cannot be reopened, or the new one cannot be built, no store is chosen and writes are refused, never guessed.
     */
    async run(fold) {
      if (moving) return { state: 'refused', reason: 'already-running' };
      moving = true;
      const old = current; current = null; which = 'none';
      let result; let thrown = null;
      try { if (old && typeof old.close === 'function') await old.close(); result = await fold(); } catch (e) { thrown = e; }
      try {
        if (!thrown && result && result.state === 'done') {
          try { current = await buildNew(); which = 'new'; return { state: 'switched', result }; } catch (e) { current = null; which = 'none'; return { state: 'no-store', reason: 'new-unavailable', error: e }; }
        }
        try { current = await reopenOld(); which = 'old'; } catch (e) { current = null; which = 'none'; return { state: 'no-store', reason: 'old-unavailable', error: e, result, thrown }; }
        return thrown ? { state: 'stayed', reason: 'fold-threw', error: thrown } : { state: 'stayed', reason: (result && result.reason) || 'fold-not-done', result };
      } finally { moving = false; }
    },
  };
}
