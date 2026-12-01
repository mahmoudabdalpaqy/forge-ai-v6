# Idea 3 - per-step snapshots with split restore (spec, for review before any code)

Status: slice 1 BUILT (packages/snapshots/store.js: capture, recordStep, restore for files / conversation / both; tests in
tests/snapshots; mutation table scripts/mutations/p7-post10-snapshots.mjs). Slice 2 - the panel row and the three restore
buttons - is not built. The IndexedDB adapter for the page is slice 2: slice 1 is proven against an in-memory double whose one
failure mode is a write that throws, which is the one that matters here.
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
- The step's own writes are recorded (`recordStep({stepId, written, deleted})`) with the hash of what the step wrote, so a
  restore can tell three cases apart: the file is still exactly what the step left (safe to restore), it is already back at the
  snapshot (nothing to do), or it changed AGAIN after the step (the user's edit - refused).
- `conversation`: the transcript is cut back to the boundary recorded at the step, keeping the user's own messages and
  dropping the step's model output. The boundary is the message id the step started at, so the cut is exact, not heuristic.
  The cut must leave V5 consistent: `forge.hist` (the chat history V5 reads and saves) and `forge.snaps` (V5's own undo
  snapshots) are updated in the same action, and what was dropped is recorded - how many messages and their ids - so the
  transcript can say what it removed. V5's "Undo last build" must keep working after a conversation restore; a restore that
  leaves the two out of step is a bug, not a rough edge.
- `both`: files first, then conversation, as one journaled action.

### 3.3 A restore is itself reversible
Before restoring, the current state is captured as a snapshot named `before-restore:<stepId>`. A restore that turns out to be
the wrong one is undone the same way. A restore is written to the journal with time, scope and step, so the panel and the
transcript both say what happened.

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
- `snap.refused.deleted`: `الملف ده اتمسح بعد النسخة، فمش هنجيبه تاني` / `this file was deleted after the copy, so it is not being brought back`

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

## 6. Mutations
Content stored per entry instead of per hash; the changed-file check dropped; the deleted-path rule turned into "recreate";
the cap turned into a silent truncation; a quota failure turned into a throw; the conversation boundary replaced by "drop the
last message"; `forge.hist`/`forge.snaps` left untouched by a conversation restore; the dropped-ids record removed; the
pre-restore capture removed.

## 7. Effort
Two slices: (a) the store, capture and the three scopes with an in-memory IndexedDB double that can be made to fail a quota;
(b) the UI - one row per step with its three restore buttons, in the panel, both languages. V5's "Undo last build" keeps working untouched; this sits beside it.
