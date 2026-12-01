# Idea 2 - the automatic fix loop (spec, for review before any code)

Status: DRAFT r1, spec only. Nothing here is built.
Requirement source: main's relay of a research task (2026-12-01 16:47, item 2): "auto test/lint fix loop, max 3 attempts,
'attempt 2/3' in the UI". No user message names this feature; the user's standing rules that bind it are his own words:
free only, no paid API, no cloud model (`wamid.HBgMMjAxMTMxNTc5NDYzFQIAEhggQUNENkVGODFFQTRBRDE1MEE5OUUwREI3MjlDREEyMDEA`),
and every V5 function preserved.

## 1. What exists today, measured
- `packages/quality/index.js`: the closed vocabulary - `STATES` (pass, fail, error, not-run, inconclusive), `KINDS`
  (test, typecheck, lint, build, e2e, click-test, secret-scan, dependency, static-gate), `UNITS`, and `judgeCounts`, which
  never returns a pass by default: zero executed units is inconclusive, exit 0 with parsed failures is inconclusive, a
  truncated output without surviving verdict lines is inconclusive.
- `packages/quality/run-check.js`: `runCheck(spec, deps)` produces a CheckResult through an adapter, with a helper runner and
  an output cap. It runs nothing on its own; the adapter does.
- `packages/quality/gate.js`: `qualityGate(plan, pack, tree, opts)`, `runWithRepeats(spec, deps, opts)` (repeats for
  flakiness), `applyAnywayRecord` (an "apply anyway" is a recorded decision, not a silent pass), `v5GateToResult`.
- `packages/tool-runtime/guarded-run.js` + `page-wiring.js`: one attempt trail per installation, per-call allowed/denied,
  and the panel already reads it.
- `packages/planning/run.js`: runs plan steps and keeps a snapshot of task outputs.
So the judge, the runners and the record exist. The loop that would USE them does not.

## 2. What is missing
1. A loop driver: run the check, decide from the judged state, hand the failures to a proposer, apply the proposal, run again,
   stop at 3 - and never spin on the same failure.
2. A failure digest: what "the same failure" means, so attempt 3 is not attempt 2 again.
3. A visible counter: "attempt 2/3" in the panel and in chat, from the string table, in both languages.
4. The refusal rules: what the loop does when the check itself is broken (inconclusive), when the proposer refuses, and when
   the same digest returns.

## 3. Design
### 3.1 The loop is pure; everything it touches is injected
`packages/fixloop/loop.js`:

```js
runFixLoop({ check, propose, apply, maxAttempts = 3, now, log })
  -> { attempts: [...], stopped: 'pass'|'max'|'same-failure'|'inconclusive'|'refused'|'error', final: CheckResult }
```
- `check()` returns a CheckResult (the shapes `packages/quality` already validates). The loop never parses output itself.
- `propose(digest, attempt)` returns `{ patch } | { refuse, why }`. In tests it is a fake; in the app it is one model call
  through the existing port, so the loop adds no new transport.
- `apply(patch)` writes the files. In tests it is a fake that can also be made to fail.

### 3.2 Stop rules, in order, each with its own name
1. `judgeCounts(final) === 'pass'` -> stop `pass`. Nothing else can produce a pass.
2. `inconclusive`, `error` or `not-run` -> stop `inconclusive`. **A broken checker is not a failure to fix**: looping on it
   would spend the user's free quota fixing the measurement instead of the code.
3. The digest of this attempt equals the previous attempt's -> stop `same-failure`, and say which failure repeated.
4. `propose` refuses -> stop `refused`, with its reason.
5. `attempts === maxAttempts` (3) -> stop `max`, and report what is still failing, unchanged.

### 3.3 The digest
`digest(result)` = sorted list of failing unit ids plus each one's first normalised error line (paths, line numbers, hashes
and timings stripped), hashed with the repo's existing sha256 helper. Two attempts with the same digest are the same
failure, whatever the diff says. The digest, not the diff, is what the loop compares - a proposer that keeps rewriting the
same broken line must not look like progress.

### 3.4 The counter
New string keys, in the same table the panel already uses (plain words, both languages):
- `fixloop.attempt`: `المحاولة {n} من {max}` / `Attempt {n} of {max}`
- `fixloop.stopped.pass`: `نجح` / `passed`
- `fixloop.stopped.max`: `وصلنا 3 محاولات والمشكلة لسه موجودة` / `stopped after 3 attempts, still failing`
- `fixloop.stopped.sameFailure`: `نفس المشكلة رجعت، فوقفنا` / `the same failure came back, so we stopped`
- `fixloop.stopped.inconclusive`: `مش عارفين نقيس النتيجة، فوقفنا` / `the result could not be measured, so we stopped`
Drawn through `textContent`, from the table, like every other panel string.

### 3.5 Bounds and money
- Max 3 attempts, hard-coded as the default and clamped to `1..3` whatever the caller passes: a loop that can run ten times
  is a quota drain on a free tier.
- No attempt starts without a `check()` result; the loop never runs a check it did not judge.
- The loop makes no network call of its own. If the proposer is the online port, the existing notice and badge apply
  unchanged, and the loop's record shows which attempts used which provider.

## 4. What this spec does not decide
- Whether the loop runs automatically after a build or waits for the user's word. Default in this spec: it starts only when
  the user asked for a fix or the mode says build-and-fix, never on its own after a plain answer.
- Whether a failed attempt's patch is kept or reverted before the next attempt. Recommendation: keep, and snapshot the state
  first (idea 3), because reverting blindly hides what the proposer tried.

## 5. Tests (named, each fails on the old code)
- `fixloop: a pass stops the loop and only the judge can say pass`
- `fixloop: an inconclusive check stops the loop and is not treated as a failure`
- `fixloop: the same digest twice stops before attempt 3`
- `fixloop: a refusing proposer stops with its reason`
- `fixloop: three attempts, then stop, with what is still failing`
- `fixloop: maxAttempts is clamped to 1..3`
- `fixloop: the counter says "attempt 2 of 3" in both languages, through the string table`
## 6. Mutations (each must be killed by the test above it)
`judgeCounts` replaced by `exitCode === 0`; the digest compared on the diff instead of the failures; the inconclusive branch
merged into fail; the clamp removed; the counter drawn from a literal instead of the table.

## 7. Effort
Two slices, roughly the size of 9(c): (a) the loop and its digest with a fake checker and a fake proposer; (b) the counter in
the panel and in chat. No V5 file changes; no new transport; nothing leaves the machine in the tests.
