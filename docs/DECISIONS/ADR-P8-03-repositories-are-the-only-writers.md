# ADR-P8-03: repositories are the only writers; the read path, the ownership mapping and the write-cache seam are slice work

Status: PROPOSED (design draft, nothing built).

## Context
V5 writes `localStorage` through several shapes: `J()/S()` with literal keys, `Forge.storage.writeJson/writeText`, raw
`localStorage`, and prefix families built at runtime (`docs/P8_V5_KEYS.md`: 54 literals, 4 prefixes). There is no single
writer, no transaction, no shape validation. Three review findings constrain how a repository can be installed:
`packages/core` has no `localStorage` access and the facade only declares a storage namespace
(`packages/core/facade.js:47`, four methods, no read-source field); the ownership registry
(`packages/core/state-ownership.js:19`) declares twelve in-memory keys with no mapping to `forge.*` storage keys; and
`core/forge-storage.js` caches the last written string per key and returns early on a repeat (lines 8, 160, 181), which would
silently swallow a repository write installed after that check.

## Decision
- One repository per store, `get`/`list`/`put`/`delete`, one transaction each; nothing outside `packages/persistence` holds the
  database object. Every write is gated by a **store-owner table declared by the repositories themselves**.
- **The read path is new work, delivered by a slice:** a storage implementation behind the facade's declared namespace, a
  `source` field on every read result (`store` or `v5`), and the compatibility rule (migrated keys from the repository,
  unmigrated from `localStorage`, the caller can see which). It is not claimed as a P1 capability, because it does not exist.
- **The ownership mapping is data, delivered by a slice:** a `STATE_KEY -> [storage keys]` table with a test that every one of
  the twelve declared state keys maps to at least one storage key **or is recorded as having none**, and that every migrated
  storage key maps to exactly one state key or is declared "not state". Until that table exists, no gate is claimed.
- **The seam goes before the `_lastW` cache check**, and a test pins it: write the same value twice through
  `Forge.storage.writeJson` with the seam installed and assert both the store and `localStorage` hold it.
- The V5 import writes through the repositories; V5 code keeps its own reads until a slice moves a reader, and the source field
  makes a half-migrated state visible instead of silent.

## Consequences
- V5 modules keep working untouched; the migration moves data, then call sites one at a time with their own tests.
- Two new pieces of data (store owners, state-key mapping) are reviewable artifacts rather than implied conventions.
- A repeat write that V5 used to drop now reaches the store; that is a behaviour change in the write path and it is
  deliberate, tested, and named in the slice report.
