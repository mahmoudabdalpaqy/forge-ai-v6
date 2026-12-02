// @ts-check
// P8 slice 3: the V5 import's APPLY - the half that writes.
//
// The import writes over stores that already hold the user's work, so it is the one place besides the flush where a wrong answer
// destroys something instead of merely failing. Three properties are structural here, not hoped for:
//
// 1. Nothing the target holds is touched until the whole import has been staged and read back. Every carried value is written
//    under a staging prefix as an envelope {key, v (the new value), c (its checksum), p (the value the key held before), had},
//    re-read, and compared to the checksum the plan recorded. A source that is corrupt or truncated produces zero writes to the
//    real keys, and the target is exactly as it was.
// 2. The commit is ONE key. `forge.import.commit` names every staged key with its checksum, and it is the only thing that turns a
//    staged import into a real one. Before it lands, an interruption leaves only staging garbage (recoverImport deletes it, the
//    target is untouched). After it lands, the import is decided: recoverImport finishes copying from the staged copies, so a
//    crash mid-copy is completed rather than half-applied, and every real key holds either its old value or its new one.
// 3. It is reversible. Each envelope carries the value its key held before the import, so a commit record that is damaged at the
//    mid-copy moment rolls the target back to exactly the old set instead of leaving a mixture. The staging envelopes are only
//    deleted once the rollback has finished, so a rollback interrupted part way converges on the old set at the next open rather
//    than stopping in a third state.
//
// The one state this cannot repair: a damaged commit record AND a damaged staging envelope for a key. Then the old value for that
// key is not readable from anywhere, so nothing is written and recoverImport says so (blocked: 'rollback-unavailable') rather
// than guessing. That is reported, never silent.
import { checksumOf, DUAL_WRITTEN } from './import-v5.js';

export const STAGING_PREFIX = 'forge.import.staging.';
export const COMMIT_KEY = 'forge.import.commit';

const textOf = (value) => JSON.stringify(value);

/**
 * Apply a plan to a target storage.
 * @param {{ plan: any, target: { getItem: Function, setItem: Function, removeItem: Function, keys: Function }, now?: number, id?: string, dual?: any }} options
 */
export function applyImport(options) {
  const { plan, target } = options;
  if (!target || typeof target.setItem !== 'function') throw new Error('import: a target with setItem is required');
  if (!plan || !Array.isArray(plan.carried)) throw new Error('import: a plan is required');

  // A plan that already refused a key was built from a source that could not be read whole. Refusing here is the difference
  // between "this file was damaged" and "your work is now half of this file".
  if (Array.isArray(plan.refused) && plan.refused.length > 0) {
    return { applied: false, reason: 'source-refused', refused: plan.refused, wrote: 0 };
  }

  const id = options.id || `imp-${(options.now ?? Date.now()).toString(36)}`;
  const staged = [];
  for (const entry of plan.carried) {
    const text = textOf(entry.value);
    // The plan recorded a checksum of the bytes it read. Re-checksumming what we are about to write is what makes a truncated or
    // corrupt source stop here instead of landing: a value that does not match its own record is not carried.
    const expected = plan.checksums ? plan.checksums[entry.key] : undefined;
    if (expected && checksumOf(text) !== expected) {
      return { applied: false, reason: 'checksum-mismatch', key: entry.key, wrote: 0 };
    }
    const prior = target.getItem(entry.key);
    const previous = prior === null || prior === undefined ? null : String(prior);
    // The previous value carries its own checksum: it is the field trusted at the worst moment, and a corrupted one would be
    // written over the user's key by a rollback that believed it.
    const envelope = textOf({ key: entry.key, v: text, c: checksumOf(text), p: previous, pc: previous === null ? null : checksumOf(previous), had: previous !== null });
    const stageKey = STAGING_PREFIX + id + '.' + entry.key;
    target.setItem(stageKey, envelope);
    if (String(target.getItem(stageKey)) !== envelope) {
      return { applied: false, reason: 'stage-not-durable', key: entry.key, wrote: 0 };
    }
    staged.push({ key: entry.key, stageKey, checksum: checksumOf(text) });
  }

  // The commit point. One key, written once, naming everything the import will make real.
  target.setItem(COMMIT_KEY, textOf({ id, at: options.now ?? Date.now(), entries: staged }));

  const result = finishImport(target, id);
  if (result.applied && options.dual) mirrorDual(options.dual, target, result.keys);
  return result;
}

/** The three keys with readers outside the facade are written to the raw path too, so the import cannot leave one side behind. */
function mirrorDual(dual, target, keys) {
  for (const key of keys) {
    if (!DUAL_WRITTEN.includes(key)) continue;
    const text = target.getItem(key);
    if (text !== null && text !== undefined) dual.write(key, text);
  }
}

/** Copy the staged values into the real keys, then clear the staging area. Safe to call again after any interruption. */
function finishImport(target, id) {
  const record = JSON.parse(String(target.getItem(COMMIT_KEY)));
  if (!record || record.id !== id) return { applied: false, reason: 'commit-missing', wrote: 0 };
  let wrote = 0;
  for (const entry of record.entries) {
    const envelope = readEnvelope(target, entry.stageKey);
    if (!envelope) {
      // An envelope that is gone is not the same as one that is damaged. The copy deletes envelopes before it deletes the commit
      // record, so a crash in that window leaves a finished import with nothing staged; if the real key already holds the value
      // the commit record vouches for, this entry is done and the import is finished rather than reported as stopped part way.
      const current = target.getItem(entry.key);
      if (current !== null && current !== undefined && checksumOf(String(current)) === entry.checksum) { wrote += 1; continue; }
      return { applied: false, reason: 'staged-damaged', blocked: 'staged-damaged', key: entry.key, wrote };
    }
    if (envelope.c !== entry.checksum) return { applied: false, reason: 'staged-damaged', blocked: 'staged-damaged', key: entry.key, wrote };
    target.setItem(entry.key, envelope.v);
    wrote += 1;
  }
  for (const entry of record.entries) target.removeItem(entry.stageKey);
  target.removeItem(COMMIT_KEY);
  return { applied: true, id, wrote, keys: record.entries.map((e) => e.key) };
}

function readEnvelope(target, stageKey) {
  const raw = target.getItem(stageKey);
  if (raw === null || raw === undefined) return null;
  try {
    const envelope = JSON.parse(String(raw));
    if (!envelope || typeof envelope.key !== 'string' || typeof envelope.v !== 'string') return null;
    if (checksumOf(envelope.v) !== envelope.c) return null;
    if (envelope.had) {
      if (typeof envelope.p !== 'string' || envelope.pc === null || envelope.pc === undefined) return null;
      if (checksumOf(envelope.p) !== envelope.pc) return null;
    }
    return envelope;
  } catch { return null; }
}

/**
 * Put every key the staging area names back to the value its envelope recorded. Idempotent, so an interrupted rollback simply runs
 * again at the next open. Refuses to start unless every envelope is readable, so it cannot leave a half-rolled-back target.
 */
function rollBack(target) {
  const stageKeys = (target.keys() || []).filter((k) => String(k).startsWith(STAGING_PREFIX));
  if (stageKeys.length === 0) {
    target.removeItem(COMMIT_KEY);
    return { resumed: false, rolledBack: 0, discarded: 0 };
  }
  const envelopes = [];
  for (const stageKey of stageKeys) {
    const envelope = readEnvelope(target, stageKey);
    if (!envelope) return { resumed: false, rolledBack: 0, blocked: 'rollback-unavailable', stageKey };
    envelopes.push({ stageKey, envelope });
  }
  for (const { envelope } of envelopes) {
    if (envelope.had) target.setItem(envelope.key, envelope.p);
    else target.removeItem(envelope.key);
  }
  for (const { stageKey } of envelopes) target.removeItem(stageKey);
  target.removeItem(COMMIT_KEY);
  return { resumed: false, rolledBack: envelopes.length };
}

/**
 * Called on open, before anything reads the target. Three answers:
 *   - no commit record: an import was interrupted before it was decided, so its staging is garbage and goes; nothing else changes.
 *   - a readable commit record: the import was decided, so finish it from the staged copies.
 *   - a commit record that cannot be read: the import may have been part way through its copy, so put the old values back.
 * @param {{ getItem: Function, setItem: Function, removeItem: Function, keys: Function }} target
 */
export function recoverImport(target, dual) {
  const raw = target.getItem(COMMIT_KEY);
  if (raw === null || raw === undefined) {
    const orphans = (target.keys() || []).filter((k) => String(k).startsWith(STAGING_PREFIX));
    for (const k of orphans) target.removeItem(k);
    return { resumed: false, discarded: orphans.length };
  }
  let record;
  try { record = JSON.parse(String(raw)); } catch { return rollBack(target); }
  if (!record || !Array.isArray(record.entries)) return rollBack(target);
  const finished = finishImport(target, record.id);
  if (finished.applied && dual) mirrorDual(dual, target, finished.keys);
  return { resumed: true, ...finished };
}
