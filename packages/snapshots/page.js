// P7 post-10, idea 3, slice 2: the snapshots as the page uses them - a step boundary, the three restores, and the undo.
//
// The store (store.js) knows what a snapshot is and what a restore refuses. This module knows what a STEP is in this app: V5
// takes a whole-project undo copy (`Forge.state.snaps.push(...)`) immediately before it applies a build's files, and saves
// (`save()`) after. Those two moments are the step's start and end, so the page watches them instead of changing V5: the same
// choice the fix loop made for `runCheck`.
//
// Two things V5 does not have and a conversation restore needs:
//   - messages have no ids (sanitizeHistList keeps only role and content), so an id is derived from the message's place and its
//     text, and written onto the live message object. V5 ignores the extra field and its own save drops it, so the id is stable
//     while the message stays where it is and is re-derived after a reload - which is why a boundary that no longer matches is
//     refused rather than approximated.
//   - a build is a burst of writes with no single "after", so a step's writes are recorded by diffing the map the copy holds
//     against the map at the end of the step, at the first of: the next save, the next capture, or a restore.
//
// What this proves: a step is captured before its files change, its writes are recorded against that copy, and every restore
// reports what it did in words a person can read - including a refusal.
// What this does NOT prove: that a real browser stores what this asks it to - that is the page run's job (tests/browser).

import { t } from '../tool-runtime/strings.js';
import { sha256 } from '../planning-ui/sha256.js';

const STEP = /^step-([0-9]+)$/;

/** A word from the table, and the key itself when the table has no such key: a missing word must never stop a restore. */
function say(lang, key, vars) {
  try { return t(lang, key, vars || {}); } catch { return key; }
}

/**
 * The plural form a count takes in this language. Arabic has its own form for one, for two, for three to ten, and for eleven
 * and above; English has one and the rest. A count is never left to the reader to guess from a single template: "1 files
 * restored" is the kind of line that makes a panel look machine-written.
 * @param {string} lang @param {number} n
 */
export function pluralForm(lang, n) {
  const count = Math.abs(Number(n) || 0);
  if (lang === 'ar') {
    if (count === 1) return 'one';
    if (count === 2) return 'two';
    if (count >= 3 && count <= 10) return 'few';
    return 'many';
  }
  return count === 1 ? 'one' : 'other';
}

/** A sentence about a count, in the form that count takes; the base key is the fallback when a form has no line of its own. */
function countLine(lang, key, n) {
  const form = `${key}.${pluralForm(lang, n)}`;
  const line = say(lang, form, { count: n });
  return line === form ? say(lang, key, { count: n }) : line;
}

/** The key for a reason code the store can return: 'no-conversation' -> 'snap.refused.noConversation'. */
export function reasonKey(why) {
  return `snap.refused.${String(why || '').replace(/-([a-z])/g, (_, c) => c.toUpperCase())}`;
}

/**
 * The id a message carries. V5 has none, so it is derived from where the message is and what it says: stable while the
 * transcript only grows, which is how a build step uses it.
 * @param {any} message @param {number} index
 */
export function messageId(message, index) {
  const role = message && message.role === 'user' ? 'user' : 'assistant';
  const content = message && typeof message.content === 'string' ? message.content : '';
  return `h${index}-${sha256(`${role}\u0000${content}`).slice(0, 10)}`;
}

/** Give every message an id, in place. Returns the same array, so a caller can pass V5's own `hist` straight through. */
export function ensureIds(hist) {
  if (!Array.isArray(hist)) return [];
  for (let k = 0; k < hist.length; k += 1) {
    const m = hist[k];
    if (!m || typeof m !== 'object') continue;
    if (typeof m.id !== 'string' || !m.id) m.id = messageId(m, k);
  }
  return hist;
}

/**
 * What the row should look like: 'ok' only when the restore happened AND nothing was refused. A restore that refused a path is
 * drawn as a refusal even though the store reports `ok` for the rest - a person must never read "it worked" about a file the
 * restore left alone.
 * @param {any} result
 */
export function toneOf(result) {
  const r = /** @type {any} */ (result || {});
  if (r.ok !== true) return 'refused';
  return Array.isArray(r.refused) && r.refused.length ? 'refused' : 'ok';
}

/**
 * Whether the restore that just ran has anything to undo: it happened, it took a copy of what it replaced, and it actually
 * changed something. A restore that refused every path changed nothing, so offering an undo for it would be a button that does
 * nothing.
 * @param {any} result
 */
export function undoable(result) {
  const r = /** @type {any} */ (result || {});
  if (r.ok !== true || !r.before) return false;
  const changed = (Array.isArray(r.restored) && r.restored.length)
    || (Array.isArray(r.removed) && r.removed.length)
    || (r.dropped && r.dropped.count)
    || (r.returned && r.returned.count);
  return !!changed;
}

/** The lines a restore reports, in plain words. A refusal never reads as a success. */
export function snapshotLines(result, lang) {
  const r = /** @type {any} */ (result || {});
  const out = [];
  const refused = Array.isArray(r.refused) ? r.refused : [];
  if (r.ok !== true) {
    out.push(say(lang, 'snap.failed'));
    const why = refused.length && refused[0] ? refused[0].why : null;
    if (why) out.push(say(lang, reasonKey(why)));
    return out;
  }
  const restored = Array.isArray(r.restored) ? r.restored : [];
  const removed = Array.isArray(r.removed) ? r.removed : [];
  if (restored.length) out.push(countLine(lang, 'snap.done.restored', restored.length));
  if (removed.length) out.push(countLine(lang, 'snap.removed', removed.length));
  for (const item of refused) {
    const path = item && item.path ? String(item.path) : '';
    const why = say(lang, reasonKey(item && item.why));
    out.push(path ? say(lang, 'snap.refusedLine', { path, why }) : why);
  }
  if (r.dropped && r.dropped.count) out.push(countLine(lang, 'snap.dropped', r.dropped.count));
  if (r.returned && r.returned.count) out.push(countLine(lang, 'snap.returned', r.returned.count));
  if (!out.length) out.push(say(lang, 'snap.done.nothing'));
  return out;
}

/**
 * @param {{store: any, files: () => Record<string, string>, hist?: () => any[], snaps?: () => any[], lang?: string,
 *   now?: () => number, onChange?: Function}} input
 */
export function createPageSnapshots(input) {
  const i = /** @type {any} */ (input || {});
  if (!i.store || typeof i.store.capture !== 'function') throw new Error('snapshots page: a snapshot store is required');
  if (typeof i.files !== 'function') throw new Error('snapshots page: the project map is required');
  const langOf = () => (typeof i.lang === 'function' ? i.lang() : i.lang) || 'ar';
  const histOf = () => (typeof i.hist === 'function' ? i.hist() : null);
  const snapsOf = () => (typeof i.snaps === 'function' ? i.snaps() : null);
  let open = null; // { stepId, before, boundary, capture }
  let starting = null; // the begin() that is opening a step right now
  let lastRestore = null; // { stepId, before, scope }

  /** A plain copy of the project map, taken NOW: the store reads its input after an await, by which time the step has moved on. */
  function copyFiles() {
    const map = i.files() || {};
    const out = {};
    for (const key of Object.keys(map)) out[key] = typeof map[key] === 'string' ? map[key] : String(map[key] ?? '');
    return out;
  }

  async function nextStepId() {
    const list = (await i.store.list()) || [];
    let max = 0;
    for (const s of list) {
      const m = STEP.exec(String((s && s.stepId) || ''));
      if (m) max = Math.max(max, Number(m[1]));
    }
    return `step-${max + 1}`;
  }

  /** The last message's id at this moment: the point the conversation restore cuts back to. */
  function boundaryId() {
    const hist = histOf();
    if (!Array.isArray(hist) || !hist.length) return null;
    ensureIds(hist);
    const last = hist[hist.length - 1];
    return last && typeof last.id === 'string' ? last.id : null;
  }

  /** Close the open step: record what it actually wrote, against the copy taken before it started. */
  async function closeStep() {
    if (!open) return null;
    const step = open;
    open = null;
    // A capture that wrote some of its files is recorded by the store as incomplete. A capture REFUSED before it wrote anything (the step
    // history was being moved, or no store was open, or it is sealed) recorded nothing: that is said, never swallowed, because this
    // step then has no undo copy and the person must be told. Any other failure keeps the store's own record.
    try { await step.capture; } catch (e) {
      const code = e && /** @type {any} */ (e).code;
      if (code === 'moving' || code === 'no-store' || code === 'sealed' || code === 'moved') throw e;
    }
    const now = i.files() || {};
    const written = [];
    const deleted = [];
    const created = [];
    for (const path of Object.keys(now)) {
      const content = typeof now[path] === 'string' ? now[path] : String(now[path] ?? '');
      if (!Object.prototype.hasOwnProperty.call(step.before, path)) { created.push(path); written.push({ path, content }); continue; }
      if (step.before[path] !== content) written.push({ path, content });
    }
    for (const path of Object.keys(step.before)) if (!Object.prototype.hasOwnProperty.call(now, path)) deleted.push(path);
    try {
      await i.store.recordStep({ stepId: step.stepId, written, deleted, created });
    } catch (e) {
      // A step that cannot be recorded is said, whatever the cause: left silent, every later restore refuses every path as "changed"
      // and he is never told why. The caller's save is not what throws: the watcher in forge-tools-ui.js catches this.
      throw e;
    }
    return { stepId: step.stepId, written: written.map((w) => w.path), deleted, created };
  }

  /** A restore refused because the store is sealed is a refusal a person can read, with the sentence for it; anything else still throws. */
  function sealedOrThrow(e, scope) {
    if (!e || e.code !== 'sealed') throw e;
    const refused = { ok: false, scope, restored: [], removed: [], refused: [{ path: null, why: 'sealed' }], dropped: null, returned: null };
    return Object.freeze({ ...refused, tone: 'refused', undoable: false, lines: Object.freeze(snapshotLines(refused, langOf())) });
  }

  const api = {
    /**
     * Start a step: capture the project as it is now, before the step writes anything.
     *
     * The copy and the boundary are read synchronously, before the first await, because the step's writes begin as soon as the
     * caller returns from this call. The step is opened through `starting` rather than after the awaits: a build that saves in
     * the same tick it started (a small patch, a fast model) would otherwise end a step that was not open yet, and its writes
     * would never be recorded - so `end()` waits for the begin in progress instead of finding nothing.
     */
    async begin() {
      const before = copyFiles();
      const boundary = boundaryId();
      const prior = starting;
      const run = (async () => {
        if (prior) { try { await prior; } catch { /* a begin that failed opens nothing to close */ } }
        await closeStep(); // a step still open ends here, before this one starts
        const stepId = await nextStepId();
        const capture = i.store.capture({ stepId, files: before, boundary: boundary ? { messageId: boundary } : null });
        open = { stepId, before, boundary, capture };
        return capture;
      })();
      starting = run;
      try { return await run; } finally { if (starting === run) starting = null; }
    },

    /** End the open step. A begin still opening is waited for, so the step that just started is the one that ends. */
    async end() {
      const wait = starting;
      if (wait) { try { await wait; } catch { /* nothing was opened */ } }
      return closeStep();
    },

    /** The last step this page recorded, with what the store holds for it. */
    async current() {
      const list = (await i.store.list()) || [];
      let pick = null;
      let max = 0;
      for (const s of list) {
        const m = STEP.exec(String((s && s.stepId) || ''));
        if (!m) continue;
        if (Number(m[1]) >= max) { max = Number(m[1]); pick = s; }
      }
      if (!pick) return null;
      const full = await i.store.get(pick.stepId);
      return full ? { id: full.stepId, at: full.at, status: full.status, entries: (full.entries || []).length } : null;
    },

    /** One of the three restores. Files are applied to the live map; the conversation to V5's own arrays. */
    async restore(scope) {
      await api.end();
      const step = await api.current();
      if (!step) {
        const missing = { ok: false, scope, restored: [], removed: [], refused: [{ path: null, why: 'no-snapshot' }], dropped: null, returned: null };
        return Object.freeze({ ...missing, tone: toneOf(missing), undoable: false, lines: Object.freeze(snapshotLines(missing, langOf())) });
      }
      const files = i.files();
      const hist = histOf();
      const snaps = snapsOf();
      if (hist) ensureIds(hist);
      const conversation = hist && snaps ? { hist, snaps } : undefined;
      let result;
      try { result = await i.store.restore({ stepId: step.id, scope, files, conversation }); } catch (e) { return sealedOrThrow(e, scope); }
      lastRestore = result && result.before ? { stepId: step.id, before: result.before, scope } : null;
      if (result && result.ok === true && typeof i.onChange === 'function') {
        try { i.onChange({ scope, result }); } catch { /* the restore already happened; a redraw failure must not undo it */ }
      }
      return Object.freeze({ ...result, tone: toneOf(result), undoable: undoable(result), lines: Object.freeze(snapshotLines(result, langOf())) });
    },

    /** Undo the last restore, by restoring the copy it took first. */
    async undo() {
      if (!lastRestore) {
        const nothing = { ok: false, scope: 'both', restored: [], removed: [], refused: [{ path: null, why: 'no-snapshot' }], dropped: null, returned: null };
        return Object.freeze({ ...nothing, tone: toneOf(nothing), undoable: false, lines: Object.freeze(snapshotLines(nothing, langOf())) });
      }
      const target = lastRestore;
      lastRestore = null;
      const files = i.files();
      const hist = histOf();
      const snaps = snapsOf();
      if (hist) ensureIds(hist);
      const conversation = hist && snaps ? { hist, snaps } : undefined;
      let result;
      try { result = await i.store.restore({ stepId: target.before, scope: target.scope, files, conversation }); } catch (e) { lastRestore = target; return sealedOrThrow(e, target.scope); }
      if (result && result.ok === true && typeof i.onChange === 'function') {
        try { i.onChange({ scope: target.scope, result, undo: true }); } catch { /* see restore */ }
      }
      return Object.freeze({ ...result, tone: toneOf(result), undoable: false, lines: Object.freeze(snapshotLines(result, langOf())) });
    },

    last: () => lastRestore,
    lines: (result) => snapshotLines(result, langOf()),
  };
  return Object.freeze(api);
}
