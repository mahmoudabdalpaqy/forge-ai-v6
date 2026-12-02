# ADR-P8-03: repositories are the only writers; ownership is enforced per key; the read path and the write-cache seam are slice work

Status: **ACCEPTED** as part of P8 slice 1 at commit 692c013, tag `p8-design-r3` (design acceptance, conditional on the user's engine answer in ADR-P8-01). Nothing is built.

## Context
V5 writes `localStorage` through several shapes: `J()/S()` with literal keys, `Forge.storage.writeJson/writeText`, raw
`localStorage`, and prefix families built at runtime. `docs/P8_V5_KEYS.md` measures it in this revision: 58 `forge.*` literals
in scope, 9 of them not keys, 44 single keys and 5 prefix families, and 19 keys passed directly as a literal to an accessor.
There is no single writer, no transaction, no shape validation. Three review findings constrain how a repository can be
installed: `packages/core` has no `localStorage` access and the facade only declares a storage namespace
(`packages/core/facade.js:47`, four methods, no read-source field); the ownership registry
(`packages/core/state-ownership.js:19`) declares twelve in-memory keys with no mapping to `forge.*` storage keys; and
`core/forge-storage.js` caches the last written string per key and returns early on a repeat (lines 8, 160, 181), which would
silently swallow a repository write installed after that check.

## Decision
- One repository per store, `get`/`list`/`put`/`delete`, one transaction each; nothing outside `packages/persistence` holds the
  database object.
- **Ownership is enforced per key, not per store.** P1's registry enforces one owner per `Forge.state` key and refuses a write
  from anyone else; a per-store gate would let any writer of a store write every key in it, which is the hole this decision
  closes. Two layers, with the granular one deciding:
  - **per key, at write time:** `put` resolves the storage key to its state key through the mapping table and asks P1's own
    ownership check. A key with no state owner is refused unless the table declares it `not-state`.
  - **per store, as a coarse outer gate:** each repository declares one store and one owning module, and the persistence
    package refuses a write to a store from a module that is not its owner. It catches a module reaching into the wrong store;
    it cannot catch two legitimate writers of the same store, which is why it is not the decision.
- **The read path is new work, delivered by a slice:** a storage implementation behind the facade's declared namespace, a
  `source` field on every read result (`store` or `v5`), and the compatibility rule (migrated keys from the repository,
  unmigrated from `localStorage`, the caller can see which). Slice 4's gate is `tests/persistence/read-path.test.js`: a
  migrated key reports `store`, an unmigrated one reports `v5`, and a key present in both reports `store` with the raw value
  still readable.
- **The importer is a declared owner, not a master key (acceptance condition 2).** The import writes every carried key and the
  per-key check asks who owns it, so an importer able to claim any key would reopen the hole the gate closes. The importer is
  therefore named `v5-import` in the ownership table as an owner of exactly the carried keys: a write is allowed only for a key
  that row lists, and a key added to the import without a row is refused like any other unowned write. A migration-only write
  path the repositories do not expose was the alternative and is not taken, because it is a second write path with its own rules
  where the table needs only data.
- **`not-state` is bounded.** Every carried key has either a real owner or a `not-state` row with a reason, the import reports
  both counts, and slice 3's gate includes the test that the gate refuses a key with neither - it must not default open. A label
  anyone can write is not a gate.
- **The ownership mapping is data, delivered by a slice:** a `STATE_KEY -> [storage keys]` table with a test that every one of
  the twelve declared state keys maps to at least one storage key **or is recorded as having none**, and that every migrated
  storage key maps to exactly one state key or is declared `not-state`. Slice 3's gate also names the test the review asked
  for: **a repository write by a non-owner is refused** - the `files` module writes a key owned by `cfg`, the refusal comes
  from the per-key check and names the key, then the same write from the owner lands.
- **The seam goes before the `_lastW` cache check**, and a test pins it: write the same value twice through
  `Forge.storage.writeJson` with the seam installed and assert both the store and `localStorage` hold it.
- The V5 import writes through the repositories; V5 code keeps its own reads until a slice moves a reader, and the source field
  makes a half-migrated state visible instead of silent.

## Consequences
- V5 modules keep working untouched; the migration moves data, then call sites one at a time with their own tests.
- Two new pieces of data (store owners, state-key mapping) are reviewable artifacts rather than implied conventions.
- A repeat write that V5 used to drop now reaches the store; that is a behaviour change in the write path and it is
  deliberate, tested, and named in the slice report.
- A key with no state owner needs an explicit `not-state` row, so a new V5 key cannot be imported silently.
