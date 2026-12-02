# ADR-P8-03: repositories are the only writers, and the V5 import is enumerated, checksummed and idempotent

Status: PROPOSED (design draft, nothing built).

## Context
V5 writes `localStorage` directly from many modules: `forge.cfg`, `forge.files`, `forge.mem`, `forge.fx`,
`forge.brains.registry`, and more behind the `J()`/`S()` helpers (`docs/V5_FEATURE_INVENTORY.md`). There is no single writer,
no transaction, no shape validation and no record of what a value should look like. P1 built the ownership table and a
mediated write path for the twelve state keys; that is the seam P8 can use.

## Decision
- One repository per store, exposing `get`, `list`, `put`, `delete`, each opening its own transaction. Nothing outside
  `packages/persistence` holds the database object.
- Every write goes through the P1 ownership table: a module that may not write a key still may not write it, and the refusal
  is the same code it is today.
- The V5 import enumerates the inventoried keys, validates each against a declared shape, writes it with the key name and a
  checksum of the value, and records the import in `meta`. A second run skips every record whose checksum matches and counts
  it `unchanged`, so the import is idempotent by construction, not by convention.
- A key that fails validation is never dropped and never guessed at: it is reported `refused` with its reason, it stays in
  `localStorage`, and the preview lists it. Unmigrated keys keep being read from `localStorage` through the facade, and the
  read path reports which source it used, so a half-migrated state is visible rather than silent.
- The import is behind `forge.persistence.migrate`, off by default.

## Consequences
- V5 modules keep working untouched; the migration moves data, not call sites. Call sites move later, one at a time, with
  their own tests.
- The inventory is the contract: a key not in it is not migrated, and adding one is a deliberate edit to the inventory first.
- Checksums make "did this already run?" answerable without a timestamp and without trusting the order of writes.
