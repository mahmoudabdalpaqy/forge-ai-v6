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
export const NOT_CAPTURED_REASONS = Object.freeze(['file-too-large', 'snapshot-cap', 'quota', 'write-failed']);
export const REFUSED = Object.freeze(['changed', 'deleted', 'not-captured', 'in-flight', 'no-boundary', 'boundary-missing', 'no-snapshot', 'no-conversation']);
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
  // An operation that spans several adapter calls takes a hold first when the adapter offers one (the step switch does): the switch then
  // waits for it to finish before it moves the store, or refuses it BEFORE it writes anything. It is never cut in half.
  /** @type {<T>(fn: () => Promise<T>) => Promise<T>} */
  const held = async (fn) => {
    const release = typeof db.hold === 'function' ? db.hold() : null;
    try { return await fn(); } finally { if (release) release(); }
  };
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

  /**
   * Delete every blob no surviving snapshot references, and report the store's real size. Every path that removes a snapshot
   * goes through this: a copy's blobs are only garbage once the copy is gone, and a blob that no snapshot names is invisible to
   * the total, so nothing would ever count it again or delete it.
   */
  async function collect() {
    const keep = await referenced();
    for (const blob of (await db.all('blobs')) || []) {
      if (keep.has(blob.id)) continue;
      await db.del('blobs', blob.id);
    }
    return { total: await totalOf() };
  }

  /** Drop the oldest snapshots until the store fits, and say which went. */
  async function evict() {
    const dropped = [];
    let total = await totalOf();
    while (total > limits.totalBytes) {
      const all = (await db.all('snapshots')) || [];
      if (!all.length) break;
      const oldest = all.sort((a, b) => (a.order || 0) - (b.order || 0))[0];
      await db.del('snapshots', oldest.id);
      const left = await collect();
      dropped.push({ id: oldest.id, reason: 'total-cap' });
      total = left.total;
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

  /** How many restores of this step the journal has recorded. The undo slot of a restore is named after this count. */
  async function restoresOf(stepId) {
    const journal = (await db.all('journal')) || [];
    return journal.filter((x) => x && x.stepId === stepId).length;
  }

  /**
   * Which snapshot a restore request means. A step is restored from its own copy. A step's undo (`before-restore:<stepId>`) means
   * the LATEST restore of that step, so undoing walks back one restore at a time; a copy stored under the bare name, from before
   * slots existed, is the last resort.
   */
  async function resolveTarget(stepId) {
    const direct = await db.get('snapshots', stepId);
    const prefix = 'before-restore:';
    if (typeof stepId !== 'string' || !stepId.startsWith(prefix)) return direct ? { snapshot: direct, slot: false } : null;
    const base = stepId.slice(prefix.length);
    const all = (await db.all('snapshots')) || [];
    const slots = [];
    for (const snap of all) {
      const id = typeof snap.stepId === 'string' ? snap.stepId : '';
      if (!id.startsWith(`${prefix}${base}:`)) continue;
      const rest = id.slice(prefix.length + base.length + 1);
      if (!/^[0-9]+$/.test(rest)) continue;
      slots.push({ snapshot: snap, n: Number(rest) });
    }
    if (slots.length) {
      slots.sort((a, b) => a.n - b.n);
      return { snapshot: slots[slots.length - 1].snapshot, slot: true };
    }
    // The bare name of an old copy, and a slot named exactly by its id, are both undo copies: restoring either consumes it.
    return direct ? { snapshot: direct, slot: true } : null;
  }

  /** @type {any} */ const inner = {};
  const api = {
    limits,

    /**
     * Take the copy that a step's restore will come back to. Call it BEFORE the step writes.
     * `kind` marks the copy a restore takes to undo itself (`'before-restore'`); `conversation.messages` carries the messages
     * that restore removed, each with the position it held, so undoing it can put them back.
     * @param {{stepId: string, files: Record<string, string>, kind?: string, boundary?: {messageId?: string|null}, conversation?: {messages: Array<{at: number, afterId?: string|null, message: any}>}|null}} req
     */
    async capture(req) {
      const r = /** @type {any} */ (req || {});
      if (typeof r.stepId !== 'string' || !r.stepId) throw err('E_STEP_ID', 'snapshots: a step id is required');
      if (!r.files || typeof r.files !== 'object') throw err('E_FILES', 'snapshots: the project files are required');
      inflight.set(true);
      try {
      const m = await meta();
      // The highest order any row already carries counts too: usage is written last, so a crash can leave a row ahead of it.
      const held = (await db.all('snapshots')) || [];
      const order = Math.max(m.order || 0, ...held.map((x) => (x && Number.isInteger(x.order) ? x.order : 0))) + 1;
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
        } catch (e) {
          // A write refused because the store is sealed is not a full quota: say nothing false about why, and stop (the caller tells the person).
          const code = e && /** @type {any} */ (e).code;
          if (code === 'sealed' || code === 'moved' || code === 'moving' || code === 'no-store') throw e;
          // A refused write is recorded, never thrown: the capture keeps what it wrote and says what it lost. It says 'quota' only when
          // the browser said so; any other failure is 'write-failed', never a quota it did not report.
          const full = e && (/** @type {any} */ (e).name === 'QuotaExceededError' || code === 22 || code === 'quota' || code === 'QuotaExceededError');
          quotaHit = true;
          entries.push({ path, sha256: null, bytes, status: 'not-captured', reason: full ? 'quota' : 'write-failed' });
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
        created: null,
        kind: typeof r.kind === 'string' && r.kind ? r.kind : 'step',
        boundary: r.boundary && typeof r.boundary === 'object' ? { messageId: r.boundary.messageId ?? null } : null,
        // The messages a restore removed, in place, so undoing it can put them back where they were. Null on a step's own copy.
        conversation: r.conversation && Array.isArray(r.conversation.messages)
          ? { messages: r.conversation.messages.map((m) => ({ at: Number.isInteger(m && m.at) ? m.at : 0, afterId: typeof (m && m.afterId) === 'string' ? m.afterId : null, message: (m && m.message) || null })) }
          : null,
        status: incomplete ? 'incomplete' : 'complete',
      };
      await db.put('snapshots', snapshot);
      const after = await evict();
      await saveMeta({ bytes: after.total, order });
      return Object.freeze({
        id: snapshot.id,
        stepId: snapshot.stepId,
        at,
        status: snapshot.status,
        entries: Object.freeze(entries.map((e) => Object.freeze({ ...e }))),
        totalBytes: snapshotBytes,
        dropped: Object.freeze(dropped.concat(after.dropped)),
      });
      } finally {
        // The flag is borrowed for the length of this capture and given back even when a write throws: a capture that failed
        // must not leave every later restore refused as "in flight".
        inflight.set(false);
      }
    },

    /** What the step actually did, so a restore can tell the step's own change from a later one. */
    async recordStep(req) {
      const r = /** @type {any} */ (req || {});
      const snapshot = await db.get('snapshots', r.stepId);
      if (!snapshot) throw err('E_NO_SNAPSHOT', `snapshots: no snapshot for ${r.stepId}`);
      const written = Array.isArray(r.written) ? r.written : [];
      const deleted = Array.isArray(r.deleted) ? r.deleted : [];
      const created = Array.isArray(r.created) ? r.created : [];
      // A declared creation needs its written hash as well: without it a restore could not tell the step's file from the user's
      // later edit, and would have to guess whether deleting it is undoing the step or destroying their work.
      const writtenPaths = new Set(written.map((w) => String(w && w.path ? w.path : w)));
      for (const c of created) {
        if (!writtenPaths.has(String(c))) throw err('E_NO_HASH', `snapshots: a created path needs the content it was created with (${String(c)})`);
      }
      const writtenEntries = written.map((w) => {
        const path = String(w && w.path ? w.path : w);
        const sha = typeof w === 'object' && w ? (typeof w.content === 'string' ? hash(w.content) : w.sha256) : null;
        // Without the hash of what the step wrote, a restore could never tell the step's own change from the user's later edit,
        // and would refuse the file as "changed" forever. Refuse the record instead, and say which path.
        if (typeof sha !== 'string' || !sha) throw err('E_NO_HASH', `snapshots: recordStep needs the content of every written path (${path})`);
        return { path, sha256: sha };
      });
      const next = {
        ...snapshot,
        written: writtenEntries,
        deleted: deleted.map((d) => String(d)),
        created: created.map((c) => String(c)),
      };
      await db.put('snapshots', next);
      return Object.freeze({ stepId: next.stepId, written: Object.freeze(next.written.map((w) => w.path)), deleted: Object.freeze([...next.deleted]), created: Object.freeze([...next.created]) });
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
     * Restore one step. `files` is the live project map, `conversation` is `{hist, snaps}` - V5's own arrays. Nothing is
     * mutated until the state being replaced has been captured, so a restore is always undoable: each restore writes its own
     * copy as `before-restore:<stepId>:<n>`, and restoring `before-restore:<stepId>` undoes the latest one.
     * @param {{stepId: string, scope: string, files?: Record<string, string>, conversation?: {hist: any[], snaps: any[]}}} req
     */
    async restore(req) {
      const r = /** @type {any} */ (req || {});
      const refuseAll = (why) => Object.freeze({ ok: false, scope: r.scope, restored: Object.freeze([]), removed: Object.freeze([]), refused: Object.freeze([{ path: null, why }]), dropped: null, returned: null });
      if (!SCOPES.includes(r.scope)) throw err('E_SCOPE', `snapshots: ${JSON.stringify(r.scope)} is not a scope`);
      if (inflight.get()) return refuseAll('in-flight');
      const target = await resolveTarget(r.stepId);
      const snapshot = target ? target.snapshot : null;
      if (!snapshot) return refuseAll('no-snapshot');

      // ---- the conversation plan is checked FIRST: if it cannot be restored consistently, nothing is restored at all.
      let conversationPlan = null;
      if (r.scope === 'conversation' || r.scope === 'both') {
        const conv = r.conversation;
        if (!conv || !Array.isArray(conv.hist) || !Array.isArray(conv.snaps)) return refuseAll('no-boundary');
        // A copy taken to undo a conversation restore must hold the messages it removed: without them it cannot undo anything,
        // and returning success would be a lie about a transcript that never comes back.
        const held = snapshot.conversation && Array.isArray(snapshot.conversation.messages) ? snapshot.conversation.messages : null;
        // Only a copy taken to undo a restore can undo a conversation, and only if it holds the messages that restore removed.
        // A copy made before this rule existed carries no `kind`, so the name it was stored under is the other half of the test.
        const undoCopy = snapshot.kind === 'before-restore' || String(snapshot.stepId || '').startsWith('before-restore:');
        if (undoCopy && !held) return refuseAll('no-conversation');
        const boundaryId = snapshot.boundary && snapshot.boundary.messageId;
        if (!boundaryId) return refuseAll('no-boundary');
        const cut = conv.hist.findIndex((m) => m && m.id === boundaryId);
        if (cut < 0) return refuseAll('boundary-missing');
        const after = conv.hist.slice(cut + 1);
        // The user's own messages survive the cut; the step's model output does not - and every message dropped is recorded with
        // the position it held, so this restore can itself be undone.
        const keep = after.filter((m) => m && m.role === 'user');
        // Each dropped message is recorded with the position it held AND the message it followed: the position is only true of
        // this transcript, while the neighbour is what still means something after the transcript has moved on.
        const drop = after
          .map((m, k) => ({ at: cut + 1 + k, afterId: (conv.hist[cut + k] && conv.hist[cut + k].id) || null, message: m }))
          .filter((x) => !(x.message && x.message.role === 'user'));
        const next = conv.hist.slice(0, cut + 1).concat(keep);
        // Messages this copy holds go back where they were, in order, and only if they are not already there. A message goes
        // straight after the one it followed; the recorded position is the fallback for when that neighbour is gone, because a
        // position counted in an older transcript can point between two messages that have since moved apart.
        const returned = [];
        for (const entry of held || []) {
          const message = entry && entry.message;
          if (!message || !message.id) continue;
          if (next.some((m) => m && m.id === message.id)) continue;
          const anchorId = entry.afterId || null;
          const anchor = anchorId ? next.findIndex((m) => m && m.id === anchorId) : -1;
          const at = anchor >= 0
            ? anchor + 1
            : Math.max(0, Math.min(Number.isInteger(entry.at) ? entry.at : next.length, next.length));
          next.splice(at, 0, message);
          returned.push(message.id);
        }
        conversationPlan = { hist: next, drop: drop.map((x) => x.message), dropAt: drop, returned };
      }

      // A step whose own writes were never recorded cannot be restored honestly: without them there is no way to tell the
      // step's change from a later edit by the user, so nothing is known about which paths this step is responsible for.
      // Reporting "nothing changed" for such a step would be a lie about a step that did change the project.
      const recorded = Array.isArray(snapshot.written) || Array.isArray(snapshot.deleted) || Array.isArray(snapshot.created);
      if (!recorded && (r.scope === 'files' || r.scope === 'both')) return refuseAll('not-recorded');
      // ---- the files plan: computed, not applied. Every path is decided before a single byte of the project changes.
      const files = r.files;
      const actions = []; // {path, content} - content null means "remove it"
      const refused = [];
      if (r.scope === 'files' || r.scope === 'both') {
        if (!files || typeof files !== 'object') return refuseAll('no-snapshot');
        const writtenMap = new Map(((snapshot.written) || []).map((w) => [w.path, w.sha256]));
        const deletedSet = new Set(snapshot.deleted || []);
        const createdSet = new Set(snapshot.created || []);
        // A file the step CREATED is removed by a restore: undoing a creation is deleting the file - but only while it is still
        // exactly what the step created. A file the user edited after the step is their work, and it is refused, not deleted.
        for (const path of createdSet) {
          if (!Object.prototype.hasOwnProperty.call(files, path)) continue;
          const currentSha = hash(typeof files[path] === 'string' ? files[path] : String(files[path] ?? ''));
          const stepWrote = writtenMap.get(path);
          if (stepWrote && currentSha === stepWrote) actions.push({ path, content: null });
          else refused.push({ path, why: 'changed' });
        }
        const targets = [...new Set([...writtenMap.keys(), ...deletedSet])].sort();
        for (const path of targets) {
          if (createdSet.has(path)) continue;
          const entry = (snapshot.entries || []).find((e) => e.path === path);
          const present = Object.prototype.hasOwnProperty.call(files, path);
          const currentSha = present ? hash(typeof files[path] === 'string' ? files[path] : String(files[path] ?? '')) : null;
          // A path the step wrote that the copy never held: the step created it. Left alone, and said plainly - not reported as
          // an incomplete copy, which would point at the wrong problem.
          if (!entry) { refused.push({ path, why: 'created' }); continue; }
          if (entry.status !== 'captured') { refused.push({ path, why: 'not-captured' }); continue; }
          if (!present) {
            // A file the step deleted IS recreated; a file the user deleted afterwards is not brought back.
            if (!deletedSet.has(path)) { refused.push({ path, why: 'deleted' }); continue; }
            const blob = await db.get('blobs', entry.sha256);
            if (!blob) { refused.push({ path, why: 'not-captured' }); continue; }
            actions.push({ path, content: blob.text });
            continue;
          }
          if (currentSha === entry.sha256) continue; // already where the copy is
          const stepWrote = writtenMap.get(path);
          // Restore only what the step itself left behind. Anything else on disk now - the user's edit of a file the step wrote,
          // or a file the step deleted that the user then re-created with their own content - is a later change: refused.
          if (!stepWrote || currentSha !== stepWrote) { refused.push({ path, why: 'changed' }); continue; }
          const blob = await db.get('blobs', entry.sha256);
          if (!blob) { refused.push({ path, why: 'not-captured' }); continue; }
          actions.push({ path, content: blob.text });
        }
        // Every other path the copy holds that is gone now: not brought back, and reported rather than left to wonder about.
        for (const entry of snapshot.entries || []) {
          if (targets.includes(entry.path) || createdSet.has(entry.path)) continue;
          if (Object.prototype.hasOwnProperty.call(files, entry.path)) continue;
          refused.push({ path: entry.path, why: 'deleted' });
        }
      }

      // ---- capture the state this restore is about to replace, BEFORE anything is mutated, and record the restore itself as
      // a step, so restoring `before-restore:<stepId>` puts the replaced state back exactly. Every restore of a step gets its
      // own slot: a copy's positions and neighbours only mean something inside the one transcript state they were taken from,
      // and merging two of them is what made the order impossible to reconstruct.
      const slotNumber = (await restoresOf(r.stepId)) + 1;
      const beforeId = `before-restore:${r.stepId}:${slotNumber}`;
      const beforeFiles = {};
      for (const key of Object.keys(files || {})) beforeFiles[key] = files[key];
      await inner.capture({
        stepId: beforeId,
        kind: 'before-restore',
        files: beforeFiles,
        boundary: snapshot.boundary,
        conversation: conversationPlan ? { messages: conversationPlan.dropAt } : null,
      });
      const writtenForBefore = [];
      const deletedForBefore = [];
      const createdForBefore = [];
      for (const a of actions) {
        const had = Object.prototype.hasOwnProperty.call(beforeFiles, a.path);
        if (a.content === null) {
          // The restore removes a file the step created: undoing that puts the file back.
          writtenForBefore.push({ path: a.path, content: beforeFiles[a.path] });
          deletedForBefore.push(a.path);
        } else if (!had) {
          // The restore recreates a file: undoing that removes it again. Its content is recorded too, so the undo can prove the
          // file is still what the restore created before it deletes it.
          createdForBefore.push(a.path);
          writtenForBefore.push({ path: a.path, content: a.content });
        } else {
          // The restore writes a value: undoing that puts the value the restore left behind back.
          writtenForBefore.push({ path: a.path, content: a.content });
        }
      }
      await inner.recordStep({ stepId: beforeId, written: writtenForBefore, deleted: deletedForBefore, created: createdForBefore });

      // ---- apply
      const restored = [];
      const removed = [];
      for (const a of actions) {
        if (a.content === null) { delete files[a.path]; removed.push(a.path); } else { files[a.path] = a.content; restored.push(a.path); }
      }
      let dropped = null;
      let returned = null;
      if (conversationPlan && r.conversation) {
        const hist = r.conversation.hist;
        const snaps = r.conversation.snaps;
        hist.splice(0, hist.length, ...conversationPlan.hist);
        // V5's own undo stack is brought along in the same action: the two arrays are V5's, and a restore that leaves them
        // describing different states is the bug this check exists for.
        snaps.push(JSON.parse(JSON.stringify(conversationPlan.hist)));
        dropped = Object.freeze({ count: conversationPlan.drop.length, ids: Object.freeze(conversationPlan.drop.map((m) => (m && m.id) || null)) });
        returned = Object.freeze({ count: conversationPlan.returned.length, ids: Object.freeze([...conversationPlan.returned]) });
      }

      const record = { id: `${r.stepId}:${now()}`, stepId: r.stepId, at: now(), scope: r.scope, restored: [...restored], removed: [...removed], refused: refused.map((x) => ({ ...x })), dropped, returned, before: beforeId };
      await db.put('journal', record);
      // The slot this undo consumed is spent: the next undo of the same step walks back to the restore before it, rather than
      // replaying one whose messages are already back. Its blobs go with it, and the counter is rewritten from what is left.
      if (target.slot) {
        await db.del('snapshots', snapshot.id);
        const left = await collect();
        await saveMeta({ bytes: left.total, order: (await meta()).order || 0 });
      }
      return Object.freeze({ ok: true, scope: r.scope, restored: Object.freeze([...restored]), removed: Object.freeze([...removed]), refused: Object.freeze(refused.map((x) => Object.freeze({ ...x }))), dropped, returned, before: beforeId });
    },
  };
  // The unwrapped capture and recordStep stay reachable to restore (it already holds); every public call takes its own hold.
  for (const name of ['capture', 'recordStep', 'restore']) {
    const fn = api[name]; inner[name] = fn;
    api[name] = (req) => held(() => fn.call(api, req));
  }
  return Object.freeze(api);
}
