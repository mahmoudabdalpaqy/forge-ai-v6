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
