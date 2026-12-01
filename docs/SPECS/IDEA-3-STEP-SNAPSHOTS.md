# Idea 3 - per-step snapshots with split restore (spec, for review before any code)

Status: DRAFT r1, spec only. Nothing here is built.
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
### 3.1 Content-addressed store, one copy per distinct content
`packages/snapshots/store.js`:
```js
capture({ stepId, files, limits }) -> { stepId, at, entries: [{ path, sha256, bytes }], totalBytes, status }
restore({ stepId, scope, files, conversation }) -> { restored: [...], refused: [...], scope }
```
- Each entry stores `path`, `sha256` and the content ONCE per hash, so ten steps that touch the same file cost one copy.
- `limits`: 2 MB per file, 8 MB per snapshot, 24 MB total, oldest dropped first with a recorded reason. A file over the
  per-file cap is recorded as `not-captured` with its size - **never** a partial copy, and the step says so.
- A snapshot is taken before the step's writes, so restoring step N returns the project to how it was when N began.

### 3.2 Split restore, three named scopes
- `files`: every path the step touched goes back to its captured content. A path the snapshot does not hold is left alone,
  and a path that was deleted since is recreated from the snapshot.
- `conversation`: the transcript is cut back to the boundary recorded at the step, keeping the user's own messages and
  dropping the step's model output. The boundary is the message id the step started at, so the cut is exact, not heuristic.
- `both`: files first, then conversation, as one journaled action.

### 3.3 A restore is itself reversible
Before restoring, the current state is captured as a snapshot named `before-restore:<stepId>`. A restore that turns out to be
the wrong one is undone the same way. A restore is written to the journal with time, scope and step, so the panel and the
transcript both say what happened.

### 3.4 Fail-closed rules
- A file that changed on disk since the snapshot (hash differs and it is not part of the step) is **refused**, not
  overwritten; the restore reports it per file and restores the rest. Overwriting the user's own edit is the one outcome
  this feature must never produce silently.
- A snapshot that hit a cap is `incomplete`; restoring from it refuses the uncaptured paths and says which.
- No restore runs while a step is in flight. The store refuses with a reason rather than racing the writer.
- Snapshots never leave the machine: they are in the browser's own storage, like the files themselves, and never in a request.

### 3.5 The words
New string keys in the existing table (plain words, both languages):
- `snap.step`: `نسخة قبل الخطوة {n}` / `Copy before step {n}`
- `snap.restore.files`: `رجّع الملفات` / `Restore the files`
- `snap.restore.conversation`: `رجّع المحادثة` / `Restore the conversation`
- `snap.restore.both`: `رجّع الاتنين` / `Restore both`
- `snap.refused.changed`: `الملف ده اتغيّر بعد النسخة، فسِبناه` / `this file changed after the copy, so it was left alone`
- `snap.incomplete`: `النسخة دي مش كاملة: {paths}` / `this copy is incomplete: {paths}`

## 4. What this spec does not decide
- Whether a snapshot is taken for every step or only for steps that declare writes. Recommendation: every step that can
  write, and skip the read-only ones with a recorded reason.
- Whether the user can name a snapshot. Recommendation: later, not in the first slice.

## 5. Tests (named)
- `snapshots: two steps that touch the same file store one copy of its content`
- `snapshots: a file over the per-file cap is recorded as not-captured, never partially stored`
- `snapshots: restore files returns the touched paths and leaves the untouched ones alone`
- `snapshots: restore refuses a file that changed after the snapshot and restores the rest`
- `snapshots: restore conversation cuts at the recorded boundary and keeps the user's own messages`
- `snapshots: restore both is one journaled action, and a restore is itself undoable`
- `snapshots: nothing is captured while a step is in flight`

## 6. Mutations
Content stored per entry instead of per hash; the changed-file check dropped; the cap turned into a silent truncation; the
conversation boundary replaced by "drop the last message"; the pre-restore capture removed.

## 7. Effort
Two slices: (a) the store, capture and the three scopes with an in-memory storage double; (b) the UI - one row per step with
its three restore buttons, in the panel, both languages. V5's "Undo last build" keeps working untouched; this sits beside it.
