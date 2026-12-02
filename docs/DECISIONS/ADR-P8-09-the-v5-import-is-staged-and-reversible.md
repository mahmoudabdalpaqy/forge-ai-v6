# ADR-P8-09: the V5 import is staged, decided by one key, and reversible

Status: accepted (P8 slice 3)
Evidence: `tests/persistence/import-apply.test.js`, `tests/persistence/import-plan.test.js`

## What a user would read

> If bringing an old project across is interrupted, the app finishes it the next time you open it, and if it cannot finish it puts
> your project back exactly as it was. It never leaves you with half of one project and half of another.

## The decision

The import writes over stores that already hold work, so it is built as three steps rather than one loop of writes:

1. **Stage.** Every carried value is written under `forge.import.staging.<id>.<key>` as an envelope holding the new value, its
   checksum, and the value the key held before (or "there was nothing"). Each staged write is read back and compared.
2. **Decide.** One key, `forge.import.commit`, names every staged key and its checksum. That single write is the moment the import
   happens; before it, nothing the user had has been touched.
3. **Copy, then clear.** The staged values go into the real keys, then the staging area and the commit record are removed.

Recovery runs before anything reads the target on open:

| State found | What happens |
| --- | --- |
| No commit record | The import was never decided. Staging is discarded. The target is untouched. |
| A readable commit record | The import was decided. The copy is finished from the staged values. |
| An unreadable commit record | The target may be part way through the copy. Every key goes back to the value its envelope recorded. |
| Unreadable commit record **and** an unreadable envelope | The old value of that key is readable from nowhere, so nothing is written and the state is reported (`blocked: rollback-unavailable`) rather than guessed at. |

The rollback deletes envelopes only after every key is restored, so a rollback that is itself interrupted converges on the old set
at the next open. This is the one state the design cannot repair on its own, and it is the reason the import is not offered until
the per-store gate is in: the app must be able to say "this import did not complete and I could not undo it" in words the user can
act on, with their backup as the stated route back.

## Why not a transaction

The storage layer has none: each key write is atomic on its own, and there is no multi-key commit. Staging plus a single commit
key is the strongest guarantee available on top of per-key writes, and it costs one extra copy of the data being carried during the
import.

## Rejected

- **Write straight into the real keys, keep a backup beside them.** An interruption leaves the target half new and half old with no
  record of which, and the backup is only as good as the code that remembers to read it.
- **Write into a second project directory and swap a pointer.** The swap is still one key, so it is the same design with more
  moving parts, and it breaks V5's single-store layout for the keys the facade still reads.

## The four recovery states, and what a user sees

The gate runs on every open, before anything reads the store, and names the state it found. Two of the four are shown to the user,
in both languages, in the same red card as the failed-save banner:

| State found | The app says |
| --- | --- |
| Nothing to recover, or an import that was never decided | Nothing. The store is read normally. |
| A readable commit record: the import was decided and is finished from the staged copies | Nothing, unless it cannot be finished (next row). |
| A staged copy is damaged, so the copy stopped part way | "the project import stopped part way": part of the project is the old version and part is the new one, nothing else was written, export the file and use the backup. |
| The commit record is unreadable and the envelopes cannot be trusted | "the project import did not finish": the project could not be put back as it was, nothing of theirs was written over, export the file and use the backup. |
| The gate itself threw | The same banner as the row above: nobody has explained the store, so it is named rather than passed. |

Every value written to storage carries a checksum, including the previous value in a staging envelope, because that is the field
trusted at the worst moment: a rollback writes it over the user's key. If it fails its checksum the rollback refuses to run and the
key joins the blocked set. **That is a choice, not a proof**: refusing every key when one envelope is damaged is conservative, and
it trades a partly-rolled-back store for a store that is left exactly where it was with a banner on it.

## What this is not yet, stated plainly

`createDualWriter` has no caller in the app, and nothing in this build writes `forge.import.commit`. So dual-write is a tested
module rather than behaviour, the import cannot be triggered by a user, and the banner above is defensive: it is exercised by
probes that plant the states, not by a run. Until the importer is wired into the UI, the three dual-written keys are **not** kept
in step by anything, and no summary may say they are.

## Divergence, and what a user would see if it kept happening

The dual writer counts the times the two sides disagreed and a read repaired it (`stats().divergences`, with the last error). A
repair is silent to the user by design, which is exactly why it is counted: if the count keeps rising, the repository side is
failing to accept writes while the raw side keeps taking them, and the honest surface for that is the same banner, saying the
work is on the page and exportable. That surface is not built yet; the counter exists so the state can be seen before it is built.
