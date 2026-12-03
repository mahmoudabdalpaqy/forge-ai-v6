// @ts-check
/* global TextEncoder, setTimeout, clearTimeout */
// P8 slice 5 (ADR-P8-04): the run journal over the key store, a content-addressed artifact store, and checkpoint manifests.
// Honest scope: this sits on the browser key store the product has (string values), NOT the SQLite database ADR-P8-08 accepts.
// Artifacts are text (a string whose sha256 is its name). Each write is its own key write, so the unit of durability is one
// key write; a failed write is a named state that refuses further appends, and nothing here claims more.
// The journal's own blind spots stand (packages/planning/journal.js header): a rollback to an earlier prefix, a replay of an older
// valid chain and a fully re-hashed forgery are not detected by the chain. The manifest's head hash answers the first two only when
// the manifest itself survives untouched; it does not answer the third.
import { createJournal } from '../planning/journal.js';

export const JOURNAL_KEY = 'forge.v6.journal';
export const ARTIFACT_PREFIX = 'forge.v6.artifact.';
export const ARTIFACT_INDEX_KEY = 'forge.v6.artifacts.index';
export const MANIFEST_PREFIX = 'forge.v6.manifest.';
export const MANIFEST_COUNTER_KEY = 'forge.v6.manifest.next';
/** How long one queued step, or one journal write, may take before it fails with 'timed-out'. A slow store must be an error a person sees, never silence. */
export const STEP_TIMEOUT_MS = 10000;

export class RunRecordError extends Error {
  /** @param {string} reason @param {string} [detail] */
  constructor(reason, detail = '') { super(`run record: ${reason}${detail ? ` (${detail})` : ''}`); this.name = 'RunRecordError'; this.reason = reason; }
}

/** Fail with 'timed-out' when the promise has not settled in `ms`. The underlying call is not cancelled (a key store cannot cancel). */
function within(/** @type {Promise<any>} */ p, /** @type {number} */ ms, /** @type {string} */ what) {
  /** @type {any} */ let timer;
  const deadline = new Promise((_, reject) => { timer = setTimeout(() => reject(new RunRecordError('timed-out', what)), ms); });
  return Promise.race([p, deadline]).finally(() => clearTimeout(timer));
}

// One queue per store object: every read-modify-write of the artifact index and every manifest number goes through it, so a guard
// never acts on a read that another writer has already made stale. This covers writers in ONE page that share the store object.
// Two tabs hold two connections and are not covered (an instance lock is the design's answer and is not built).
/** @type {WeakMap<object, Promise<any>>} */
const queues = new WeakMap();
/**
 * Run one step on the store's queue with a deadline. When the deadline passes the step fails with 'timed-out', the queue moves on, and
 * the abandoned step is cut off: the store handle it was given throws on its next call, so it cannot write after the next step began.
 * What it left in the store before it was cut off is not known (see the notes).
 * @template T @param {any} store @param {number} ms @param {string} what @param {(s: any) => Promise<T>} fn @returns {Promise<T>}
 */
function locked(store, ms, what, fn) {
  const step = () => {
    const ctx = { dead: false };
    const guard = (/** @type {string} */ name) => (/** @type {any[]} */ ...args) => {
      if (ctx.dead) throw new RunRecordError('timed-out', `${what}: abandoned step`);
      return store[name](...args);
    };
    const scoped = { get: guard('get'), set: guard('set'), remove: guard('remove'), keys: guard('keys') };
    const body = Promise.resolve().then(() => fn(scoped));
    body.catch(() => {}); // an abandoned step that fails later is not an unhandled rejection
    return within(body, ms, what).catch((e) => { if (e && e.reason === 'timed-out') ctx.dead = true; throw e; });
  };
  const run = (queues.get(store) || Promise.resolve()).then(step, step);
  queues.set(store, run.catch(() => {}));
  return run;
}
/** @type {WeakMap<object, Set<string>>} */
const openJournals = new WeakMap();

/**
 * Open the journal stored under JOURNAL_KEY. Appends are visible at once and written through in order; flush() settles them.
 * After one failed write every append throws 'write-failed' until the journal is reopened from what the store really holds.
 * A second journal on the same store and key is refused ('second-instance') until close(). close() retires the instance: every write
 * path on it throws 'closed' afterwards, and the key is released only once its queued writes have settled.
 * @param {{ store: any, hash: (t: string) => string, key?: string, stepTimeoutMs?: number }} deps
 */
export async function openStoredJournal({ store, hash, key = JOURNAL_KEY, stepTimeoutMs = STEP_TIMEOUT_MS }) {
  const taken = openJournals.get(store) || new Set();
  if (taken.has(key)) throw new RunRecordError('second-instance', key);
  taken.add(key); openJournals.set(store, taken);
  try {
    const raw = await within(Promise.resolve(store.get(key)), stepTimeoutMs, 'journal read');
    /** @type {string[]} */
    const lines = raw ? String(raw).split('\n') : [];
    let queue = Promise.resolve();
    /** @type {any} */
    let failure = null;
    let closed = false;
    const refuseIfClosed = () => { if (closed) throw new RunRecordError('closed', key); };
    const persist = () => {
      queue = queue.then(() => (failure ? undefined : within(Promise.resolve(store.set(key, lines.join('\n'))), stepTimeoutMs, 'journal write'))).catch((e) => { failure = failure || e; });
    };
    const storage = {
      append(/** @type {string} */ line) {
        refuseIfClosed();
        if (failure) throw new RunRecordError('write-failed', String(failure && failure.reason || failure));
        lines.push(line); persist();
      },
      readAll: () => lines.slice(),
      // only createJournal calls this, while it opens (torn-tail repair), so it can never run on a closed instance
      rewrite(/** @type {string[]} */ next) { lines.length = 0; lines.push(...next); persist(); },
    };
    const journal = createJournal({ storage, hash });
    return {
      journal,
      flush: async () => { refuseIfClosed(); await queue; if (failure) throw new RunRecordError('write-failed', String(failure.reason || failure)); },
      failed: () => failure,
      close: async () => { closed = true; try { await queue; } finally { taken.delete(key); } },
    };
  } catch (e) { taken.delete(key); throw e; }
}

/**
 * Artifacts. put() is one serialised step that leaves the store exactly as it found it when it fails:
 *  1. refuse, before touching anything, when the pinned artifacts plus this one cannot fit;
 *  2. write the bytes, read them back, and write the index entry (the victims are still listed);
 *  3. journal every eviction and flush, then read the victims' bytes and remove them, then write the index without them.
 * Any failure from step 2 on removes the new bytes, puts back any victim already removed, restores the index as it was, and journals
 * 'artifact-evict-failed' for every eviction it had announced, so the journal never claims a removal that did not stay.
 * @param {{ store: any, hash: (t: string) => string, journal: any, flush: () => Promise<void>, capBytes?: number, stepTimeoutMs?: number }} deps
 */
export function openArtifacts({ store, hash, journal, flush, capBytes = 5_000_000, stepTimeoutMs = STEP_TIMEOUT_MS }) {
  if (typeof flush !== 'function') throw new RunRecordError('flush-required');
  const size = (/** @type {string} */ t) => new TextEncoder().encode(t).length;
  const parse = (/** @type {string|null} */ r) => { try { return r ? JSON.parse(r) : {}; } catch { throw new RunRecordError('index-unreadable'); } };
  const total = (/** @type {any} */ index) => Object.values(index).reduce((a, e) => a + e.bytes, 0);
  /** @param {any} st @param {string} text @param {{ pin?: boolean }} opts */
  async function putStep(st, text, opts) {
    const sha = hash(text); const bytes = size(text);
    if (bytes > capBytes) throw new RunRecordError('over-cap', `${bytes} > ${capBytes}`);
    const indexRaw = await st.get(ARTIFACT_INDEX_KEY);
    const index = parse(indexRaw);
    const isNew = !index[sha];
    // decided BEFORE anything is written or removed: what must stay (pinned, plus this one) has to fit
    const keep = Object.entries(index).reduce((a, [s, e]) => a + (s !== sha && e.pinned ? e.bytes : 0), 0) + bytes;
    if (keep > capBytes) throw new RunRecordError('pinned-over-cap');
    const maxN = Object.values(index).reduce((m, e) => Math.max(m, e.n), 0);
    index[sha] = { bytes, n: maxN + 1, pinned: !!(opts.pin || (index[sha] && index[sha].pinned)) }; // a re-put also refreshes the order
    /** @type {{ sha: string, bytes: number, text: string|null }[]} */ const victims = [];
    const removed = []; /** @type {string[]} */ let announced = [];
    const undo = async () => {
      // best effort, in this order: put back victims already removed, take back the new bytes, restore the index
      for (const v of removed) { try { if (v.text !== null) await st.set(ARTIFACT_PREFIX + v.sha, v.text); } catch { /* reported by the journal below */ } }
      if (isNew) { try { await st.remove(ARTIFACT_PREFIX + sha); } catch { /* the restored index does not list it */ } }
      try { if (indexRaw === null) await st.remove(ARTIFACT_INDEX_KEY); else await st.set(ARTIFACT_INDEX_KEY, indexRaw); } catch { /* nothing more can be done here */ }
      if (announced.length) {
        for (const s of announced) { try { journal.append('artifact-evict-failed', { sha256: s }); } catch { /* journal already failed */ } }
        await flush().catch(() => {});
      }
    };
    try {
      if (isNew) {
        await st.set(ARTIFACT_PREFIX + sha, text);
        // read back: a write that did not land is a refusal here, not a manifest that names a missing artifact later
        if ((await st.get(ARTIFACT_PREFIX + sha)) !== text) throw new RunRecordError('write-not-verified', sha);
      }
      await st.set(ARTIFACT_INDEX_KEY, JSON.stringify(index));
      let t = total(index);
      for (const [s, e] of Object.entries(index).filter(([k, v]) => !v.pinned && k !== sha).sort((a, b) => a[1].n - b[1].n)) {
        if (t <= capBytes) break;
        victims.push({ sha: s, bytes: e.bytes, text: null }); t -= e.bytes;
      }
      if (victims.length) {
        for (const v of victims) { journal.append('artifact-evicted', { sha256: v.sha, bytes: v.bytes }); announced.push(v.sha); }
        await flush(); // the records are on the device before any byte goes
        for (const v of victims) v.text = await st.get(ARTIFACT_PREFIX + v.sha);
        for (const v of victims) { await st.remove(ARTIFACT_PREFIX + v.sha); removed.push(v); }
        for (const v of victims) delete index[v.sha];
        await st.set(ARTIFACT_INDEX_KEY, JSON.stringify(index));
      }
    } catch (err) {
      await undo();
      throw err;
    }
    return sha;
  }
  return {
    /** Store text under its sha256. Same bytes, same name, one copy; asking again refreshes its place in the eviction order.
     *  @param {string} text @param {{ pin?: boolean }} [opts] */
    put(text, opts = {}) {
      if (typeof text !== 'string') return Promise.reject(new RunRecordError('text-only'));
      return locked(store, stepTimeoutMs, 'put', (st) => putStep(st, text, opts));
    },
    /** @param {string} sha @returns {Promise<string|null>} null when absent; throws when the bytes no longer match their name */
    async get(sha) {
      const t = await within(Promise.resolve(store.get(ARTIFACT_PREFIX + sha)), stepTimeoutMs, 'artifact read');
      if (t === null) return null;
      if (hash(t) !== sha) throw new RunRecordError('artifact-altered', sha);
      return t;
    },
    list: () => locked(store, stepTimeoutMs, 'list', async (st) => Object.keys(parse(await st.get(ARTIFACT_INDEX_KEY)))),
  };
}

/** @param {{ store: any, hash: (t: string) => string, journal: any, stepTimeoutMs?: number }} deps */
export function openManifests({ store, hash, journal, stepTimeoutMs = STEP_TIMEOUT_MS }) {
  /** @param {any} m */
  const body = (m) => JSON.stringify({ seq: m.seq, headHash: m.headHash, artifacts: m.artifacts, schemaVersion: m.schemaVersion, n: m.n });
  return {
    /** Name the journal sequence AND head hash, the artifacts the run needs, and the schema version. The number comes from a stored
     *  counter read inside the same queue as every other write, never from a count of what is there.
     *  @param {{ artifacts?: string[], schemaVersion: number }} spec */
    write({ artifacts = [], schemaVersion }) {
      return locked(store, stepTimeoutMs, 'manifest write', async (st) => {
        const recs = journal.records();
        if (!recs.length) throw new RunRecordError('empty-journal');
        const head = recs[recs.length - 1];
        const n = Number((await st.get(MANIFEST_COUNTER_KEY)) || 0) + 1;
        const m = { seq: head.seq, headHash: head.hash, artifacts: [...artifacts].sort(), schemaVersion, n };
        const full = { ...m, hash: hash(body(m)) };
        await st.set(MANIFEST_PREFIX + n, JSON.stringify(full));
        await st.set(MANIFEST_COUNTER_KEY, String(n));
        return full;
      });
    },
    /** Compare a stored manifest with the journal and the artifacts as they are now. Never throws on a bad manifest. An artifact the
     *  journal says was evicted is reported as 'evicted' and makes the check not ok: a restore that keys on ok must not run a run that
     *  is missing one of its artifacts.
     *  @param {number} n @param {{ get: (s: string) => Promise<string|null> }} arts */
    async check(n, arts) {
      const raw = await within(Promise.resolve(store.get(MANIFEST_PREFIX + n)), stepTimeoutMs, 'manifest read');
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
