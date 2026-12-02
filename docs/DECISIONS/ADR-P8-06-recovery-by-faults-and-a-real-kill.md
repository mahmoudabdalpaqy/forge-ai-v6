# ADR-P8-06: recovery is proven by faults cut at named points AND by killing the real browser process, with a stated method

Status: **ACCEPTED** as part of P8 slice 1 at commit 692c013, tag `p8-design-r3` (design acceptance, conditional on the user's engine answer in ADR-P8-01). Nothing is built.

> **Engine note (2026-12-02):** the engine is SQLite (ADR-P8-08). The fault set is the wasm's (load failure, OPFS absent or
> throwing, quota on the flush, a torn image write, a transaction abort inside the wasm) and the durability unit is the flush,
> so the prefix assertion is stated against the persisted image. The kill method, the repeat count and the honest reporting of
> what was not covered are unchanged.

## Context
The spec asks for kill/restart tests at every critical point. The first draft said a real process kill is not available in a
browser test. That premise was false, and the review measured it: Chrome with a persistent profile, 20 records in 20
transactions, `SIGKILL` of the whole process tree, relaunch on the same profile, count 20; then 500 records, kill, reopen,
count 500. Real kill/restart is testable here at the same cost as the fake-store cuts. The second review added the part that
matters: a count-only test proves the store reopens and nothing else. It cannot see a torn record, and it cannot see a gap that
happens to leave the count right. Without a stated method the kill test is a tautology.

## Decision
- **A real kill test ships, with this method:**
  - the page writes in a loop: record `n`, in its own transaction, carrying `n`, its body length and a checksum over the body;
    the page reports the highest `n` it acknowledged on a channel the test can read;
  - the test kills at a **random offset**: it waits a random delay inside a window that starts before the first write and ends
    after the last, then `SIGKILL`s the whole browser process tree, and logs the offset so a finding can be replayed by pinning
    it;
  - **N repeats** (N = 20) per critical point - after a commit, between two transactions, during a migration's steps - each
    with a fresh persistent profile and its own random offset; the number is in the test and in the phase report, which says it
    is a sample and not a proof of every timing;
  - **every reopen asserts three things:** the store opens and the schema version is one this build knows; every record present
    verifies its own checksum and its stated length (no torn record); and the records present are **a prefix of the written
    sequence** - `1..k` with no gap, `k` at least the last acknowledged number and at most the number attempted. That is the
    concrete meaning of "old state or new state, never a mixture": no gap, no torn record, no record after a gap.
- **A kill inside a migration's steps, deliberately hit.** A migration is a handful of fast transactions, so a random offset
  in a loop-sized window would almost never land inside one. The test widens the window with a **larger fixture** built by the
  test itself (thousands of records, several steps) until a random offset has a real chance of landing inside a step, and the
  reopen asserts the version is either the old one or the new one with no partial step applied. The widening lives in the
  test's fixture, never in production code. A step still too fast to hit in a run is listed in the phase report as **cut-only**
  (covered by the fake-store cut), not claimed as killed.
- **The fault matrix stays** for what a process kill cannot reach deterministically: inside a transaction before its commit,
  during the version record, during a manifest write, during a blob write. Cut points live in the fake storage seam, never in
  production code, and each cut asserts the same three things plus the journal chain verifying or reporting a repaired torn
  tail.
- The phase report lists the kill points, the offsets used, the repeats, the cut points, and what was not covered. No document
  claims a crash proof beyond that list.

## Consequences
- The recovery claim rests on a real kill with a falsifiable assertion, not on a model of one or on a count.
- A new critical point must add either a kill point or a cut, or the review rejects the slice.
- Power loss and OS-level file corruption stay outside the claim and are listed as such in the phase report.
