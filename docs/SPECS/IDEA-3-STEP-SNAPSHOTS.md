# Idea 3 - per-step snapshots with split restore (spec, for review before any code)

Status: BOTH SLICES BUILT. Slice 1: packages/snapshots/store.js (capture, recordStep, restore for files / conversation /
both), tests/snapshots/store.test.js, mutation table scripts/mutations/p7-post10-snapshots.mjs. Slice 2: the real IndexedDB
adapter (packages/snapshots/idb.js), the page's step boundary and restores (packages/snapshots/page.js), the panel row
(packages/tool-runtime/panel.js), the mount wiring (core/forge-tools-ui.js), tests/snapshots/idb.test.js and page.test.js,
tests/tool-runtime/snapshots-mount.test.js, tests/browser/snapshots-panel.playwright.mjs (real browser, real IndexedDB) and
mutation table scripts/mutations/p7-post10-snapshots-s2.mjs. Slice 1 was proven against an in-memory double whose one failure
mode is a write that throws; slice 2 is what puts a browser's own database under it.
Requirement source: main's relay of a research task (2026-12-01 16:47, item 3): "per-step snapshots with split restore
(files / conversation / both)". Binding user rules: his files stay his (nothing leaves the machine), free only, and V5's
existing undo must keep working exactly as it does.

## 1. What exists today, measured
- `packages/planning/run.js`: `openRun({plan, storage, hash, hashOf, maxParallel})` runs plan steps and keeps
  `snapshot()` - that is a snapshot of each task's OUTPUTS (what a step returned), not of the files on disk.
- `packages/planning/journal.js` and `packages/planning/spec.js` (`commitVersion`, `diffVersions`): the plan has versions and
  a journal of decisions.
- V5 (untouched): `Forge.state.files` holds the project files, `forge.snaps` keeps the last 8 whole-project snapshots, and the
  Preview tab has "Undo last build". That is a coarse, whole-project undo - one snapshot per build, no per-step granularity,
  and no way to restore one step.
So: outputs are snapshotted per task; FILES are snapshotted only per build, and never per step.

## 2. What is missing
1. A file snapshot taken per step: which files changed, their content at that moment, and a hash of each.
2. A restore that can be split: files only, conversation only, or both.
3. The bounds: what a snapshot costs, what happens when it does not fit, and what a restore refuses to do.

## 3. Design
### 3.1 Content-addressed store in IndexedDB, one copy per distinct content
`packages/snapshots/store.js`:
```js
capture({ stepId, files, limits }) -> { stepId, at, entries: [{ path, sha256, bytes }], totalBytes, status }
restore({ stepId, scope, files, conversation }) -> { restored: [...], refused: [...], scope }
```
- The store is **IndexedDB**, not localStorage. 24 MB of file copies cannot live in a localStorage quota (V5's own files
  already use it), and a synchronous throw mid-capture would leave a half-written snapshot. IndexedDB gives the store its own
  quota and an async write that can fail cleanly.
- Each entry stores `path`, `sha256` and the content ONCE per hash, so ten steps that touch the same file cost one copy.
- `limits`: 2 MB per file, 8 MB per snapshot, 24 MB total, oldest dropped first with a recorded reason. A file over the
  per-file cap is recorded as `not-captured` with its size - **never** a partial copy, and the step says so.
- **Removing a snapshot takes its garbage with it.** Eviction and the slot an undo consumed both go through one collection
  step: every blob that no surviving snapshot names is deleted, and the usage counter is rewritten from what is actually held.
  A blob that nothing names is invisible to the total, so nothing would ever count it again or delete it, and the cap would
  quietly stop being the real size - the user would only find out when real quota ran out and captures began coming back
  `incomplete` with reason `quota`.
- A quota failure (the browser refuses the write, `QuotaExceededError`) is a **recorded `incomplete` capture**: the snapshot
  keeps the entries that were written, marks the rest `not-captured` with `reason: 'quota'`, and returns normally. It is never
  a throw, and never a snapshot that looks complete and is not.
- A snapshot is taken before the step's writes, so restoring step N returns the project to how it was when N began.

### 3.2 Split restore, three named scopes
- `files`: every path the step wrote or deleted goes back to its captured content. A path the snapshot does not hold is left
  alone. A path that was DELETED after the snapshot is **refused and reported, not recreated**, unless that deletion is part of
  the step being restored - recreating a file the user deleted on purpose is the same class of harm as overwriting an edit. A
  path the copy holds that is gone now and that the step never touched is reported the same way: the restore does not bring it
  back, and it says so rather than leaving a person to wonder why their deleted file stayed deleted.
- The step's own writes are recorded (`recordStep({stepId, written, deleted, created})`) with the hash of what the step wrote,
  so a restore can tell three cases apart: the file is still exactly what the step left (safe to restore), it is already back at
  the snapshot (nothing to do), or it changed AGAIN after the step (the user's edit - refused). A written path with no content is
  refused at record time (`E_NO_HASH`): without the hash the third case cannot be told from the first, and every restore would
  refuse the file as `changed` forever.
- **A file the step created, and did not declare, is reported as `created` and left alone** - not as an incomplete copy: the copy
  is complete, and saying "incomplete" would point at the wrong problem.
- **A declared creation is removed by a restore, but only while it is still what the step created.**
  `recordStep({..., created: [path]})` says "this step made this file", and undoing a creation is deleting the file. Before
  deleting, the restore compares the file's hash with the hash the step wrote: equal -> removed and reported in `removed`;
  different -> the user edited it afterwards, so it is refused as `changed` and kept. A declared creation must carry its content
  in `written` too (`E_NO_HASH` otherwise), because without it the comparison is a guess.
- **A file the step deleted and the user re-created is refused as `changed`, not overwritten.** One rule covers both cases: a
  present path whose current content is neither the copy's nor what the step wrote is a later change, and the restore leaves it
  and says so.
- `conversation`: the transcript is cut back to the boundary recorded at the step, keeping the user's own messages and
  dropping the step's model output. The boundary is the message id the step started at, so the cut is exact, not heuristic.
  The cut must leave V5 consistent: `forge.hist` (the chat history V5 reads and saves) and `forge.snaps` (V5's own undo
  snapshots) are updated in the same action, and what was dropped is recorded - how many messages and their ids - so the
  transcript can say what it removed. V5's "Undo last build" must keep working after a conversation restore; a restore that
  leaves the two out of step is a bug, not a rough edge.
- `both`: files first, then conversation, as one journaled action.

### 3.3 A restore is itself reversible, the conversation included
Before restoring, the current state is captured as a snapshot named `before-restore:<stepId>:<n>`, where `n` is that step's
restore count taken from its journal records. Every restore gets its own slot: a copy's positions and neighbours only mean
something inside the one transcript state they were taken from, and merging two restores into one slot is what made the order
impossible to reconstruct. A restore that turns out to be the wrong one is undone the same way. A restore is written to the
journal with time, scope and step, so the panel and the transcript both say what happened.

That promise has to hold for the conversation too, and files alone do not carry it: the cut removes message objects, so the
copy has to hold them. The copy of a restore that touched the conversation carries
`conversation: { messages: [{ at, afterId, message }] }` - every message the restore dropped, with the position it held and the
id of the message it followed.
- Undoing it splices those messages back **after the message each one followed**, in order, and skips any id already present,
  so a message that is somehow back is never duplicated. The recorded position is only the fallback, for when that neighbour is
  gone: a position counted in an older transcript points between messages that may since have moved apart, and splicing by it
  would return every message once, in the wrong order, and report success. Messages that share a neighbour keep their order
  among themselves. The undo reports what came back as `returned: { count, ids }`, and the journal records the same, so the
  transcript can say how many messages returned.
- A conversation restore from a copy with no `conversation` field (a copy made before this rule, or one taken for a files-only
  restore) is **refused** with `no-conversation` and `ok: false` - never `ok: true` over a transcript that cannot come back.
  The copy is recognised as an undo copy by its `kind` or, for older ones, by the `before-restore:` name it is stored under.
- Undoing a step (`before-restore:<stepId>`) means the **latest** restore of that step, so it returns the transcript to the
  state just before that restore and nothing more. A copy stored under the bare name, from before slots existed, is the last
  resort when no numbered slot is left.
- A successful undo **removes the slot it consumed**, so undoing again walks back to the restore before it; with no slot left
  the restore is refused with `no-snapshot` rather than reporting a success that changed nothing.
- A slot with no `conversation` field - a files-only restore, or a copy from before this rule - refuses a conversation undo
  with `no-conversation` instead of approximating one.

### 3.4 Fail-closed rules
- A file that changed on disk since the snapshot (hash differs and it is not part of the step) is **refused**, not
  overwritten; the restore reports it per file and restores the rest. Overwriting the user's own edit is the one outcome
  this feature must never produce silently.
- A snapshot that hit a cap or a quota is `incomplete`; restoring from it refuses the uncaptured paths and says which.
- A restore of the conversation that cannot update `forge.hist` and `forge.snaps` in the same action restores neither: it
  refuses with a reason rather than leaving V5's history and its undo disagreeing.
- No restore runs while a step is in flight. The store refuses with a reason rather than racing the writer.
- Snapshots never leave the machine: they are in the browser's own storage (IndexedDB), on this machine, never in a request.

### 3.5 The words
New string keys in the existing table (plain words, both languages):
- `snap.step`: `نسخة قبل الخطوة {n}` / `Copy before step {n}`
- `snap.restore.files`: `رجّع الملفات` / `Restore the files`
- `snap.restore.conversation`: `رجّع المحادثة` / `Restore the conversation`
- `snap.restore.both`: `رجّع الاتنين` / `Restore both`
- `snap.refused.changed`: `الملف ده اتغيّر بعد النسخة، فسِبناه` / `this file changed after the copy, so it was left alone`
- `snap.incomplete`: `النسخة دي مش كاملة: {paths}` / `this copy is incomplete: {paths}`
- `snap.dropped`: `اتشال من المحادثة {count} رسالة` / `{count} messages were removed from the conversation`
- `snap.removed`: `اتشال {count} ملف كانت الخطوة عملتهم` / `{count} files the step created were removed`
- `snap.refused.deleted`: `الملف ده اتمسح بعد النسخة، فمش هنجيبه تاني` / `this file was deleted after the copy, so it is not being brought back`
- `snap.returned`: `رجعت {count} رسالة لمكانها` / `{count} messages came back to where they were`
- `snap.refused.noConversation`: `النسخة دي مش فيها رسايل المحادثة، فمش هنقدر نرجّعها` / `this copy does not hold the messages that were removed, so the conversation cannot be restored`

## 4. Decisions taken (reviewer's recommendations, adopted)
- A snapshot is taken only for steps that can write. A read-only step is skipped and the reason is recorded, so a missing
  snapshot always has an answer.
- User-named snapshots come later, not in the first slice.

## 5. Tests (named)
- `snapshots: two steps that touch the same file store one copy of its content`
- `snapshots: a file over the per-file cap is recorded as not-captured, never partially stored`
- `snapshots: restore files returns the touched paths and leaves the untouched ones alone`
- `snapshots: restore refuses a file that changed after the snapshot and restores the rest`
- `snapshots: a file deleted after the snapshot is refused and reported, not recreated`
- `snapshots: a deletion that is part of the restored step IS recreated`
- `snapshots: filling the store produces a recorded incomplete capture, never a throw`
- `snapshots: a conversation restore leaves forge.hist and forge.snaps consistent, records what it dropped, and V5's undo still works after it`
- `snapshots: restore conversation cuts at the recorded boundary and keeps the user's own messages`
- `snapshots: restore both is one journaled action, and a restore is itself undoable`
- `snapshots: nothing is captured or restored while a step is in flight`
- `snapshots: a file the step wrote and the user then deleted is not recreated either`
- `snapshots: the oldest snapshot is dropped with a reason when the store is full`
- `snapshots: a conversation restore that cannot update both arrays restores neither`
- `snapshots: a boundary that is no longer in the transcript is refused, not approximated`
- `snapshots: a file the step created is reported as created, not as an incomplete copy, and left alone`
- `snapshots: a file the step CREATED and declared is removed by a restore, and the undo puts it back`
- `snapshots: a file the step created and the user then edited is refused, not deleted`
- `snapshots: a file the step deleted and the user re-created is refused, not overwritten`
- `snapshots: a capture whose write throws gives the in-flight flag back, so the next restore is not refused forever`
- `snapshots: a written path recorded without its content is refused at record time, not at restore time`
- `snapshots: a declared creation with no content is refused at record time`
- `snapshots: undoing a conversation restore puts the dropped messages back in their places, in order`
- `snapshots: an undo does not add a second copy of a message that is already back in the transcript`
- `snapshots: a before-restore copy with no conversation is refused, never reported as a restore`
- `snapshots: three restores of one step each get their own slot, and undoing walks back one at a time`
- `snapshots: undoing the second restore returns only what it dropped, and leaves the first restore alone`
- `snapshots: an undo puts a message back after the message it followed, not at the index it held`
- `snapshots: a message whose neighbour is gone falls back to its recorded position`
- `snapshots: an undo deletes the copy it consumed and every blob only that copy used`
- `snapshots: restore both ...` asserts the CONTENT the undo puts back, not only that the restore ran

## 6. Mutations
Content stored per entry instead of per hash; the changed-file check dropped; the deleted-path rule turned into "recreate";
the cap turned into a silent truncation; a quota failure turned into a throw; the conversation boundary replaced by "drop the
last message"; `forge.hist`/`forge.snaps` left untouched by a conversation restore; the dropped-ids record removed; the
pre-restore capture removed; a refused write thrown instead of recorded; the in-flight guard removed; a conversation restore
running with no undo stack to update; an unknown boundary approximated instead of refused; a path deleted after the copy that the
step never touched left unreported; the pre-restore copy taken from the state after the change; the restore not recorded on its
own copy; a created file reported as an incomplete copy; a declared creation not removed; a failed capture keeping the in-flight
flag; a written path recorded with no hash; a created path removed without checking it is still the step's file; a re-created
path overwritten instead of refused; a declared creation accepted with no content; the dropped messages not held by the restore's copy; the undo copy not spliced
back; the splice ignoring the position a message held; the splice adding a message that is already back; a copy that cannot undo
a conversation reporting success; an older undo copy recognised only by a marker it does not carry; a second restore of the same
step wiping the undo copy; the messages an undo put back not reported; a refusal reporting a returned count instead of nothing; a dropped message recording
no neighbour; the neighbour not carried by the copy; the splice ignoring the neighbour; the position used where the neighbour is
known; every restore of a step sharing one slot; the slot number not taken from the journal; an undo targeting the oldest slot;
a numbered slot ignored; the consumed slot kept so the next undo replays it; a consumed slot deleted but its blobs kept; the
counter not rewritten after a delete; eviction dropping a snapshot but keeping the blobs only it used.

## 7. Effort
Two slices: (a) the store, capture and the three scopes with an in-memory IndexedDB double that can be made to fail a quota;
(b) the UI - one row per step with its three restore buttons, in the panel, both languages. V5's "Undo last build" keeps working untouched; this sits beside it.

## 8. Slice 2, as built (the adapter, the page, the row)

### 8.1 The adapter (`packages/snapshots/idb.js`)
- `openSnapshotDb({indexedDB, name, version})` -> `Promise<adapter|null>`, and it never throws. No IndexedDB, an open that
  errors, an upgrade that blocks, and a factory that throws all end in `null`: a page that cannot store snapshots still starts,
  and the row says so (`snap.unavailable`). There is no guard on the factory itself - every way of not having one throws inside
  the promise and is caught there, so there is one path to `null`, not two that must agree.
- The adapter is exactly the interface slice 1's store was proven against: `get`/`put`/`del`/`all`/`close`, one transaction per
  request, and **a refusal rejects**. A quota failure arrives as a transaction abort, not only as a request error, so
  `tx.onabort` and `tx.onerror` reject as well as `req.onerror` - otherwise the store would wait forever on a write the browser
  already gave up on. `get` maps `undefined` to `null`, so "not there" is distinguishable from "there".
- What this proves: every way the browser can say no becomes a rejection the store can record, or `null` at startup. What it
  does not prove: how a browser behaves under real quota pressure - that is still not simulated.

### 8.2 The page (`packages/snapshots/page.js`)
- **Where a step begins and ends is V5's own code**: `Forge.state.snaps.push(...)` (the whole-project undo copy V5 takes
  immediately before applying a build's files) starts a step, and the app's `save()` ends it. The mount watches those two calls
  and always calls the original, so V5 is unchanged and its own Undo keeps working.
- **The copy is taken synchronously**, before the first `await` in `begin()`: the step's writes begin as soon as the caller
  returns, so a copy taken a microtask later already holds the step's output and restores nothing.
- **`end()` waits for a begin that is still opening.** A small patch or a fast model can save in the same tick the step started;
  without this the save would end a step that was not open yet and the step would never be recorded.
- **A restore's own push is not a step.** A conversation restore pushes the transcript it produced back onto V5's undo stack as
  part of its own work; the watcher ignores a push while a restore is running, so "the current step" does not move to a step
  that wrote nothing.
- **Message ids are derived, not stored.** V5 has none (`sanitizeHistList` keeps only role and content), so
  `messageId(message, index)` hashes the place and the text and `ensureIds` writes it onto the live message. V5 ignores the
  extra field and its own save drops it, so the id is stable while the message stays where it is. A boundary that no longer
  matches the transcript is **refused** (`boundary-missing`), never approximated.
- **The words**: `snapshotLines` reports what came back, what was removed, what was refused and why, and how many messages
  dropped or returned, in both languages. A refusal is drawn first and never reads as a success.
- **`toneOf`** is `ok` only when the restore happened AND nothing was refused: a restore that refused a path still reports `ok`
  from the store for the rest, and must be drawn as a refusal. **`undoable`** is true only when the restore happened, took a
  copy of what it replaced, and actually changed something - so no undo button is offered for a restore that changed nothing.

### 8.3 The row (`packages/tool-runtime/panel.js`, `core/forge-tools-ui.js`)
- A `data-forge-snapshots` section: the step's own line, the three buttons (`data-snap-scope` = files / conversation / both),
  the outcome (`data-snap-outcome` = `refused` / `ok`), and the undo (`data-snap-undo`) only when there is one. The panel draws
  the words it is handed and never decides whether a restore worked.

### 8.4 A correction found while building (recorded, not hidden)
A step whose own writes were never recorded (`written`/`deleted`/`created` all null) used to restore nothing and report `ok`,
which the row would have drawn as "nothing changed" about a step that did change the project. The store now refuses it
(`not-recorded`) for the files and both scopes, after the conversation check so a conversation refusal still wins. This is a
behaviour change to slice 1's store, found by slice 2's honesty rule, with a named test in the store and page suites.

### 8.5 Tests and mutations added
- `tests/snapshots/idb.test.js` (7): round-trip through the four stores, one transaction per request, a refused write rejects
  with the browser's error and stores nothing, a transaction that fails without aborting rejects, a read that fails rejects, an
  open that errors / blocks / throws / returns nothing is `null`, the global factory is used with no argument, and over the real
  adapter a refused write leaves the store an incomplete capture rather than a throw.
- `tests/snapshots/page.test.js` (15): the copy is taken before the step writes (including a save in the same tick), the step
  records written/created/deleted, a user edit is refused with words in both languages, an unrecorded step is refused, no step
  means `no-snapshot`, a conversation restore cuts the model output and keeps the user's messages, the undo puts back what the
  restore removed and reports `returned`, the undo walks back to the restore before it, the redraw is told only about a change
  and a redraw that throws does not undo the restore, ids are derived and stable, `toneOf`/`undoable`/`reasonKey`, and the
  construction guards.
- `tests/tool-runtime/snapshots-mount.test.js` (3): through the real mount script - a push starts a step and a save ends it, a
  restore's own push is not a new step, a refusal is drawn as a refusal and an undo as done.
- `tests/tool-runtime/panel.test.js` (+2): the three buttons carry their scopes and press nothing when drawn; a refusal is marked
  as one and the undo is drawn only when there is one.
- `tests/browser/snapshots-panel.playwright.mjs`: the real page at 380px in Arabic and English over the real IndexedDB adapter -
  the three buttons, a files restore, its undo, a conversation restore, both, a refused restore, and a reload that finds the step
  still there. Zero external requests; screenshots in /downloads.
- `scripts/mutations/p7-post10-snapshots-s2.mjs`: 41 rows over the adapter, the page, the store rule, the panel and the mount,
  all killed. Two rows replaced code that turned out to be dead (the factory guard, now removed) or untested (the
  transaction-error path, now pinned).
