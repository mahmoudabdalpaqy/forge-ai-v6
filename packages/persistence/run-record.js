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

export class RunRecordError extends Error {
  /** @param {string} reason @param {string} [detail] */
  constructor(reason, detail = '') { super(`run record: ${reason}${detail ? ` (${detail})` : ''}`); this.name = 'RunRecordError'; this.reason = reason; }
}

/**
 * Open the journal stored under JOURNAL_KEY. Appends are visible at once and written through in order; flush() settles them.
 * After one failed write every append throws 'write-failed' until the journal is reopened from what the store really holds.
 * @param {{ store: any, hash: (t: string) => string, key?: string }} deps
 */
export async function openStoredJournal({ store, hash, key = JOURNAL_KEY }) {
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
  return { journal, flush: async () => { await queue; if (failure) throw new RunRecordError('write-failed', String(failure.reason || failure)); }, failed: () => failure };
}

/** @param {{ store: any, hash: (t: string) => string, journal: any, capBytes?: number }} deps */
export function openArtifacts({ store, hash, journal, capBytes = 5_000_000 }) {
  const size = (/** @type {string} */ t) => new TextEncoder().encode(t).length;
  const readIndex = async () => { const r = await store.get(ARTIFACT_INDEX_KEY); try { return r ? JSON.parse(r) : {}; } catch { throw new RunRecordError('index-unreadable'); } };
  return {
    /** Store text under its sha256. Same bytes, same name, one copy. @param {string} text @param {{ pin?: boolean }} [opts] */
    async put(text, opts = {}) {
      if (typeof text !== 'string') throw new RunRecordError('text-only');
      const sha = hash(text); const bytes = size(text);
      if (bytes > capBytes) throw new RunRecordError('over-cap', `${bytes} > ${capBytes}`);
      const index = await readIndex();
      if (!index[sha]) {
        await store.set(ARTIFACT_PREFIX + sha, text);
        // read back: a write that did not land is a refusal here, not a manifest that names a missing artifact later
        if ((await store.get(ARTIFACT_PREFIX + sha)) !== text) throw new RunRecordError('write-not-verified', sha);
        index[sha] = { bytes, n: Object.keys(index).length ? Math.max(...Object.values(index).map((e) => e.n)) + 1 : 1, pinned: !!opts.pin };
      } else if (opts.pin) index[sha].pinned = true;
      // evict oldest unpinned until under the cap; every eviction is journalled before the bytes go
      let total = Object.values(index).reduce((a, e) => a + e.bytes, 0);
      const order = Object.entries(index).filter(([s, e]) => !e.pinned && s !== sha).sort((a, b) => a[1].n - b[1].n);
      for (const [s, e] of order) {
        if (total <= capBytes) break;
        journal.append('artifact-evicted', { sha256: s, bytes: e.bytes });
        await store.remove(ARTIFACT_PREFIX + s); delete index[s]; total -= e.bytes;
      }
      if (total > capBytes) throw new RunRecordError('pinned-over-cap');
      await store.set(ARTIFACT_INDEX_KEY, JSON.stringify(index));
      return sha;
    },
    /** @param {string} sha @returns {Promise<string|null>} null when absent; throws when the bytes no longer match their name */
    async get(sha) {
      const t = await store.get(ARTIFACT_PREFIX + sha);
      if (t === null) return null;
      if (hash(t) !== sha) throw new RunRecordError('artifact-altered', sha);
      return t;
    },
    list: async () => Object.keys(await readIndex()),
  };
}

/** @param {{ store: any, hash: (t: string) => string, journal: any, artifacts: any }} deps */
export function openManifests({ store, hash, journal }) {
  /** @param {any} m */
  const body = (m) => JSON.stringify({ seq: m.seq, headHash: m.headHash, artifacts: m.artifacts, schemaVersion: m.schemaVersion, n: m.n });
  return {
    /** Name the journal sequence AND head hash, the artifacts the run needs, and the schema version.
     *  @param {{ artifacts?: string[], schemaVersion: number }} spec */
    async write({ artifacts = [], schemaVersion }) {
      const recs = journal.records();
      if (!recs.length) throw new RunRecordError('empty-journal');
      const head = recs[recs.length - 1];
      const n = (await store.keys()).filter((k) => k.startsWith(MANIFEST_PREFIX)).length + 1;
      const m = { seq: head.seq, headHash: head.hash, artifacts: [...artifacts].sort(), schemaVersion, n };
      const full = { ...m, hash: hash(body(m)) };
      await store.set(MANIFEST_PREFIX + n, JSON.stringify(full));
      return full;
    },
    /** Compare a stored manifest with the journal and the artifacts as they are now. Never throws on a bad manifest.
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
      const evicted = new Set(ver.records.filter((r) => r.type === 'artifact-evicted').map((r) => r.data.sha256));
      /** @type {Record<string,string>} */ const status = {};
      for (const sha of m.artifacts || []) {
        try { status[sha] = (await arts.get(sha)) !== null ? 'present' : evicted.has(sha) ? 'evicted' : 'missing'; }
        catch { status[sha] = 'altered'; }
        if (status[sha] === 'missing' || status[sha] === 'altered') problems.push(`artifact-${status[sha]}`);
      }
      return { ok: problems.length === 0, problems, artifacts: status, evictedNote: Object.values(status).includes('evicted') };
    },
  };
}
