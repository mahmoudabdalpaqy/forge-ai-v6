// @ts-check
/* global TextEncoder */
// P8 slice 5 (ADR-P8-04): the run journal over the key store, a content-addressed artifact store, and checkpoint manifests.
// Honest scope: this sits on the IndexedDB key store the product has (string values), not the SQLite image of the r6 design.
// Artifacts are text (a string whose sha256 is its name). Each write is its own key write, so the unit of durability is one
// key write; a failed write is a named state that refuses further appends, and nothing here claims more.
// The journal's own blind spots stand (packages/planning/journal.js header): a rollback to an earlier prefix, a replay of an
// older valid chain and a fully re-hashed forgery are not detected by the chain. The manifest's head hash answers the first
// two only when the manifest itself survives untouched; it does not answer the third.
import { createJournal } from '../planning/journal.js';

export const JOURNAL_KEY = 'forge.v6.journal';
export const ARTIFACT_PREFIX = 'forge.v6.artifact.';
export const ARTIFACT_INDEX_KEY = 'forge.v6.artifacts.index';
export const MANIFEST_PREFIX = 'forge.v6.manifest.';

// One queue per store object: every read-modify-write of the artifact index and every manifest number goes through it, so a guard
// never acts on a read that another writer has already made stale. This covers writers in ONE page that share the store object.
// Two tabs hold two connections and are not covered (an instance lock is the design's answer and is not built).
/** @type {WeakMap<object, Promise<any>>} */
const queues = new WeakMap();
/** @template T @param {object} store @param {() => Promise<T>} fn @returns {Promise<T>} */
function locked(store, fn) {
  const run = (queues.get(store) || Promise.resolve()).then(fn, fn);
  queues.set(store, run.catch(() => {}));
  return run;
}
/** @type {WeakMap<object, Set<string>>} */
const openJournals = new WeakMap();

export class RunRecordError extends Error {
  /** @param {string} reason @param {string} [detail] */
  constructor(reason, detail = '') { super(`run record: ${reason}${detail ? ` (${detail})` : ''}`); this.name = 'RunRecordError'; this.reason = reason; }
}

/**
 * Open the journal stored under JOURNAL_KEY. Appends are visible at once and written through in order; flush() settles them.
 * After one failed write every append throws 'write-failed' until the journal is reopened from what the store really holds.
 * A second journal on the same store and key is refused ('second-instance') until close(): two would each hold their own copy of
 * the lines and one would silently overwrite the other's steps.
 * @param {{ store: any, hash: (t: string) => string, key?: string }} deps
 */
export async function openStoredJournal({ store, hash, key = JOURNAL_KEY }) {
  const taken = openJournals.get(store) || new Set();
  if (taken.has(key)) throw new RunRecordError('second-instance', key);
  taken.add(key); openJournals.set(store, taken);
  try {
    const raw = await store.get(key);
    /** @type {string[]} */
    const lines = raw ? String(raw).split('\n') : [];
    let queue = Promise.resolve();
    /** @type {any} */
    let failure = null;
    const persist = () => { queue = queue.then(() => store.set(key, lines.join('\n'))).catch((e) => { failure = failure || e; }); };
    const storage = {
      append(/** @type {string} */ line) {
        if (failure) throw new RunRecordError('write-failed', String(failure && failure.reason || failure));
        lines.push(line); persist();
      },
      readAll: () => lines.slice(),
      rewrite(/** @type {string[]} */ next) { lines.length = 0; lines.push(...next); persist(); },
    };
    const journal = createJournal({ storage, hash });
    return {
      journal,
      flush: async () => { await queue; if (failure) throw new RunRecordError('write-failed', String(failure.reason || failure)); },
      failed: () => failure,
      close: () => { taken.delete(key); },
    };
  } catch (e) { taken.delete(key); throw e; }
}

/**
 * Artifacts. put() is one serialised step: check the cap rule first (nothing is touched when it cannot be met), write and verify the
 * bytes, index them, then evict. Each eviction is journalled AND flushed before the bytes are removed; a removal that fails after
 * that is journalled as 'artifact-evict-failed' so the journal does not claim a removal that did not happen.
 * @param {{ store: any, hash: (t: string) => string, journal: any, flush: () => Promise<void>, capBytes?: number }} deps
 */
export function openArtifacts({ store, hash, journal, flush, capBytes = 5_000_000 }) {
  if (typeof flush !== 'function') throw new RunRecordError('flush-required');
  const size = (/** @type {string} */ t) => new TextEncoder().encode(t).length;
  const readIndex = async () => { const r = await store.get(ARTIFACT_INDEX_KEY); try { return r ? JSON.parse(r) : {}; } catch { throw new RunRecordError('index-unreadable'); } };
  const writeIndex = (/** @type {any} */ index) => store.set(ARTIFACT_INDEX_KEY, JSON.stringify(index));
  const total = (/** @type {any} */ index) => Object.values(index).reduce((a, e) => a + e.bytes, 0);
  /** @param {string} text @param {{ pin?: boolean }} opts */
  async function putLocked(text, opts) {
    const sha = hash(text); const bytes = size(text);
    if (bytes > capBytes) throw new RunRecordError('over-cap', `${bytes} > ${capBytes}`);
    const index = await readIndex();
    const isNew = !index[sha];
    // the refusal is decided BEFORE anything is written or removed: what must stay (pinned, plus this one) has to fit
    const keep = Object.entries(index).filter(([s, e]) => e.pinned || s === sha).reduce((a, [s, e]) => a + (s === sha ? 0 : e.bytes), 0) + bytes;
    if (keep > capBytes) throw new RunRecordError('pinned-over-cap');
    if (isNew) {
      await store.set(ARTIFACT_PREFIX + sha, text);
      // read back: a write that did not land is a refusal here, not a manifest that names a missing artifact later
      if ((await store.get(ARTIFACT_PREFIX + sha)) !== text) throw new RunRecordError('write-not-verified', sha);
      index[sha] = { bytes, n: Object.values(index).reduce((m, e) => Math.max(m, e.n), 0) + 1, pinned: !!opts.pin };
    } else if (opts.pin) index[sha].pinned = true;
    await writeIndex(index);
    const victims = Object.entries(index).filter(([s, e]) => !e.pinned && s !== sha).sort((a, b) => a[1].n - b[1].n);
    try {
      for (const [s, e] of victims) {
        if (total(index) <= capBytes) break;
        journal.append('artifact-evicted', { sha256: s, bytes: e.bytes });
        await flush(); // the record is on the device before the bytes go
        try { await store.remove(ARTIFACT_PREFIX + s); } catch (err) {
          journal.append('artifact-evict-failed', { sha256: s }); await flush().catch(() => {});
          throw err;
        }
        delete index[s];
        await writeIndex(index);
      }
    } catch (err) {
      // a failed put leaves nothing of itself behind
      if (isNew) { try { await store.remove(ARTIFACT_PREFIX + sha); delete index[sha]; await writeIndex(index); } catch { /* the index still lists it, so it is not an orphan */ } }
      throw err;
    }
    return sha;
  }
  return {
    /** Store text under its sha256. Same bytes, same name, one copy. @param {string} text @param {{ pin?: boolean }} [opts] */
    put(text, opts = {}) {
      if (typeof text !== 'string') return Promise.reject(new RunRecordError('text-only'));
      return locked(store, () => putLocked(text, opts));
    },
    /** @param {string} sha @returns {Promise<string|null>} null when absent; throws when the bytes no longer match their name */
    async get(sha) {
      const t = await store.get(ARTIFACT_PREFIX + sha);
      if (t === null) return null;
      if (hash(t) !== sha) throw new RunRecordError('artifact-altered', sha);
      return t;
    },
    list: () => locked(store, async () => Object.keys(await readIndex())),
  };
}

export const MANIFEST_COUNTER_KEY = 'forge.v6.manifest.next';

/** @param {{ store: any, hash: (t: string) => string, journal: any }} deps */
export function openManifests({ store, hash, journal }) {
  /** @param {any} m */
  const body = (m) => JSON.stringify({ seq: m.seq, headHash: m.headHash, artifacts: m.artifacts, schemaVersion: m.schemaVersion, n: m.n });
  return {
    /** Name the journal sequence AND head hash, the artifacts the run needs, and the schema version. The number comes from a stored
     *  counter read inside the same queue as every other write, never from a count of what is there.
     *  @param {{ artifacts?: string[], schemaVersion: number }} spec */
    write({ artifacts = [], schemaVersion }) {
      return locked(store, async () => {
        const recs = journal.records();
        if (!recs.length) throw new RunRecordError('empty-journal');
        const head = recs[recs.length - 1];
        const n = Number((await store.get(MANIFEST_COUNTER_KEY)) || 0) + 1;
        const m = { seq: head.seq, headHash: head.hash, artifacts: [...artifacts].sort(), schemaVersion, n };
        const full = { ...m, hash: hash(body(m)) };
        await store.set(MANIFEST_PREFIX + n, JSON.stringify(full));
        await store.set(MANIFEST_COUNTER_KEY, String(n));
        return full;
      });
    },
    /** Compare a stored manifest with the journal and the artifacts as they are now. Never throws on a bad manifest. An artifact the
     *  journal says was evicted is reported as 'evicted' and makes the check not ok: a restore that keys on ok must not run a run that
     *  is missing one of its artifacts.
     *  @param {number} n @param {{ get: (s: string) => Promise<string|null> }} arts */
    async check(n, arts) {
      const raw = await store.get(MANIFEST_PREFIX + n);
      if (raw === null) return { ok: false, problems: ['manifest-missing'], artifacts: {} };
      /** @type {any} */ let m;
      try { m = JSON.parse(raw); } catch { return { ok: false, problems: ['manifest-unreadable'], artifacts: {} }; }
      const problems = [];
      if (m.hash !== hash(body(m))) problems.push('manifest-altered');
      const ver = journal.verify();
      if (!ver.ok) problems.push('journal-corrupt');
      const at = ver.records[m.seq - 1];
      if (!at) problems.push('journal-shorter-than-manifest');
      else if (at.hash !== m.headHash) problems.push('journal-head-differs');
      const evicted = new Set();
      for (const r of ver.records) {
        if (r.type === 'artifact-evicted') evicted.add(r.data.sha256);
        else if (r.type === 'artifact-evict-failed') evicted.delete(r.data.sha256);
      }
      /** @type {Record<string,string>} */ const status = {};
      for (const sha of m.artifacts || []) {
        try { status[sha] = (await arts.get(sha)) !== null ? 'present' : evicted.has(sha) ? 'evicted' : 'missing'; }
        catch { status[sha] = 'altered'; }
        if (status[sha] !== 'present') problems.push(`artifact-${status[sha]}`);
      }
      return { ok: problems.length === 0, problems, artifacts: status };
    },
  };
}
