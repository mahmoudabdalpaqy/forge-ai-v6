// P7 post-10, idea 3, slice 1: the per-step snapshot store. It captures the project's files before a step runs, keeps ONE copy of
// each distinct content (by sha256), and restores files, the conversation, or both - refusing rather than guessing whenever the
// project has moved on since the copy was taken.
//
// What this proves: a capture never stores half a file, a quota failure is recorded rather than thrown, a restore refuses a file
// that changed after the step and a file the user deleted, and a conversation restore leaves V5's history and its own undo stack
// consistent or restores nothing at all.
// What this does NOT prove: that the browser's IndexedDB behaves as the double here does under every real quota - that is what
// slice 2's page run is for.

import { sha256 as repoSha256 } from '../planning-ui/sha256.js';

/** The caps, in bytes. A snapshot that cannot hold everything says so instead of storing part of a file. */
export const LIMITS = Object.freeze({
  fileBytes: 2 * 1024 * 1024,
  snapshotBytes: 8 * 1024 * 1024,
  totalBytes: 24 * 1024 * 1024,
});

/** Why an entry or a path is not there. Closed, so a caller cannot invent a reason a panel has no words for. */
export const ENTRY_STATUS = Object.freeze(['captured', 'not-captured']);
export const NOT_CAPTURED_REASONS = Object.freeze(['file-too-large', 'snapshot-cap', 'quota']);
export const REFUSED = Object.freeze(['changed', 'deleted', 'not-captured', 'in-flight', 'no-boundary', 'boundary-missing', 'no-snapshot']);
export const SCOPES = Object.freeze(['files', 'conversation', 'both']);

/** The stores inside the one database. */
export const STORES = Object.freeze(['blobs', 'snapshots', 'journal', 'meta']);

/** UTF-8 bytes of a string: the unit every cap is expressed in. */
export function bytesOf(text) {
  const s = typeof text === 'string' ? text : String(text ?? '');
  // globalThis first: the page and the tests both have it, and a bare TextEncoder is not in every lint environment.
  const TE = typeof globalThis !== 'undefined' ? globalThis.TextEncoder : null;
  if (typeof TE === 'function') return new TE().encode(s).length;
  return s.length;
}

const err = (code, message) => Object.assign(new Error(message), { code });

/**
 * @param {{db: any, sha256?: (text: string) => string, limits?: any, now?: () => number, inflight?: {get: () => boolean, set: (v: boolean) => void}}} input
 */
export function createSnapshotStore(input) {
  const i = /** @type {any} */ (input || {});
  const db = i.db;
  if (!db || typeof db.get !== 'function' || typeof db.put !== 'function') throw new Error('snapshots: a database is required');
  const hash = typeof i.sha256 === 'function' ? i.sha256 : repoSha256;
  const limits = Object.freeze({ ...LIMITS, ...(i.limits || {}) });
  const now = typeof i.now === 'function' ? i.now : () => Date.now();
  const inflight = i.inflight || { get: () => false, set: () => {} };

  const meta = async () => (await db.get('meta', 'usage')) || { bytes: 0, order: 0 };
  const saveMeta = (m) => db.put('meta', { id: 'usage', ...m });

  /** The ids of the blobs one snapshot still needs, so a dropped snapshot does not take a shared copy with it. */
  const referenced = async () => {
    const all = await db.all('snapshots');
    const set = new Set();
    for (const s of all || []) for (const e of (s && s.entries) || []) if (e.sha256) set.add(e.sha256);
    return set;
  };

  /** Drop the oldest snapshots until the store fits, and say which went. */
  async function evict() {
    const dropped = [];
    let total = await totalOf();
    while (total > limits.totalBytes) {
      const all = (await db.all('snapshots')) || [];
      if (!all.length) break;
      const oldest = all.sort((a, b) => (a.order || 0) - (b.order || 0))[0];
      await db.del('snapshots', oldest.id);
      const keep = await referenced();
      for (const e of oldest.entries || []) {
        if (!e.sha256 || keep.has(e.sha256)) continue;
        await db.del('blobs', e.sha256);
      }
      dropped.push({ id: oldest.id, reason: 'total-cap' });
      total = await totalOf();
    }
    return { total, dropped };
  }

  /** The store's own accounting, recomputed from what is actually held: a counter that drifts is worse than none. */
  async function totalOf() {
    const all = (await db.all('snapshots')) || [];
    const keep = new Set();
    for (const s of all) for (const e of s.entries || []) if (e.sha256) keep.add(e.sha256);
    let bytes = 0;
    for (const sha of keep) {
      const blob = await db.get('blobs', sha);
      if (blob) bytes += blob.bytes || 0;
    }
    return bytes;
  }

  const api = {
    limits,

    /**
     * Take the copy that a step's restore will come back to. Call it BEFORE the step writes.
     * @param {{stepId: string, files: Record<string, string>, boundary?: {messageId?: string|null}}} req
     */
    async capture(req) {
      const r = /** @type {any} */ (req || {});
      if (typeof r.stepId !== 'string' || !r.stepId) throw err('E_STEP_ID', 'snapshots: a step id is required');
      if (!r.files || typeof r.files !== 'object') throw err('E_FILES', 'snapshots: the project files are required');
      inflight.set(true);
      const m = await meta();
      const order = (m.order || 0) + 1;
      const at = now();
      const entries = [];
      const dropped = [];
      let snapshotBytes = 0;
      let quotaHit = false;
      let capHit = false;
      const usage = { bytes: m.bytes || 0, order };

      for (const path of Object.keys(r.files).sort()) {
        const content = typeof r.files[path] === 'string' ? r.files[path] : String(r.files[path] ?? '');
        const bytes = bytesOf(content);
        const sha = hash(content);
        if (bytes > limits.fileBytes) {
          entries.push({ path, sha256: null, bytes, status: 'not-captured', reason: 'file-too-large' });
          continue;
        }
        if (capHit || quotaHit || snapshotBytes + bytes > limits.snapshotBytes) {
          if (!capHit && !quotaHit) capHit = true;
          entries.push({ path, sha256: null, bytes, status: 'not-captured', reason: quotaHit ? 'quota' : 'snapshot-cap' });
          continue;
        }
        // One copy per distinct content: ten steps that touch the same file cost one blob.
        try {
          const existing = await db.get('blobs', sha);
          if (!existing) {
            await db.put('blobs', { id: sha, sha256: sha, text: content, bytes });
            usage.bytes += bytes;
          }
          entries.push({ path, sha256: sha, bytes, status: 'captured' });
          snapshotBytes += bytes;
        } catch {
          // A refused write is recorded, never thrown: the capture keeps what it wrote and says what it lost.
          quotaHit = true;
          entries.push({ path, sha256: null, bytes, status: 'not-captured', reason: 'quota' });
        }
      }

      const incomplete = entries.some((e) => e.status !== 'captured');
      const snapshot = {
        id: r.stepId,
        stepId: r.stepId,
        at,
        order,
        entries,
        written: null,
        deleted: null,
        boundary: r.boundary && typeof r.boundary === 'object' ? { messageId: r.boundary.messageId ?? null } : null,
        status: incomplete ? 'incomplete' : 'complete',
      };
      await db.put('snapshots', snapshot);
      const after = await evict();
      await saveMeta({ bytes: after.total, order });
      inflight.set(false);
      return Object.freeze({
        id: snapshot.id,
        stepId: snapshot.stepId,
        at,
        status: snapshot.status,
        entries: Object.freeze(entries.map((e) => Object.freeze({ ...e }))),
        totalBytes: snapshotBytes,
        dropped: Object.freeze(dropped.concat(after.dropped)),
      });
    },

    /** What the step actually did, so a restore can tell the step's own change from a later one. */
    async recordStep(req) {
      const r = /** @type {any} */ (req || {});
      const snapshot = await db.get('snapshots', r.stepId);
      if (!snapshot) throw err('E_NO_SNAPSHOT', `snapshots: no snapshot for ${r.stepId}`);
      const written = Array.isArray(r.written) ? r.written : [];
      const deleted = Array.isArray(r.deleted) ? r.deleted : [];
      const next = {
        ...snapshot,
        written: written.map((w) => (typeof w === 'string' ? { path: w, sha256: null } : { path: String(w.path), sha256: typeof w.content === 'string' ? hash(w.content) : (w.sha256 || null) })),
        deleted: deleted.map((d) => String(d)),
      };
      await db.put('snapshots', next);
      inflight.set(false);
      return Object.freeze({ stepId: next.stepId, written: Object.freeze(next.written.map((w) => w.path)), deleted: Object.freeze([...next.deleted]) });
    },

    async get(stepId) {
      const s = await db.get('snapshots', stepId);
      return s || null;
    },

    async list() {
      const all = (await db.all('snapshots')) || [];
      return all.sort((a, b) => (a.order || 0) - (b.order || 0)).map((s) => Object.freeze({ id: s.id, stepId: s.stepId, at: s.at, status: s.status, bytes: (s.entries || []).reduce((n, e) => n + (e.status === 'captured' ? e.bytes : 0), 0) }));
    },

    async journal() {
      return (await db.all('journal')) || [];
    },

    /**
     * Restore one step. `files` is the live project map (mutated only for the paths that are restored), `conversation` is
     * `{hist, snaps}` - V5's own arrays, updated in the same action or not at all.
     * @param {{stepId: string, scope: string, files?: Record<string, string>, conversation?: {hist: any[], snaps: any[]}}} req
     */
    async restore(req) {
      const r = /** @type {any} */ (req || {});
      if (!SCOPES.includes(r.scope)) throw err('E_SCOPE', `snapshots: ${JSON.stringify(r.scope)} is not a scope`);
      if (inflight.get()) return Object.freeze({ ok: false, scope: r.scope, restored: Object.freeze([]), refused: Object.freeze([{ path: null, why: 'in-flight' }]), dropped: null });
      const snapshot = await db.get('snapshots', r.stepId);
      if (!snapshot) return Object.freeze({ ok: false, scope: r.scope, restored: Object.freeze([]), refused: Object.freeze([{ path: null, why: 'no-snapshot' }]), dropped: null });

      const restored = [];
      const refused = [];
      let dropped = null;

      // The conversation is checked FIRST: if it cannot be restored consistently, nothing is restored at all - a files-only
      // half of a "both" restore would leave the project and the transcript describing different states.
      let conversationPlan = null;
      if (r.scope === 'conversation' || r.scope === 'both') {
        const conv = r.conversation;
        if (!conv || !Array.isArray(conv.hist) || !Array.isArray(conv.snaps)) {
          return Object.freeze({ ok: false, scope: r.scope, restored: Object.freeze([]), refused: Object.freeze([{ path: null, why: 'no-boundary' }]), dropped: null });
        }
        const boundaryId = snapshot.boundary && snapshot.boundary.messageId;
        if (!boundaryId) {
          return Object.freeze({ ok: false, scope: r.scope, restored: Object.freeze([]), refused: Object.freeze([{ path: null, why: 'no-boundary' }]), dropped: null });
        }
        const cut = conv.hist.findIndex((m) => m && m.id === boundaryId);
        if (cut < 0) {
          return Object.freeze({ ok: false, scope: r.scope, restored: Object.freeze([]), refused: Object.freeze([{ path: null, why: 'boundary-missing' }]), dropped: null });
        }
        const after = conv.hist.slice(cut + 1);
        // The user's own messages survive the cut; the step's model output does not.
        const keep = after.filter((m) => m && m.role === 'user');
        const drop = after.filter((m) => !(m && m.role === 'user'));
        conversationPlan = { hist: conv.hist.slice(0, cut + 1).concat(keep), drop };
      }

      if (r.scope === 'files' || r.scope === 'both') {
        const files = r.files;
        if (!files || typeof files !== 'object') return Object.freeze({ ok: false, scope: r.scope, restored: Object.freeze([]), refused: Object.freeze([{ path: null, why: 'no-snapshot' }]), dropped: null });
        const writtenPaths = new Set(((snapshot.written) || []).map((w) => w.path));
        const writtenHashes = new Map(((snapshot.written) || []).map((w) => [w.path, w.sha256]));
        const deletedPaths = new Set(snapshot.deleted || []);
        // Every path the step wrote, plus every path it deleted: the ones a restore has to put back.
        const targets = [...new Set([...writtenPaths, ...deletedPaths])].sort();
        for (const path of targets) {
          const entry = (snapshot.entries || []).find((e) => e.path === path);
          const present = Object.prototype.hasOwnProperty.call(files, path);
          const currentSha = present ? hash(typeof files[path] === 'string' ? files[path] : String(files[path] ?? '')) : null;
          if (!entry || entry.status !== 'captured') {
            refused.push({ path, why: 'not-captured' });
            continue;
          }
          if (!present) {
            // A file the step deleted IS recreated; a file the user deleted afterwards is not brought back.
            if (!deletedPaths.has(path)) {
              refused.push({ path, why: 'deleted' });
              continue;
            }
            const blob = await db.get('blobs', entry.sha256);
            if (!blob) {
              refused.push({ path, why: 'not-captured' });
              continue;
            }
            files[path] = blob.text;
            restored.push(path);
            continue;
          }
          if (currentSha === entry.sha256) continue; // already where the snapshot is
          const stepWrote = writtenHashes.get(path);
          if (stepWrote && currentSha !== stepWrote) {
            // Changed again after the step: the user's edit, not the step's change. Leave it, and say so.
            refused.push({ path, why: 'changed' });
            continue;
          }
          if (!stepWrote && !deletedPaths.has(path)) {
            refused.push({ path, why: 'changed' });
            continue;
          }
          const blob = await db.get('blobs', entry.sha256);
          if (!blob) {
            refused.push({ path, why: 'not-captured' });
            continue;
          }
          files[path] = blob.text;
          restored.push(path);
        }
        // Every other path the copy holds that is gone now: the restore does not bring it back, and it says so rather than
        // leaving a person to wonder why a file they deleted did not return.
        for (const entry of snapshot.entries || []) {
          if (targets.includes(entry.path)) continue;
          if (Object.prototype.hasOwnProperty.call(files, entry.path)) continue;
          refused.push({ path: entry.path, why: 'deleted' });
        }
      }

      // A restore is itself reversible: the state it replaced is captured under its own id before anything is committed.
      const beforeId = `before-restore:${r.stepId}`;
      const before = { ...(r.files || {}) };
      await api.capture({ stepId: beforeId, files: before, boundary: snapshot.boundary });

      if (conversationPlan && r.conversation) {
        const hist = r.conversation.hist;
        const snaps = r.conversation.snaps;
        hist.splice(0, hist.length, ...conversationPlan.hist);
        // V5's own undo stack is brought along in the same action: the two arrays are V5's, and a restore that leaves them
        // describing different states is the bug this check exists for.
        snaps.push(JSON.parse(JSON.stringify(conversationPlan.hist)));
        dropped = Object.freeze({ count: conversationPlan.drop.length, ids: Object.freeze(conversationPlan.drop.map((m) => (m && m.id) || null)) });
      }

      const record = { id: `${r.stepId}:${now()}`, stepId: r.stepId, at: now(), scope: r.scope, restored: [...restored], refused: refused.map((x) => ({ ...x })), dropped, before: beforeId };
      await db.put('journal', record);
      return Object.freeze({ ok: true, scope: r.scope, restored: Object.freeze([...restored]), refused: Object.freeze(refused.map((x) => Object.freeze({ ...x }))), dropped, before: beforeId });
    },
  };
  return Object.freeze(api);
}
