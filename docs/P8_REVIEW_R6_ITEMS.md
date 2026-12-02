# The r6 review's eight items, recorded so they cannot die with a conversation

The independent reviewer's verdict on design r6 (2026-12-02) stands the engine decision and asks for eight changes before slice 2
goes past its first commit, plus fold conditions that go into the design as slice-6 requirements. This page is the working list:
it records what each item is, what is already decided, and what is still waiting on the reviewer's exact wording. It is not the
design; each item lands in `docs/P8_DESIGN.md` or `ADR-P8-08` (or `ADR-P8-07`, rewritten) when it is written properly, and the
line here says where.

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

## As written, waiting on the reviewer's exact wording

These are the items whose wording carries a definition I should not invent. Each is listed with the shape I intend; the
definitions get replaced by the reviewer's before the item is written into the design.

**4. Flush sequencing.** The flush runs outside any write transaction. `pagehide` exports the last committed image, and the
in-flight transaction is lost by rule, not by luck. Needs: the rule stated as a rule, and the test that pins it.

**5. The write-count trigger and the measured numbers.** A non-timer write-count trigger, so the bound does not rest on a
throttled timer; the hidden-tab interval and the flush duration named; `file://` quota measured rather than assumed. Needs: the
reviewer's cost numbers, which are not in my hands (main quoted 424,144 gzipped and 917,708 bytes of parse plus 688,280 of
compile; those replace the numbers in `ADR-P8-08` §2 when confirmed).

**6. The state after a failed flush.** Writes refuse with that reason, the panel stops claiming durability, and the backup is
offered. Needs: the named failure states and which surface shows them.

**7. The torn-image fault.** Matched to whichever persistence implementation is chosen: a single `put`, or chunked with a
generation pointer. Needs: the choice, which belongs with item 5's measurements.

**8. The pin contract.** `PIN.json` made read-only with a non-zero refusal on mismatch, and a gate that re-hashes the shipped
asset. Needs: the refusal contract (what it prints, what it refuses to write) and where the gate lives.

## Fold conditions for slice 6 (into the design, not a message)

- The seal and its two tests.
- The canonical per-record and per-store checksum definition.
- One read-only transaction per store.
- `onblocked` handled explicitly (the old IndexedDB can be blocked by another tab holding it open).
- `ADR-P8-07`'s body rewritten rather than annotated: a builder reading an annotated decision list will implement dual-write,
  and the design says dual-write is gone.

## Order of work

1. Items 1 to 3 written as decisions, items 4 to 8 written once the reviewer's wording is in hand.
2. The fold conditions and the `ADR-P8-07` rewrite.
3. The single-instance two-context test, written to fail against today's design.
4. Slice 2's first commit: the reload probe and the flush mutation row, on a tree the reviewer can extract and measure.
