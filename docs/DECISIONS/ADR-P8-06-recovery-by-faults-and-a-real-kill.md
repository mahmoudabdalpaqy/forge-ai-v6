# ADR-P8-06: recovery is proven by faults cut at named points AND by killing the real browser process

Status: PROPOSED (design draft, nothing built).

## Context
The spec asks for kill/restart tests at every critical point. The first draft said a real process kill is not available in a
browser test. That premise was false, and the review measured it: Chrome with a persistent profile, 20 records in 20
transactions, `SIGKILL` of the whole process tree, relaunch on the same profile, count 20; then 500 records, kill, reopen,
count 500. Real kill/restart is testable here at the same cost as the fake-store cuts, and the spec's own item asks for it.

## Decision
- **A real kill test ships**: `launchPersistentContext` with a persistent profile, records written in their own transactions,
  a kill of the browser process tree, a relaunch on the same profile, and a count. It runs at the points a page can be killed
  between: after a commit, between two transactions, and during a migration's steps.
- **The fault matrix stays** for what a process kill cannot reach deterministically: inside a transaction before its commit,
  during the version record, during a manifest write, during a blob write. Cut points live in the fake IndexedDB, never in
  production code.
- Each test asserts the same things: the store reopens, the schema version is one this build knows, and the data is the old
  state or the new one and never a mixture; plus the journal chain verifying or reporting a repaired torn tail.
- The phase report lists which points were killed, which were cut, and which were not covered. No document claims a crash
  proof beyond that list.

## Consequences
- The recovery claim rests on a real kill, not on a model of one, and the remaining fault coverage is named rather than
  implied.
- A new critical point must add either a kill point or a cut, or the review rejects the slice.
- Power loss and OS-level file corruption stay outside the claim and are listed as such in the phase report.
