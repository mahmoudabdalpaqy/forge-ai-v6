# The r6 review's eight items, recorded so they cannot die with a conversation

The independent reviewer's verdict on design r6 (2026-12-02) stands the engine decision and asks for eight changes before slice 2
goes past its first commit, plus fold conditions that go into the design as slice-6 requirements. This page is the working list:
it records what each item is and where it landed. It is not the design; each item is written into `docs/P8_DESIGN.md`,
`ADR-P8-08` or `ADR-P8-07` (rewritten), and the line here says where. **All eight are in as of r7 (commit below):** items 4 to 8
were written with the reviewer's own definitions once that text reached me, so nothing here is waiting on a person.

## Decided by main, to be written as decisions

**1. The census route for the loader (item 6).**
Do not patch third-party code and do not bundle it. Bundling hides the egress the census exists to find, because bundles are
excluded from the census by name. Instead: baseline the four census rows explicitly, add the threat-model line saying the path
is dead because `wasmBinary` is always supplied, and add a test asserting that the only init call passes `wasmBinary`, so a
change that removes it fails the suite before the census ever matters. The base64 asset is excluded from the census by name
with a recorded reason and controlled by the pin, because re-scanning 918 KB of base64 every run buys nothing the hash gate does
not already give. Lands in: `ADR-P8-08` §2 and the P5 census baseline, with the test in slice 2.

**2. The integer policy and the Windows driver (item 8).**
Ids are `TEXT`. No `INTEGER` column may hold a value above 2^53, and the parity assertion covers bound values, not only
statement text, so the silent 9007199254740993 to 9007199254740992 truncation cannot come back. The Windows driver is
`node:sqlite` (in this environment, inside the repo's Node floor), with `sqlite_version()` asserted as 3.54.1 at open and
recorded in the migration record. The DDL and that version assertion move into slice 2's gate, where the DDL actually lands.
Lands in: `ADR-P8-08` §1 and the slice-2 row.

**3. The second instance.**
Take an exclusive named lock at open and hold it. The second tab must not read a stale copy and quietly lose writes: it shows a
named state, in both languages, saying the database is open in another tab, and it waits on the lock so it can take over by
itself when the first tab closes. That state is a user-facing surface, so it gets the register treatment with the rest.
Evidence order: the two-context test is written first, against today's design, so it fails before the lock exists.
Lands in: `ADR-P8-08` §3 (a fourth decision beside OPFS/IndexedDB), the slice-2 row, and the register inventory as a surface.

## Written with the reviewer's definitions (items 4 to 8)

Each of these needed a definition I would have been inventing on my own. The reviewer's text arrived and the definition is now in
the design; the row says where, so a reader can check the design against the review without a copy of the message.

**4. Flush sequencing.** `export()` refuses inside an open write transaction and the flush is sequenced after the commit, so
`pagehide` exports the last committed image and an in-flight transaction is lost by rule. `ADR-P8-08` §4, first paragraph; the
test is named in the slice-2 row and the fault set.

**5. The write-count trigger and the measured numbers.** A non-timer trigger after N writes or M dirty bytes; the hidden-tab
throttle stated as what it is (about one timer a minute, so the timer is not the bound there); `pagehide` best effort; the flush
duration named from the reviewer's measurement (5.3 ms at 225 KB, 5.4 ms at 2.2 MB, 10.8 ms at 10.8 MB); the `file://` quota
still **unmeasured** and recorded as a slice-2 measurement rather than a quoted number. `ADR-P8-08` §4, triggers, loss window
and cost. The corrected asset numbers are in §2: about 424 KB gzipped (423,911 B payload, 424,215 B file with `gzip -9`, the
review's 424,144 B being the same measurement under its own settings), a payload of exactly 917,708 B, and `file://` pays
917,708 parse plus 688,280 compile because the primary mode does not gzip.

**6. The state after a failed flush.** Writes refuse with the named reason instead of queueing into a database that cannot land;
the panel stops claiming durability and says the work is not saved in both languages; a backup export is offered; 2x headroom
against the image size. `ADR-P8-08` §4, failed flush.

**7. The torn-image fault.** Matched to the shape that ships: a single `put` leaves the previous image intact, so the checksum is
detection rather than the correctness argument; if the image has to be chunked, chunks go under a new generation and a one-put
pointer flip makes it current. Which shape ships is a slice-2 fact and the fault test asserts against it. `ADR-P8-08` §4, last
paragraph.

**8. The pin contract.** `vendor/sqlite/PIN.json` is committed data the script only reads; on a mismatch the script exits
non-zero and writes nothing; updating the pin is a separate explicit flag that prints the old and the new hash; a gate re-hashes
the committed asset against the pin, so the refusal is tested on the bytes that ship. `ADR-P8-08` §2, the pin contract.

## Fold conditions for slice 6 (into the design, not a message)

All five are conditions in slice 6 now, not notes: `ADR-P8-07` carries them in its body and its gate list names seven tests, and
the slice-6 row of `docs/P8_DESIGN.md` §5 names the same ones.

- **The seal and its two tests** (a write to the old store after the seal is refused; a fold with an open old-database writer
  refuses to start). ADR-P8-07, the seal.
- **The canonical checksum**: per record over key + sorted-key JSON + blob bytes; per store over the sorted record checksums.
  ADR-P8-07, the checksum.
- **One read-only source transaction per store**, used by the copy, the verification and the resume re-verification.
- **`onblocked` handled explicitly**, with a named state, and a fake in `tests/snapshots/idb.test.js` that models the block.
- **`ADR-P8-07`'s body rewritten rather than annotated.** Done: the dual-write version is gone from the file, and the surviving
  mentions are negations ("no dual-write branch", "cannot resurrect dual-write") or the separate V5-import dual-write.

## Order of work

1. ~~Items 1 to 3 as decisions.~~ Done (ADR-P8-08 §1, §2, §3).
2. ~~Items 4 to 8 with the reviewer's wording.~~ Done (ADR-P8-08 §4, §5 and §2's pin contract).
3. ~~The fold conditions and the `ADR-P8-07` rewrite.~~ Done (ADR-P8-07, slice-6 row).
4. Next: the single-instance two-context test, written to fail against today's design, then the lock.
5. Then slice 2's first commit: the reload probe and the flush mutation row, on a tree the reviewer can extract and measure.
