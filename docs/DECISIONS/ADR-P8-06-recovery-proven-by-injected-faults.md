# ADR-P8-06: recovery is proven by faults injected at named points, and that is called a fault-injection proof, not a crash proof

Status: PROPOSED (design draft, nothing built).

## Context
The spec asks for kill/restart tests at every critical point. A browser test cannot kill a process and reopen it with the
same storage; it can, however, make a store fail at an exact point and then reopen it, which is the property that matters:
after a failure at point X, does the store come back at a version the code knows, with either the old state or the new one
and never a mix? The tree already has a fake IndexedDB that fails the way a browser fails - an open that errors or blocks, a
quota error that aborts a transaction, a request that succeeds and its transaction that still aborts
(`tests/snapshots/idb.test.js`).

## Decision
- Every critical point gets a named cut: the first write of a transaction, the last write before the commit, the version
  record of a migration, the manifest write of a backup, the blob write of a restore, the journal append.
- Each test asserts the same three things after the cut: the store reopens, the schema version is one this build knows, and
  the data is the old state or the new one and never a mixture. A fourth assertion where it applies: the journal chain
  verifies or reports a repaired torn tail.
- The suite is called a fault-injection proof in every document that cites it. It is not a process-kill proof and not a
  power-loss proof, and the phase report says which points were cut and which were not.
- The cut points live in the fake store, not in the production code: production code grows no test hooks.

## Consequences
- The recovery claim is bounded and reproducible on this box, and the bound is written next to the claim.
- A new critical point must add a cut and a test, or the review rejects the slice.
- Real crash behaviour on the user's device stays part of P10's soak test, where it can be observed.
