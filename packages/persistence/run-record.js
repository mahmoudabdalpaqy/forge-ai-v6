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
//
// THE SUSPECT RULE. A deadline can abandon a step but cannot cancel a call already handed to the store, so that call may still land
// later, over newer state. After any timed-out call the store object is SUSPECT: every later write on it (put, manifest write, journal
// append, journal flush, and any undo) refuses with 'store-suspect'; reads still work. Only reconcile() clears it, and only when no
// abandoned call is still in flight: it re-reads the index and checks the bytes against it. After a stall we do not know what landed,
// so we stop writing and check, instead of writing on top of a guess.
/** @type {Map<string, { queue: Promise<any>, suspect: boolean, pending: Set<Promise<any>>, rec: any }>} */
const states = new Map();
/** The state belongs to the DATA, not to a handle: it is keyed on the database name the store carries, so a second store object over the
 *  same database shares the queue, the suspicion and the pending calls. A store with no name is refused: nothing could tie two objects
 *  over the same data together, so the rule could not hold for it. */
const stateOf = (/** @type {any} */ store) => {
  const name = store && store.name;
  if (typeof name !== 'string' || !name) throw new RunRecordError('store-unnamed', 'the store has no database name');
  let s = states.get(name);
  if (!s) { s = { queue: Promise.resolve(), suspect: false, pending: new Set(), rec: null }; states.set(name, s); }
  return s;
};
const refuseIfSuspect = (/** @type {object} */ store) => { if (stateOf(store).suspect) throw new RunRecordError('store-suspect', 'a store call timed out; reconcile before writing'); };
/** Every call handed to the store is tracked until it settles, so reconcile can tell whether an abandoned one is still out there. */
function track(/** @type {object} */ store, /** @type {Promise<any>} */ p) {
  const st = stateOf(store); st.pending.add(p);
  const done = () => { st.pending.delete(p); }; p.then(done, done);
  return p;
}
/**
 * Run one step on the store's queue with a deadline. When the deadline passes the step fails with 'timed-out', the store becomes
 * suspect, the queue moves on, and the abandoned step is cut off: its handle throws on the next call, and its undo writes nothing.
 * @template T @param {any} store @param {number} ms @param {string} what @param {(s: any) => Promise<T>} fn
 * @param {{ writes?: boolean, bypass?: boolean }} [mode] @returns {Promise<T>}
 */
function locked(store, ms, what, fn, mode = {}) {
  const state = stateOf(store);
  const step = () => {
    const ctx = { dead: false };
    const gone = () => new RunRecordError('timed-out', `${what}: abandoned step`);
    const guard = (/** @type {string} */ name, /** @type {boolean} */ write) => (/** @type {any[]} */ ...args) => {
      if (ctx.dead) throw gone();
      if (write && !mode.bypass) refuseIfSuspect(store);
      const call = Promise.resolve(store[name](...args));
      return write ? track(store, call) : call;
    };
    const scoped = {
      get: guard('get', false), keys: guard('keys', false), set: guard('set', true), remove: guard('remove', true),
      /** false once the step was cut off or the store went suspect: nothing may be written, journal included */
      live: () => !ctx.dead && (mode.bypass || !state.suspect),
    };
    if (mode.writes) refuseIfSuspect(store);
    const body = Promise.resolve().then(() => fn(scoped));
    body.catch(() => {}); // an abandoned step that fails later is not an unhandled rejection
    return within(body, ms, what).catch((e) => { if (e && e.reason === 'timed-out' && !ctx.dead) { ctx.dead = true; state.suspect = true; } throw e; });
  };
  const run = state.queue.then(step, step);
  state.queue = run.catch(() => {});
  return run;
}
/** @type {Map<string, Set<string>>} */
const openJournals = new Map();

/**
 * Open the journal stored under JOURNAL_KEY. Appends are visible at once and written through in order; flush() settles them.
 * After one failed write every append throws 'write-failed' until the journal is reopened from what the store really holds.
 * A second journal on the same store and key is refused ('second-instance') until close(). close() retires the instance: every write
 * path on it throws 'closed' afterwards, and the key is released only once its queued writes have settled.
 * @param {{ store: any, hash: (t: string) => string, key?: string, stepTimeoutMs?: number }} deps
 */
export async function openStoredJournal({ store, hash, key = JOURNAL_KEY, stepTimeoutMs = STEP_TIMEOUT_MS }) {
  const dbName = (stateOf(store), store.name);
  const taken = openJournals.get(dbName) || new Set();
  if (taken.has(key)) throw new RunRecordError('second-instance', key);
  taken.add(key); openJournals.set(dbName, taken);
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
      queue = queue.then(() => (failure ? undefined : within(track(store, Promise.resolve(store.set(key, lines.join('\n')))), stepTimeoutMs, 'journal write'))).catch((e) => {
        failure = failure || e;
        if (e && e.reason === 'timed-out') stateOf(store).suspect = true; // the write may still land: the store is suspect
      });
    };
    const storage = {
      append(/** @type {string} */ line) {
        refuseIfClosed(); refuseIfSuspect(store);
        if (failure) throw new RunRecordError('write-failed', String(failure && failure.reason || failure));
        lines.push(line); persist();
      },
      readAll: () => lines.slice(),
      // only createJournal calls this, while it opens (torn-tail repair), so it can never run on a closed instance; the repair is a WRITE,
      // so a suspect store refuses it and the open fails closed
      rewrite(/** @type {string[]} */ next) { refuseIfSuspect(store); lines.length = 0; lines.push(...next); persist(); },
    };
    const journal = createJournal({ storage, hash });
    return {
      journal,
      flush: async () => { refuseIfClosed(); refuseIfSuspect(store); await queue; if (failure) throw new RunRecordError('write-failed', String(failure.reason || failure)); },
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
    // decided BEFORE anything is written or removed: what must stay (pinned, plus this one) has to fit
    const keep = Object.entries(index).reduce((a, [s, e]) => a + (s !== sha && e.pinned ? e.bytes : 0), 0) + bytes;
    if (keep > capBytes) throw new RunRecordError('pinned-over-cap');
    // "stored" has to be true: an indexed sha whose bytes are gone or changed is written again, never reported as stored
    const have = await st.get(ARTIFACT_PREFIX + sha);
    const wroteBytes = have !== text;
    const maxN = Object.values(index).reduce((m, e) => Math.max(m, e.n), 0);
    const newPin = !!opts.pin && !(index[sha] && index[sha].pinned);
    let pinAnnounced = false;
    index[sha] = { bytes, n: maxN + 1, pinned: !!(opts.pin || (index[sha] && index[sha].pinned)) }; // a re-put also refreshes the order
    /** @type {{ sha: string, bytes: number, text: string|null }[]} */ const victims = [];
    /** @type {typeof victims} */ const removed = []; /** @type {string[]} */ const announced = [];
    const undo = async () => {
      // A step that was cut off, or a suspect store, writes NOTHING here: what landed is not known, and reconcile sorts it out.
      if (!st.live()) return;
      /** @type {Set<string>} */ const lost = new Set(); // removed and could not be put back: the journal's "evicted" stays true
      for (const v of removed) { try { if (v.text !== null) await st.set(ARTIFACT_PREFIX + v.sha, v.text); else lost.add(v.sha); } catch { lost.add(v.sha); } }
      if (wroteBytes) { try { await st.remove(ARTIFACT_PREFIX + sha); } catch { /* the restored index does not list it */ } }
      // the index goes back as it was, minus any victim whose bytes could not be put back: the index must not claim bytes that are gone
      try {
        if (lost.size) { const back = parse(indexRaw); for (const x of lost) delete back[x]; await st.set(ARTIFACT_INDEX_KEY, JSON.stringify(back)); }
        else if (indexRaw === null) await st.remove(ARTIFACT_INDEX_KEY); else await st.set(ARTIFACT_INDEX_KEY, indexRaw);
      } catch { /* nothing more can be done here */ }
      // a pin that was journalled for a put that did not happen is taken back
      if (pinAnnounced && st.live()) { try { journal.append('artifact-unpinned', { sha256: sha }); await flush().catch(() => {}); } catch { /* journal already failed */ } }
      // a retraction only for an eviction that did not stay
      const retract = announced.filter((x) => !lost.has(x));
      if (retract.length && st.live()) {
        for (const x of retract) { try { journal.append('artifact-evict-failed', { sha256: x }); } catch { /* journal already failed */ } }
        await flush().catch(() => {});
      }
    };
    try {
      if (wroteBytes) {
        await st.set(ARTIFACT_PREFIX + sha, text);
        // read back: a write that did not land is a refusal here, not a manifest that names a missing artifact later
        if ((await st.get(ARTIFACT_PREFIX + sha)) !== text) throw new RunRecordError('write-not-verified', sha);
      }
      // a pin is durable only if the journal says so: it is recorded and flushed before the index claims it
      if (newPin) { journal.append('artifact-pinned', { sha256: sha }); pinAnnounced = true; await flush(); }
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
  /** One page of the check that lifts the suspicion after a stall. See THE SUSPECT RULE.
   *  - It refuses ('in-flight') while a write the deadline abandoned has not settled, because that write could land after this check.
   *  - It is paged and resumable: each call reads at most pageSize artifacts inside one deadline and keeps its progress, so a store
   *    larger than one deadline still reconciles, across several calls. {done:false} means call again.
   *  - The index is rebuilt from the bytes when it is unreadable (the sha is the key), and always rewritten to match the bytes: entries
   *    with no bytes or changed bytes are dropped and reported, valid bytes the index lost are adopted. Nothing is deleted.
   *  - Pins come back from the journal's pin/unpin records. An adopted entry the journal says nothing about is unpinned and listed in
   *    adoptedUnpinned.
   *  @param {any} st @param {number} pageSize */
  async function reconcileStep(st, pageSize) {
    const state = stateOf(store);
    if (state.pending.size) {
      await within(Promise.allSettled([...state.pending]), Math.floor(stepTimeoutMs / 2), 'reconcile wait for in-flight calls').catch(() => {});
      if (state.pending.size) throw new RunRecordError('in-flight', `${state.pending.size} abandoned write(s) have not settled`);
    }
    if (!state.rec) {
      const raw = await st.get(ARTIFACT_INDEX_KEY);
      /** @type {any} */ let idx = {}; let rebuilt = false;
      try { idx = raw ? JSON.parse(raw) : {}; if (!idx || typeof idx !== 'object' || Array.isArray(idx)) throw new Error('shape'); } catch { idx = {}; rebuilt = true; }
      const keys = (await st.keys()).filter((k) => k.startsWith(ARTIFACT_PREFIX)).map((k) => k.slice(ARTIFACT_PREFIX.length));
      const all = [...new Set([...Object.keys(idx), ...keys])].sort();
      if (!st.live()) throw new RunRecordError('timed-out', 'reconcile: abandoned step');
      state.rec = { idx, rebuilt, all, pos: 0, valid: new Map(), missing: [], altered: [] };
    }
    const rec = state.rec;
    let done = 0;
    while (rec.pos < rec.all.length && done < pageSize) {
      const sha = rec.all[rec.pos];
      const t = await st.get(ARTIFACT_PREFIX + sha);
      if (!st.live()) throw new RunRecordError('timed-out', 'reconcile: abandoned step');
      if (t === null) { if (rec.idx[sha]) rec.missing.push(sha); } else if (hash(t) !== sha) rec.altered.push(sha); else rec.valid.set(sha, size(t));
      rec.pos += 1; done += 1;
    }
    if (rec.pos < rec.all.length) return { done: false, checked: rec.pos, total: rec.all.length };
    const known = new Map(); // what the journal says about pins: last record wins
    for (const r of journal.records()) {
      if (r.type === 'artifact-pinned') known.set(r.data.sha256, true); else if (r.type === 'artifact-unpinned') known.set(r.data.sha256, false);
    }
    /** @type {Record<string, any>} */ const next = {};
    /** @type {string[]} */ const adopted = []; /** @type {string[]} */ const adoptedUnpinned = []; /** @type {string[]} */ const pinsRestored = [];
    let n = Object.values(rec.idx).reduce((m, e) => Math.max(m, (e && e.n) || 0), 0);
    for (const [sha, bytes] of rec.valid) {
      if (rec.idx[sha]) { next[sha] = rec.idx[sha]; continue; }
      n += 1; const pinned = known.get(sha) === true;
      next[sha] = { bytes, n, pinned }; adopted.push(sha);
      if (pinned) pinsRestored.push(sha);
      if (!known.has(sha)) adoptedUnpinned.push(sha);
    }
    await st.set(ARTIFACT_INDEX_KEY, JSON.stringify(next));
    const report = { done: true, missing: rec.missing, altered: rec.altered, adopted, adoptedUnpinned, pinsRestored, rebuilt: rec.rebuilt };
    state.rec = null; state.suspect = false;
    return report;
  }
  return {
    /** Store text under its sha256. Same bytes, same name, one copy; asking again refreshes its place in the eviction order.
     *  @param {string} text @param {{ pin?: boolean }} [opts] */
    put(text, opts = {}) {
      if (typeof text !== 'string') return Promise.reject(new RunRecordError('text-only'));
      return locked(store, stepTimeoutMs, 'put', (st) => putStep(st, text, opts), { writes: true });
    },
    /** @param {string} sha @returns {Promise<string|null>} null when absent; throws when the bytes no longer match their name */
    async get(sha) {
      const t = await within(Promise.resolve(store.get(ARTIFACT_PREFIX + sha)), stepTimeoutMs, 'artifact read');
      if (t === null) return null;
      if (hash(t) !== sha) throw new RunRecordError('artifact-altered', sha);
      return t;
    },
    list: () => locked(store, stepTimeoutMs, 'list', async (st) => Object.keys(parse(await st.get(ARTIFACT_INDEX_KEY)))),
    /** One page of reconcile (see above). @param {{ pageSize?: number }} [o] */
    reconcile: (o = {}) => locked(store, stepTimeoutMs, 'reconcile', (st) => reconcileStep(st, o.pageSize || 50), { bypass: true }),
    /** Pages until done. Each page has its own deadline; an error stops it and the next call resumes where it stopped. @param {{ pageSize?: number }} [o] */
    async reconcileAll(o = {}) {
      for (;;) { const r = await this.reconcile(o); if (r.done) return r; }
    },
    /** Take a pin off an artifact; journalled before the index says so. @param {string} sha */
    unpin(sha) {
      return locked(store, stepTimeoutMs, 'unpin', async (st) => {
        const index = parse(await st.get(ARTIFACT_INDEX_KEY));
        if (!index[sha]) throw new RunRecordError('not-found', sha);
        if (!index[sha].pinned) return sha;
        journal.append('artifact-unpinned', { sha256: sha }); await flush();
        index[sha].pinned = false;
        try { await st.set(ARTIFACT_INDEX_KEY, JSON.stringify(index)); } catch (e) {
          if (st.live()) { try { journal.append('artifact-pinned', { sha256: sha }); await flush().catch(() => {}); } catch { /* journal already failed */ } }
          throw e;
        }
        return sha;
      }, { writes: true });
    },
    /** true while writes are refused */
    suspect: () => stateOf(store).suspect,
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
      }, { writes: true });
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
