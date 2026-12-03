# Step-history switch: design, revision 2 (no code written)

Facts: the app reads and writes steps only through IndexedDB `forge-snapshots` (page.js, forge-tools-ui.js). The fold copies it into the key store and records `fold:started`, `fold:manifest` (checksums of the old store at copy time), `fold:cutover`, `fold:complete`, `fold:cleaned`, and today ends by deleting the old database.

**Rulings applied (main, 11:52):** R1 no retirement. R2 verify before taking over. R3 store fixed for the session. R4 single instance. R5 one button resumes. R6 rollback clears the marker.

**Change to the fold engine this needs (R1).** The fold's last step, deleting the old database, must never run for this switch: add a mode (or remove the step for the launcher path) so the old store stays, frozen, forever. The existing delete path and its tests stay for the recovery surface; the launcher never calls it. `fold:cleaned` is then never written by the launcher path. I have not checked every reader of `fold:cleaned` (listBackups treats cleaned like complete); that check comes first in the build.

**1. Which store at open.** Decided once, at open, never re-read (R3). Key store has `fold:complete` and no `fold:aborted`, AND the takeover check below passes: read and write the key store. Otherwise IndexedDB. No probe of both. Marker missing but data in the new place: not switched; the old store stays authoritative; the Settings line says a move was interrupted and the button continues it (R5).

**2. Takeover check (R2), made at the moment the app decides to switch, never on the marker alone.** Read the old store, compute its checksums, compare with `fold:manifest`. Equal: switch. Different: do NOT switch, stay on IndexedDB, say "steps were written after the copy was made, so the move was not applied", and the button offers a fresh fold. Window to close: steps written between the fold finishing and the next open. They are in the old store, the check catches them, and nothing is lost because the old store is never deleted. A step written during the check itself: the check runs at open, before the step writer starts; the writer is not handed a store until the check returns. After the switch the old store is frozen because the session writes only to the key store. Unknown: the manifest checksums cover the fold's stores as the fold read them; I need to confirm they cover every record a new step can add (blobs, journal, meta).

**3. Both hold steps.** After a passed takeover check the key store wins; the old store is not merged and not deleted. Before it, the old store wins. A downgrade (older bundle) writes into the still-present old store; the next open fails the takeover check, says so, and offers a fresh fold. No work is dropped in either direction; at worst he is asked to repeat the move.

**4. What he sees.** Nothing happens until he presses one button in Settings, under one line saying what it does and that the old copy is kept. Running: the fold's progress line, buttons off. Done: "Steps moved. The old copy is kept." Failed halfway: nothing changes and Steps still read the old store; the line says the move did not finish and steps are unchanged. Interrupted: next open reads the old store and says a move was interrupted; the same button resumes, and if resume refuses it runs a fresh fold (R5). Takeover check failed: the sentence in section 2. Another tab or window holds the store (R4): the button is refused with a sentence; nothing is attempted. Marker changed while open (R3): the app keeps its store and says a reload is needed. Marker present but key-store rows unreadable: open on IndexedDB and say the new copy could not be read. Every one of these gets a sentence in ar and en and a test that fails without it, enumerated from a table, as with BACKUP_REASONS. He never opens an empty Steps list silently: any state where the chosen store is empty but the other is not draws the sentence naming which store the steps are in.

**5. Retirement.** None (R1). The old store stays; its cost is one bounded copy (24 MiB ceiling).

**6. Older bundle on a switched store.** It opens IndexedDB, which still holds the steps up to the fold, so the list is stale but not empty. It cannot be made to say anything; the takeover check on the next new open then fails if it wrote, and the sentence in section 2 covers it. The empty-list case from retirement no longer exists.

**7. Rollback (R6).** Clears `fold:complete` (writes `fold:aborted`) so reads return to IndexedDB. Always possible because the old store always exists. It does not copy the key store's newer steps back: steps written after the switch stay in the key store only and are not visible after rollback. That loss is real, so the rollback line must say it, and I propose the rollback button only appears behind a confirm. This needs your ruling.

**Still unknown:** (i) the `fold:cleaned` readers above; (ii) manifest coverage in section 2; (iii) whether a reload delivers the current bundle (unverified, notes Part 5h); (iv) the rollback ruling in section 7; (v) how R4 detects "another tab holds the store" for the key store (the persistence lock covers the SQLite handle; the key store may not be covered) and I will check that first.

## Revision 3: R7 and the four checks (read-only, no code)

**R7 (main, 11:53).** Rollback is available only while the key store holds no step newer than the fold; once a post-switch step is saved it is REFUSED (not confirmed) with a sentence: steps have been written since the move, it can no longer go back safely, nothing was lost. Two states, both from the reasons table with a test that fails without them. Later work, not built: copying the key store's newer steps back into the old store would lift the restriction.

**Check 1, fold:cleaned readers.** Three: snapshot-fold.js:270 (a rerun after cleaned returns done), :457 (abort refuses when complete OR cleaned), :572 (listBackups reports 'done' for complete OR cleaned). With R1 the launcher writes complete and never cleaned. :457 and :572 are fine on complete alone. :270 is the problem: a rerun after complete with no cleaned goes on to the delete step, so the launcher path needs a keepOld input that returns done right after complete, on first run and on every rerun. Needed test: a rerun after complete with keepOld never calls deleteDatabase.

**Check 2, manifest coverage.** Covers all four stores the app writes (FOLD_STORES = STORE_NAMES = blobs, snapshots, journal, meta), one checksum per store over every record, so a new step in any of them changes it. The seal record is excluded from the meta checksum (idb-fold-source.js:82), so sealing does not break the check. So R2 stands as a check; it is not a redesign. Two findings that change the picture: (a) the real cutover seals the old store (writeSeal) and the adapter refuses writes while sealed, so a session on the old path after the fold gets a 'sealed' refusal and a sentence, not a silent write; the R2 window is only open for a bundle that does not honour the seal or a launcher that skips it. The takeover check stays as the second guard. (b) A kept sealed old store means rollback (R6) must also clear the seal (clearSeal exists), or reads return to a store that refuses writes.

**Check 3, R4 detection.** The enforceable lock is the persistence instance lock (navigator.locks on name 'forge'; a heartbeat fallback where locks are absent, e.g. some file:// contexts, which I rate weaker). The fold already refuses without it (snapshot-fold.js:267). The key store has no lock of its own. And the step writer (forge-tools-ui.js, page.js) does not consult the lock at all: a read-only second tab can still write steps to the old store. What stops it after a switch is the seal, not the lock. So R4 as a rule about the fold is enforced; as a rule about steps from a second tab it rests on the seal. Not tested in two real tabs yet.

**Check 4, does a reload deliver the current bundle.** Not verified. The page is plain static: no service worker (app.js:225 says so), script tags carry no version or hash (0 of them), so freshness depends on the host's HTTP caching, which the repo does not set and I cannot see. I did not run a stale-cache experiment. No sentence may tell him to reload until one is run against the real host.

# Revision 4 (supersedes revisions 1 to 3 where they differ). No code written.

Received D1 to D7 only. The message said nine rulings; D8 and D9 did not arrive. Not built around.

## The three outranking things

**A. keepOld is recorded in the complete row.** `fold:complete` carries `keepOld: true` and the old database's bumped version. runFold, on any call from any caller, reads that row first and, when keepOld is true, can never reach the delete step: the delete function itself refuses ("old-kept") instead of relying on the caller's option. A rerun after complete returns done. Tests: a rerun, a rerun with keepOld omitted, and a direct call of the delete path all leave the old database in place.

**B. One resumable reset (rollback and fresh fold are the same operation).** Steps, in this order, each idempotent, each written as its own durable row so a crash resumes from the last one:
1. write `fold:reset` {mode: rollback|fresh}. From here the decider chooses NO store and shows the reset-interrupted sentence (state 14) until step 8.
2. write `fold:aborted`.
3. delete `fold:complete`.
4. clear the seal on the old store.
5. delete `fold:cutover` and `fold:cutover-started`; for mode fresh also delete `fold:manifest` and the key-store snapshot rows the fold wrote (after a backup of them exists).
6. delete the localStorage "switched" hint.
7. (fresh only) the caller starts a new fold.
8. delete `fold:reset`.
Order reason: aborted before anything is undone so no session picks the key store; the seal comes off only after complete is gone so the old store is never writable while the key store is still chosen; the hint goes last-but-one so a person is never silently sent to the old store before it is writable. Survivable mid-way: the decider reads `fold:reset` and resumes. Test: kill at each of the seven points, reopen, assert the state sentence and that resuming finishes.

**C. switchTo in the same session.** The launcher closes the page's adapter to run the fold (a version change needs zero connections). On done it calls `snapState.switchTo(keyStoreAdapter)` directly with an adapter built over the key-store target; it does not re-read the marker and does not depend on a reload. The old adapter is closed first and never reopened this session. If the fold fails or is interrupted, switchTo is not called and the old adapter is REOPENED so steps keep saving (today the closed adapter would leave the session without a store). Test: after done, the next step lands in the key store with no reload; after a failed fold, the next step lands in the old store.

## D1: the version bump, and where I disagree

At completion the old database's version is bumped (a version change, which the fold already performs for its delete, with the same blocked handling). An unaware bundle opens at version 1 and gets VersionError; the snapshot adapter already turns that into a store whose calls fail with code 'kept', so it cannot write at all. Cheaper than hashing 24 MiB at open: agreed. The full hash runs only when the seal or the recorded version is not what the fold left.

**Disagreement, with evidence: "rollback reverses the bump" cannot be done.** IndexedDB never lowers a version; opening at a lower version is a VersionError by specification. So rollback keeps the bumped version, and the aware bundle opens the old store with no version argument (it opens whatever exists) after reading the recorded version from the complete or aborted row. Consequence I cannot remove: after any bump, an unaware older bundle is locked out of the old store permanently, rollback or not. After a rollback the steps are in the old store but that bundle shows "stored in a newer place this version cannot read". That sentence is then wrong in the rollback case. Its wording must be true in both ("the step history cannot be opened by this version") and I will change snap.kept accordingly. Whether to accept the permanent lock-out is your ruling.

## D2: seal sentences (two, replacing "being moved until the move finishes")
- Sealed and done (complete present): "The step history was moved to the new store and this old copy is kept, locked. Steps are saved in the new store." For an aware bundle that reads the sealed old store by mistake.
- Sealed and interrupted (seal present, complete absent): "A move of the step history was interrupted after this copy was locked. Nothing was lost; start the move again from Settings to finish it."

## D4: the decider
Opens the key store with a bound (the existing open timeout). On timeout or unavailable it chooses NO store and shows state 11, never the old one. The `forge.steps.switched` localStorage hint (written by the launcher after the first verified save in the key store) means a switched person whose key store is gone gets the "steps are in the new store, which cannot be opened now" sentence, not the frozen old data. The hint is a hint: it never selects a store, it only changes which sentence is shown.

## D5: the writer and the lock
The step writer (begin, end, restore, undo) asks the instance lock before every write; no handle means not allowed. Boot is fixed: restoreBackup gets the real handle's lock, and `canWrite` becomes `!!db && db.mode === 'read-write'`. Test: with no handle, with a read-only handle, with a read-write handle.

## D6: R7 in the engine
restoreBackup and checkRollback refuse with reason `steps-written-since-move` when the durable row `steps:first-after-move` exists in the key store. That row is written in the SAME key-store transaction as the first step the writer saves after the move, so "a step actually saved" is exact; a restore's journal and usage rows do not write it. The plain Restore that rewinds the live store is refused on the same terms. Reason added to BACKUP_REASONS with both sentences; the runtime guard covers it.

## D7: the states (every one has an ar and en sentence from one table, and a test enumerates the table against the strings and against the decider)
1 none: no fold ever, old store, no sentence.
2 running here: progress line.
3 running in another tab, before cutover: refused, "another window is moving the step history".
4 interrupted before cutover (started, no cutover row): old store, "a move was interrupted, continue it".
5 crash after the cutover callback, before the seal: old store, still writable (this is the dangerous one), "continue the move" and the writer is held until it is continued.
6 sealed, interrupted: the D2 interrupted sentence.
7 complete, verified, key store chosen: normal, "steps are in the new store".
8 complete but the bump did not happen (crash between): key store chosen, bump resumed by the next fold call, sentence minimal.
9 complete AND aborted both present: no store chosen, reset sentence.
10 aborted (rollback done): old store, "moved back".
11 key store unavailable or timed out at open: no store chosen; with the hint, "your steps are in the new store, which cannot be opened now".
12 key-store rows missing after complete: no store, sentence (not the old store).
13 key-store rows damaged (checksum fails): no store, sentence.
14 key-store rows rewound (fewer snapshots than the complete row recorded, or older): no store, sentence.
15 reset interrupted (`fold:reset` present): no store, "a reset was interrupted, continue it".
16 takeover check failed (the old store's seal or version is not what the fold left, and its hash differs from the manifest): no switch, sentence; because complete is still present the only action is the reset (B), then a fresh fold.
17 deliberate abort: described as "moved back by you", never as an interruption.
18 marker changed while open (R3): the session keeps its store and says a reload is needed. (Freshness of a reload is still unverified, so this sentence says the app must be reopened, not reloaded.)
Refusals from the reasons table, not states: not-the-writer, another window holds it (R4), steps-written-since-move (R7).

## Still not verified
Reload freshness (Revision 3 check 4); two real tabs; the version bump under a real second tab holding a connection (it will be blocked, as the fold's delete is; I will test the blocked path first); whether the key-store adapter can give the step writer the same transactional guarantees as one IndexedDB transaction (the first-after-move row must be in the same apply as the step).

# Revision 5 (only the three amendments from main, 11:57; supersedes rev4 where it differs)

**D1 amended: no version bump.** Rev4's bump, its disagreement and the "kept" rewording are withdrawn; snap.kept keeps its wording. The takeover check compares a small signature recorded in the manifest at fold time against the old store: record counts per store plus a monotonic step counter. Full hash stays as a diagnostic and for inconclusive cases, never at startup.
Two corrections to the premise, from reading packages/snapshots/store.js:
1. "Highest snapshot id" does not work: ids are the caller's stepId strings, not ordered. The ordered thing is `usage.order`, a counter in the meta row 'usage' that every step increments (store.js:162). Use that.
2. "A step adds a usage row" is not what happens: the usage row is one row replaced in place (store.js:53), so the meta count never changes. And at the size cap (store.js:87) a step evicts the oldest snapshot, so the snapshots count can stay equal while a step landed. So counts alone are inconclusive at the cap. The signature is therefore {counts, usage.order, usage.bytes}; order alone is sufficient for steps and the counts catch restores (which add journal rows). Not verified: that every write path (undo, restore, ensureIds) either bumps order or changes a count. First test in the build: write through each path on a real adapter and assert the signature changes.
New hole this opens, which D1-amended plus R7 produce together: if an unaware bundle writes to the old store AFTER an aware session wrote to the key store (steps:first-after-move exists), BOTH stores have steps the other lacks. The reset for mode fresh would overwrite the key-store rows, and R7 refuses that once first-after-move exists. So there is no automatic repair. This is state 19: "steps exist in both places"; no store is chosen silently, the key store stays authoritative for the session with a sentence saying steps written by an older version are in the old copy and were not merged; nothing is deleted. Merging is later work. Needs your confirmation that the key store wins here.

**D8: state 5 resumes, it does not hold the writer.** At open, a cutover row without a seal is a fold already started: the app resumes it (write the seal, then complete, keepOld recorded) with a sentence "finishing the move it started". The writer is held only if the resume itself fails, and the sentence then names the button. Test: crash after the cutover callback, reopen, assert resume ran and a step saves; and with the resume forced to fail, assert the writer is held and the sentence names the button. One cost to name: resuming at open IS the fold running without a press this time; it is the same fold he started, within the 'he presses or it does not happen' constraint only because the press already happened.

**D9: the rest of rev4 stands.** State 18 keeps "reopen the app". The reset's backup in mode fresh is the SAME backup the panel lists: the reset calls the existing backup writer (the fold's `before-restore`/pre-fold row family under BACKUP_PREFIX) and reads it back through listBackups to confirm it is listed before anything is deleted; no private copy. Test: after a fresh reset, listBackups contains that backup and it is restorable.

## Rev 5 addendum (main, 11:58)
**D1, second amendment (adopted).** The takeover signature is {per-store counts, usage.order, usage.bytes}. First build step, before anything else: a test on a real adapter that undo, restore and ensureIds each move usage.order or a count. If any does not, the signature is wrong and that is reported before going further.

**D10 (state 19, key store wins).** Steps exist in both places: the key store stays authoritative for the session because it is where the current version writes and it holds the newer work. Plain sentence: steps were made in an older version of the app and are kept in the old copy; they have not been brought across; nothing was deleted. It does not imply he can reach them today and offers no action. The loss is visibility, not data. Merging the old copy's steps into the key store is the later work that resolves state 19.

**D8 justification (kept so the next reader has the reason, not just the behaviour).** Resuming a half-finished fold at open is the fold running at open without a new press. It is permitted only because the press already happened: it finishes the move he started, it never starts one.

**Build order once the reviewer returns without a structural objection:** the usage.order signature test; keepOld in the complete row; the reset; switchTo; then the rest.

## Rev 6 (reviewer's three structural objections, via main 11:59)
**D11 (signature, final).** recordStep rewrites an existing snapshot row in place with the same id and order, so counts and usage.order are blind to it. The manifest also carries: a checksum over the snapshots rows only (entry metadata, not file text); the exact blob key set (blobs are content-addressed); journal count plus key set; meta usage value. None of it is the full 24 MiB hash. A fold that completed before this build has none of these fields, so it falls back to the full hash. An old complete row is never read as "nothing changed".
**D12.** Auto-resume only when the cutover row exists. cutoverStarted without cutover means the callback may be half-done: it is not re-run unattended, and that state gets a sentence naming the reset. The launcher's cutover callback is idempotent regardless.
**D13.** Resume returning old-database-changed-after-manifest (cutover recorded, seal written, no complete, manifest not cleared) has only the reset as way forward. Its sentence names the reset. The open loop does not retry, and the sentence does not say to press the button again.
**D14.** The fresh reset takes a NEW backup if steps:first-after-move exists and refuses if it cannot. The pre-fold backup holds the key store as at fold time, so a post-switch step is in no backup. The new backup is read back through listBackups before anything is deleted. The delete removes only rows the fold wrote, from its per-store records. It never clears a table, because the key store holds rows that predate the fold.
**D15.** State 19's sentence says how many steps are in the old copy and not brought across. It is acknowledged: the acknowledged signature is stored in the key store and the sentence is drawn again only if the old store changes.

**Build order:** (1) signature test on a real adapter: capture, recordStep, restore, undo, eviction at cap; (2) atomicity of steps:first-after-move with the step in one key-store transaction; report both to main before going further; (3) keepOld in the complete row, delete refuses; (4) reset, seven resumable steps; (5) switchTo.

## Known limit: integrity once a step was saved after the move (decided 2026-12-03)

With a marker (a step was saved in the key store after the move), `keyStoreIntegrity` cannot tell deleted rows from rows that were evicted or replaced legitimately. So all post-move step rows deleted, the fold-brought step-1 row deleted alone, a deleted usage row, or an unparsable usage row can still read state 7. It would need the complete row to record the row count and usage.order at the fold. That changes the shape of a row older code already wrote, and not every path would know it, so it is documented here and in the comment on `keyStoreIntegrity`, not fixed.

## D3 loop bound
Before the cutover an old copy that changed since the manifest makes the engine drop the manifest and build it again. The rebuild is bounded by MAX_VERIFY_PASSES (5): at the cap the run returns `unstable` with nothing moved and nothing completed. An emptied old copy and a run with `cutoverStarted` are still refused, not rebuilt.

## Known limit: the acknowledgement covers step ids

The list a person acknowledges in state 19 is summed from the ids of the old-only steps, not from their content. An old-only step edited in place under the same id would be acknowledged as already seen. Step rows are written once, so this is narrow; it is recorded here and next to `acknowledgeOldSteps`, not changed.
