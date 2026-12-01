# Idea 2 - the automatic fix loop (spec, for review before any code)

Status: slice 1 BUILT and reviewed (packages/fixloop: digest.js, loop.js, apply.js; tests in tests/fixloop; mutation table
scripts/mutations/p7-post10-fixloop.mjs). Slice 2 BUILT (packages/fixloop/counter.js, the fixloop keys in
packages/tool-runtime/strings.js, the section in packages/tool-runtime/panel.js, exposed to the page as window.ForgeFixLoop).
NOT built, and named as a gap: the loop is not called from the page yet - there is no offer-after-a-failed-check and no chat
bubble wired to it, so "in chat" today means the text producer the chat will draw from, not a drawn bubble.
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
runFixLoop({ check, propose, apply, maxAttempts = 3, attemptMs = 90000, totalMs = 300000, now, log })
  -> { attempts: [...],
       stopped: 'pass'|'repeated'|'refused'|'inconclusive'|'budget'|'max'|'error',
       final: CheckResult }
```
- `check()` returns a CheckResult (the shapes `packages/quality` already validates). The loop never parses output itself.
- `propose(digest, attempt)` returns `{ patch } | { refuse, why }`. In tests it is a fake; in the app it is one model call
  through the existing port, so the loop adds no new transport.
- `apply(patch)` writes the files. In tests it is a fake that can also be made to fail.

### 3.2 Stop rules, in order, each with its own name
1. `judgeCounts(final) === 'pass'` -> stop `pass`. Nothing else can produce a pass.
2. `inconclusive`, `error` or `not-run` -> stop `inconclusive`. **A broken checker is not a failure to fix**: looping on it
   would spend the user's free quota fixing the measurement instead of the code.
3. The digest of this attempt appears ANYWHERE earlier in this run -> stop `repeated`, and say which failure came back.
   Comparing only with the previous attempt misses A, B, A: the loop would spend attempt 3 undoing attempt 2 and call it
   progress. The set of digests seen so far is the check.
4. `propose` refuses -> stop `refused`, with its reason. "No proposer available" is a REFUSAL, not an error: on a machine
   with no local model and no key, the answer is `refused` with the reason `no model available to propose a fix`, because
   nothing broke - there is simply nothing that can propose. `error` is kept for a proposer that throws.
5. The per-attempt or the total wall-clock cap is reached -> stop `budget`, naming which cap and how long it ran. A free
   tier's quota is the user's, and a loop that can outlive a reasonable wait is a way to spend it.
6. `attempts === maxAttempts` (3) -> stop `max`, and report what is still failing, unchanged.

### 3.3 The digest
`digest(result)` = sorted list of failing unit ids plus each one's first normalised error line (paths, line numbers, hashes
and timings stripped), hashed with the repo's existing sha256 helper. Two attempts with the same digest are the same
failure, whatever the diff says. The digest, not the diff, is what the loop compares, and it is compared against every digest
this run has already produced - a proposer that keeps rewriting the same broken line must not look like progress, and a
proposer that alternates between two broken states must not either.

### 3.4 The apply path is the guarded write path
`apply(patch)` is not a free write. It goes through the same guarded tool runtime every other write uses
(`packages/tool-runtime/guarded-run.js`), so the same risk and egress decision is made for a patch as for a tool call, and a
patch that would reach a host the record does not name is refused exactly as a tool call would be. Every applied patch lands
in the ONE attempt trail with its attempt number, so "what did the loop change, and on which attempt" is readable in the panel
rather than inferred from the files. Under `ask-all` (idea 4's default) no preset auto-applies a patch: the loop prepares it,
records it, and waits for the user. A loop that could write under the strictest preset would make that preset meaningless.

### 3.5 The counter
New string keys, in the same table the panel already uses (plain words, both languages):
- `fixloop.attempt`: `المحاولة {n} من {max}` / `Attempt {n} of {max}`
- `fixloop.stopped.pass`: `نجح` / `passed`
- `fixloop.stopped.max`: `وصلنا {max} محاولات والمشكلة لسه موجودة` / `stopped after {max} attempts, still failing`
- `fixloop.stopped.repeated`: `نفس المشكلة رجعت، فوقفنا` / `the same failure came back, so we stopped`
- `fixloop.stopped.budget`: `خلص الوقت المخصص للمحاولات` / `the time set aside for attempts ran out`
- `fixloop.refused.noModel`: `مفيش موديل متاح يقترح إصلاح` / `no model available to propose a fix`
- `fixloop.stopped.inconclusive`: `مش عارفين نقيس النتيجة، فوقفنا` / `the result could not be measured, so we stopped`
- `fixloop.title`: `محاولات الإصلاح` / `Fix attempts`
- `fixloop.stillFailing`: `لسه فاشل: {ids}` / `still failing: {ids}`
- `fixloop.changes.kept`: `التعديلات اللي اتعملت لحد دلوقتي لسه في مكانها` / `the changes made so far are still in place`
Drawn through `textContent`, from the table, like every other panel string. `{max}` in the attempt line and in the `max` stop
line comes from the loop's own result (`maxAttempts` travels with every result), never from a literal in the counter: a counter
that hard-codes 3 keeps saying 3 the day the cap changes.

**The line about changes follows the write, not the stop reason, and it names no attempt.** The per-attempt cap is tested after
the patch is applied, so an attempt that overran its cap has still written its patch; a budget stop therefore never reads as
"nothing changed". The sentence is about every write the run made, not about the last attempt, because the last attempt is often
not the one that wrote: on the main success path attempt 1 fails and writes while attempt 2 passes and writes nothing, and a
refused write can follow a good one. So the line says the changes made so far are still in place, and no sentence in the table
may claim anything about the files - a test walks every `fixloop.*` string in both languages and fails on that claim. A refused
patch that wrote some files before the refusal records what it wrote, so a half-applied patch is visible rather than assumed
away.

The counter is a text producer (`fixLoopLines(result, lang)`, `fixLoopText`), not a renderer: the panel sets the lines it is
handed, and chat can show the same block. `window.ForgeFixLoop` carries it in the tools bundle, so the page reaches it without a
second bundle or a second script tag.

### 3.6 Bounds and money
- Max 3 attempts, hard-coded as the default and clamped to `1..3` whatever the caller passes: a loop that can run ten times
  is a quota drain on a free tier.
- No attempt starts without a `check()` result; the loop never runs a check it did not judge.
- Wall-clock caps: 90 seconds per attempt, 5 minutes for the whole loop, both configurable downward and clamped to those
  maxima. Reaching either is stop reason `budget`, never a silent extra attempt.
- The loop makes no network call of its own. If the proposer is the online port, the existing notice and badge apply
  unchanged, and the loop's record shows which attempts used which provider.

## 4. Decisions taken (reviewer's recommendations, adopted)
- Slice 1 runs the loop only on the user's request. After a failed check the app OFFERS it ("shall I try to fix it?") and
  starts nothing on its own.
- A failed attempt's patch is KEPT, and the state is snapshotted first (idea 3), because reverting blindly hides what the
  proposer tried. The final state is labelled plainly: what still fails, and that the changes the run made are still on disk -
  without saying which attempt made them, because on the success path the last attempt changed nothing.
- No preset auto-applies a patch; under ask-all the loop always waits (section 3.4).

## 5. Tests (named, each fails on the old code)
- `fixloop: a pass stops the loop and only the judge can say pass`
- `fixloop: an inconclusive check stops the loop and is not treated as a failure`
- `fixloop: a digest that repeats any earlier attempt stops the loop (A, B, A)`
- `fixloop: alternating digests A, B, A stop on the third attempt, not after it`
- `fixloop: a refusing proposer stops with its reason`
- `fixloop: an unavailable proposer stops as refused with "no model available to propose a fix", not as error`
- `fixloop: a proposer that throws stops as error`
- `fixloop: three attempts, then stop, with what is still failing`
- `fixloop: maxAttempts is clamped to 1..3`
- `fixloop: the per-attempt cap stops with reason budget`
- `fixloop: the total cap stops with reason budget even when each attempt was short`
- `fixloop: apply goes through the guarded write path and cannot bypass it`
- `fixloop: the counter says "attempt 2 of 3" in both languages, through the string table`
- `fixloop: the max in the counter is the loop's own, not a literal in the counter`
- `fixloop: every stop reason has its own sentence, and Arabic is not English`
- `fixloop: each reason gets its OWN sentence - no two reasons share one`
- `fixloop: an unavailable proposer uses its own sentence, any other refusal keeps its reason`
- `fixloop: an error speaks in the loop's own words, and an unknown stop reason is an error`
- `fixloop: a budget stop after a write that landed does not read as "nothing changed"`
- `fixloop: a run that wrote nothing says nothing about changes`
- `fixloop: a pass after a writing attempt still says the changes are on disk, and blames no attempt for them`
- `fixloop: a refused patch that wrote some files first reports those writes instead of hiding them`
- `fixloop: the last check result is what is reported as still failing, and a pass reports none`
- `fixloop: the lines are plain text a chat can show, in both languages`
- `the fix loop section draws the lines it was handed, in both languages, as text` (tests/tool-runtime/panel.test.js)
- `the built bundle the page loads exposes both globals, with the generated table inside` - extended to `ForgeFixLoop`
## 6. Mutations (each must be killed by the test above it)
`judgeCounts` replaced by `exitCode === 0`; the counter drawn from a literal instead of the table; the max in the counter a
literal three; the budget stop drawn with the pass sentence; a landed write not reported; the still-failing line dropped; the
no-model refusal losing its sentence; a partial write on a refused patch not recorded; the panel not drawing the lines it was
handed; the digest compared only
with the previous attempt (A, B, A survives); the inconclusive branch merged into fail; the clamp removed; the per-attempt and
total caps removed; `apply` called directly instead of through the guarded path; the trail write for a patch removed; an
unavailable proposer reported as error instead of refused; the counter drawn from a literal instead of the table.

Slice 1 r1 notes: (a) "the digest compared on the diff instead of the failures" is NOT expressible in this design: the loop
never sees a diff, it receives only a CheckResult, so there is no diff to compare and the mutation was dropped from the table.
(b) Added rows: slow pass turned into a budget stop; attempt that cannot fit the total budget; repeated reason without the
failing ids; attempt cap not clamped to the total; trail write for a patch removed. (c) The separate "elapsed >= total" check was
removed as dead code (the before-attempt remaining-time check fires first in every case); the table has one total-cap row.

The table refuses to run on a red baseline: a broken test file makes every mutation look killed, and a run that cannot tell a
killed mutation from a broken test proves nothing. (Found the hard way: a syntax error in the new counter test turned a 22/23
run into a false 23/23.)

## 7. Slice 3 - the loop on the page (spec, for review before any code)

Status: not built - this section is the review artifact, and no slice-3 code is written until it is closed. Slice 1 (the
loop) and slice 2 (the counter and its strings) are built and closed.

### 7.1 What exists in the page today, measured
- `app.js:50 parseFiles(t)` is a global: it reads fenced blocks whose info string is `file:PATH` out of a model reply and returns
  `{path, content}[]`, dropping a leading `/` and skipping unsafe keys. It is the app's own convention for model output, used by
  the build and review prompts already.
- `app3.js:45 runCheck(fileMap = files)` is a global `async` function. It runs V5's own static output check over the generated
  files (`checkWeb` for a project with HTML/CSS/JS, `runPy` for `main.py`) and returns one of exactly three shapes: an array of
  `ERROR ...` strings (failures), `[]` (it checked and found nothing), or `null` (it could not check this project at all).
- `core/forge-model-port.js` sets `Forge.modelInvoke({intent})`: the page's one model call. A served result carries `content`;
  a refusal or an unavailable model comes back as a state, not an exception, and the online path keeps its notice and badge.
- `packages/tool-runtime/page-wiring.js` `installToolRuntime` returns the object the panel already uses, with `run`. The fix
  loop's applier (`createFixApplier({runtime})`) writes only through it, so a patch is decided by the same guard as a tool call.
- `core/forge-tools-ui.js` mounts the panel and is loaded right after `core/forge-v6-tools.bundle.js`. The loop's mount goes
  there: no new script tag, no `index.html` change.

### 7.2 The three pieces
1. `packages/fixloop/check-result.js` - `checkResultFromV5(returned, {id, kind})`: `null` -> `not-run` (inconclusive, "the app's
   own check cannot measure this project"), `[]` -> `pass`, a non-empty array -> `fail` with one failure per error line. Anything
   else - not an array, an array of non-strings - is `inconclusive`, never a pass. This is the only place the page's check
   becomes a CheckResult, and it fails closed.
2. `packages/fixloop/propose.js` - `createProposer({modelInvoke, parseFiles, maxFailing})`: one `propose(digest, attempt,
   result)` = ONE `modelInvoke` call whose intent names the failing unit ids and their error lines (capped) and asks for the
   COMPLETE corrected files in `file:PATH` blocks - the convention `parseFiles` already reads, not a new one. The reply's
   `content` goes through `parseFiles`; an empty patch is a REFUSAL with its reason, a non-served state is a refusal with the
   model port's own code as its reason, and a thrown call is an error. It never fetches, never reads a key, and adds no
   transport: the model port is injected.
3. `packages/fixloop/page.js` - `createPageFixLoop({check, propose, apply, lang})` returns `{offer(), run(), last()}`.
   `offer()` returns the question text and starts NOTHING (it calls no check, no model, no write). `run()` performs exactly one
   loop run and returns `{result, lines, text}`. There is no timer, no listener, and no path from mounting the page to a run.
4. The mount in `core/forge-tools-ui.js` builds `Forge.fixLoop` from the pieces the page actually has - `Forge.modelInvoke`,
   `window.parseFiles`, `window.runCheck`, and the installed tool runtime - and draws the run's lines in the panel through
   `renderPanel({fixloop: {lines}})`. If any piece is missing it exposes an object that says why (`fixloop.unavailable` with the
   reason) and offers nothing: a loop that cannot write must not offer to try.

### 7.3 The refusal wrapper (decided)
A refusal shows a translated wrapper line in both languages, with the guarded runtime's own words after it:
- `fixloop.refused.withReason`: `الإصلاح اترفض: {reason}` / `the fix was refused: {reason}`
- The unavailable-proposer refusal keeps its own sentence (`fixloop.refused.noModel`) and is not wrapped.
- `fixloop.offer`: `أحاول أصلحها؟` / `Shall I try to fix it?`
- `fixloop.unavailable`: `الإصلاح التلقائي مش جاهز هنا: {why}` / `the fix loop is not ready here: {why}`
The runtime's reason is not translated, and it is not paraphrased: it is the guard's own sentence about the call it refused.

### 7.4 Bounds, money and the rules that still hold
- The loop runs only when `run()` is called, which only the user's answer to the offer does. Nothing auto-starts after a failed
  check.
- A failed patch is KEPT (section 4): the loop never reverts, and the lines say the changes the run made are still on disk.
- The proposer is one model call through the existing port. Free only: with no local model and no key the call fails closed and
  the loop stops `refused` with `no model available to propose a fix`. No cloud model is added and nothing is spent.
- Every write goes through the guarded runtime, so under ask-all the patch is prepared, recorded, and waits for the user.

### 7.5 Tests (named, each fails on the old code)
- `fixloop: the app's own check becomes a CheckResult, and a null check is never a pass`
- `fixloop: a check that returns something unexpected is inconclusive, not a pass`
- `fixloop: the proposer makes exactly one model call and asks for file:PATH blocks`
- `fixloop: a model answer with no file block is a refusal with its reason, not an error`
- `fixloop: a model that is not served is a refusal carrying the port's own code`
- `fixloop: the page loop offers the question and starts nothing`
- `fixloop: a page run with a failing check then a pass reports attempt 2 of 3 and passed`
- `fixloop: a page run without the guarded runtime refuses to start`
- `fixloop: a refusal reads as the wrapper plus the runtime's own reason, in both languages`
- `the page mount exposes Forge.fixLoop only with every piece present, and says why when one is missing`
- `the page mount never runs the loop on its own` (no call to check, model or write during mount)

### 7.6 Mutations (each must be killed by the test above it)
`null` from the app's check treated as a pass; an unexpected shape treated as a pass; the proposer called twice per attempt; the
proposer writing a patch it did not parse; a non-served model treated as an error instead of a refusal; `offer()` calling
`run()`; the mount running the loop on load; the refusal wrapper dropped; the guarded applier replaced by a direct write.

### 7.7 What this does NOT prove
- V5's own check is a static output check over the generated files, not a test suite: a pass from it means "no errors of the
  kinds it looks for", and the panel must not call that a passing test run.
- The page loop is proven against the real modules with the page's globals stubbed as `page-mount.test.js` already does; no
  browser run is claimed until one is taken.
- The proposer's quality is not proven. The loop bounds how long it can be wrong, not how good it is.


## 8. Effort
Two slices, roughly the size of 9(c): (a) the loop and its digest with a fake checker and a fake proposer; (b) the counter in
the panel and in chat. No V5 file changes; no new transport; nothing leaves the machine in the tests.
