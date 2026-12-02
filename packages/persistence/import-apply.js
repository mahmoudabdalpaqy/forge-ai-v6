// @ts-check
// P8 slice 3: the V5 import's APPLY - the half that writes.
//
// The import writes over stores that already hold the user's work, so it is the one place besides the flush where a wrong answer
// destroys something instead of merely failing. Two properties are structural here, not hoped for:
//
// 1. Nothing the target holds is touched until the whole import has been staged and read back. Every carried value is written
//    under a staging prefix, re-read, and compared to the checksum the plan recorded. A source that is corrupt or truncated at
//    this point produces zero writes to the real keys, and the target is exactly as it was.
// 2. The commit is ONE key. `forge.import.commit` names every staged key with its checksum, and it is the only thing that turns a
//    staged import into a real one. Before it lands, an interruption leaves only staging garbage (recoverImport deletes it, the
//    target is untouched). After it lands, the import is decided: recoverImport finishes copying from the staged copies, so a
//    crash mid-copy is completed rather than half-applied, and every real key holds either its old value or its new one - never a
//    mixture and never a partial value, because each key is written whole.
import { checksumOf } from './import-v5.js';

export const STAGING_PREFIX = 'forge.import.staging.';
export const COMMIT_KEY = 'forge.import.commit';

const textOf = (value) => JSON.stringify(value);

/**
 * Apply a plan to a target storage.
 * @param {{ plan: any, target: { getItem: Function, setItem: Function, removeItem: Function, keys: Function }, now?: number, id?: string }} options
 */
export function applyImport(options) {
  const { plan, target } = options;
  if (!target || typeof target.setItem !== 'function') throw new Error('import: a target with setItem is required');
  if (!plan || !Array.isArray(plan.carried)) throw new Error('import: a plan is required');

  // A plan that already refused a key is a plan built from a source that could not be read whole. Refusing here is the difference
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
    const stageKey = STAGING_PREFIX + id + '.' + entry.key;
    target.setItem(stageKey, text);
    if (String(target.getItem(stageKey)) !== text) {
      return { applied: false, reason: 'stage-not-durable', key: entry.key, wrote: 0 };
    }
    staged.push({ key: entry.key, stageKey, checksum: checksumOf(text) });
  }

  // The commit point. One key, written once, naming everything the import will make real.
  target.setItem(COMMIT_KEY, textOf({ id, at: options.now ?? Date.now(), entries: staged }));

  return finishImport(target, id);
}

/** Copy the staged values into the real keys, then clear the staging area. Safe to call again after any interruption. */
function finishImport(target, id) {
  const record = JSON.parse(String(target.getItem(COMMIT_KEY)));
  if (!record || record.id !== id) return { applied: false, reason: 'commit-missing', wrote: 0 };
  let wrote = 0;
  for (const entry of record.entries) {
    const text = String(target.getItem(entry.stageKey));
    if (checksumOf(text) !== entry.checksum) return { applied: false, reason: 'staged-damaged', key: entry.key, wrote };
    target.setItem(entry.key, text);
    wrote += 1;
  }
  for (const entry of record.entries) target.removeItem(entry.stageKey);
  target.removeItem(COMMIT_KEY);
  return { applied: true, id, wrote, keys: record.entries.map((e) => e.key) };
}

/**
 * Called on open, before anything reads the target. Two answers only:
 *   - no commit record: an import was interrupted before it was decided, so its staging is garbage and goes; nothing else changes.
 *   - a commit record: the import was decided, so finish it from the staged copies.
 * @param {{ getItem: Function, setItem: Function, removeItem: Function, keys: Function }} target
 */
export function recoverImport(target) {
  const raw = target.getItem(COMMIT_KEY);
  if (raw === null || raw === undefined) {
    const orphans = (target.keys() || []).filter((k) => String(k).startsWith(STAGING_PREFIX));
    for (const k of orphans) target.removeItem(k);
    return { resumed: false, discarded: orphans.length };
  }
  let record;
  try { record = JSON.parse(String(raw)); } catch { target.removeItem(COMMIT_KEY); return { resumed: false, discarded: 0, reason: 'commit-unreadable' }; }
  return { resumed: true, ...finishImport(target, record.id) };
}
