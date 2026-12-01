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

## 7. Slice 3 - the loop on the page (spec r3, for review before any code)

Status: BUILT and sent for review (packages/fixloop/check-result.js, propose.js, page.js; the `project.write` tool; the offer
surface in packages/tool-runtime/panel.js and the mount in core/forge-tools-ui.js). Slices 1 (the loop) and 2 (the counter) are
built and closed. r3 answers the reviewer's seven findings and the three that followed; three corrections found while building
are recorded at the end of this section.

### 7.1 What exists in the page today, measured
- **The project is an in-memory map, not the disk.** `app.js:18` holds `files` (persisted by `save()`, drawn by `render()` at
  `app.js:141`), and the app's check reads that same map: `app3.js:45 runCheck(fileMap = files)`. The tool `fs.write`
  (`tools/pc-tools.js:14`) is tier `pc` and goes through the helper to the real disk, so a patch written with it would never
  appear in the map the check reads or in the preview. That is why slice 3 adds a page-local write tool instead (7.2.1).
- **Undo is a stack of whole-file-map snapshots.** `snaps` (`app.js:18`), the Undo button pops one (`app.js:144`), and the
  second-opinion path pushes one before it writes (`app3.js:61`): `snaps.push(JSON.parse(JSON.stringify(files)))`, then write,
  `save()`, `render()`. Slice 3 follows that precedent exactly.
- **The app's check is not a static scan.** `checkWeb` assembles the project into one page and RUNS it in a sandboxed iframe
  (`sandbox='allow-scripts'`, `app2.js:65-66`) for 3000 ms, collecting `console.error` and window errors as `ERROR ...` lines
  (`app2.js:81`); it returns `null` when there is no page at all. The Python path runs `main.py` in Pyodide (`runPy`,
  `app2.js:31`) and `runCheck` returns the whole output on failure (`app3.js:45`). So a loop run EXECUTES the model's code, up
  to three times.
- `app.js:50 parseFiles(t)` reads fenced `file:PATH` blocks out of a model reply into `{path, content}[]`, skipping unsafe keys.
- `core/forge-model-port.js` sets `Forge.modelInvoke({intent})`, the page's one model call; a served result carries `content`, and
  a failure comes back as a state with a code (`packages/model/contract.js` CODES: refused `E_NO_LOCAL_MODEL`,
  `E_CLOUD_DISABLED`, `E_ONLINE_HOST_REFUSED`, `E_NON_LOOPBACK`...; unavailable `E_DAEMON_UNREACHABLE`, `E_HEALTH_FAILED`,
  `E_CORS`, `E_STREAM_TIMEOUT`, `E_ONLINE_UNAVAILABLE`; unverified `E_EMPTY_ANSWER`, `E_TRUNCATED`...).
- `installToolRuntime` returns the object the panel uses, with `run`; `createFixApplier({runtime, toolId})` writes only through
  it. `core/forge-tools-ui.js` mounts the panel and `index.html` loads it right after the tools bundle: no new script tag.

### 7.2 The pieces
**7.2.1 A page-local write tool, `project.write`.** Registered additively in `tools/web-tools.js` (the file
`scripts/generate-tool-records.mjs` already scans, so the record is generated and the drift test keeps them in step): tier
`browser`, risk `write`, args `{path: string, content: string}`, no network, and a `run` that writes into the map the check
reads: `const m = Forge.state.getFiles(); const had = Object.prototype.hasOwnProperty.call(m, path); const before = m[path];
m[path] = content; try { save(); } catch { restore the entry exactly; return a refusal } render();`. The loop's applier is
`createFixApplier({runtime, toolId: 'project.write'})`, so a patch lands in `files`, the preview and the check all see it, and
Undo restores it. `fs.write` is never used by the loop.

What `project.write` refuses, all as a refusal and never a partial write:
- a path that is empty, absolute, carries a `..` segment, or is not a string;
- a prototype-family key - `__proto__`, `constructor`, `prototype` - the same family `UNSAFE_KEYS` already names
  (`core/forge-storage.js:7`) and `parseFiles` already drops (`app.js:50`);
- content that is not a string. The size limit is the registry's own, not a second one here: `checkArgs`
  (`core/forge-tools.js`) refuses a string argument longer than **20,000 characters**, so a cap in this tool would be dead code.
  The proposer refuses a file that large BEFORE the write (7.2.3), so a person reads a named limit and a reason, not
  "argument too long";
- a write whose `save()` throws. `save()` (`app.js:23-31`) writes `localStorage` with no try/catch, so a large file can throw
  AFTER the map was mutated. `project.write` puts the entry back exactly as it was - the previous content, or no key at all if
  there was none - and refuses with `the file was not saved`. The map is never left holding a change that is not persisted.

**7.2.2 `packages/fixloop/check-result.js`** - `checkResultFromV5(returned, {id, kind})` maps the app's own return shape and
nothing else:
- `null` -> `not-run` (inconclusive: the app could not check this project), never a pass.
- `[]` -> `pass`, with the meaning V5 gives it: the project ran in the sandbox with no `ERROR` lines.
- a non-empty array of strings -> `fail`, one failure per line.
- an array whose strings are all empty or whitespace -> `inconclusive` (the Python path can return `['']`; an empty output is not
  a failure to fix and not a pass).
- anything that is not an array -> `inconclusive`.
- **A non-string entry inside the array is dropped, and the remaining lines are judged.** `['ERROR a', 42]` is one failure, not
  an inconclusive result and not two: the app's own check builds these lines from `console.error` and window errors, so a number
  or an object in the list is noise from a producer bug, not a verdict, and it must not stop the loop from fixing the real line.
- `['']` and whitespace-only entries are dropped by the same rule, and an array left with nothing is inconclusive (above).
Nothing here can produce a pass by accident.

**7.2.3 `packages/fixloop/propose.js`** - `createProposer({modelInvoke, parseFiles, files, maxChars = 70_000})`:
- What it sends: the files the failing lines name (an `ERROR` line that contains a path present in the map), and when no line
  names a file, the whole project - in the `--- path ---` block convention the app already uses for its own model calls
  (`ctx()`, `app.js:80`, called at `app3.js:55`), capped at 70,000 characters in total. The cap is on what is sent, not on what
  is read.
- **It refuses where `ctx()` omits, deliberately.** `ctx()` keeps its reply under its cap by replacing a file it cannot fit with
  `--- path --- (omitted, too large)`; that is right for a conversation, where a model can still answer about the rest. The
  proposer must WRITE those files, so a file it cannot send whole makes the proposal a refusal naming the file, its size and the
  cap. A model that never saw the file would rewrite it from its own guess.
- **A file that cannot be sent is a refusal, not a guess.** If the files the failures name do not fit the cap, or the project
  does not fit when no line names a file, `propose` refuses with a reason naming the size and the cap. It never sends a
  truncated file body: a model that rewrote half a file would "fix" it by deleting the rest.
- One `propose` = ONE `modelInvoke({intent})` call. The intent names the failing ids and their error lines (capped at 5 lines,
  each capped like the digest's), asks for the COMPLETE corrected files in `file:PATH` blocks, and says to change only what is
  needed.
- The reply's `content` goes through the injected `parseFiles`. No block -> refusal (`nothing usable came back`). A non-served
  state -> a refusal carrying the port's own code, and the whole no-model family (`E_NO_LOCAL_MODEL`, `E_CLOUD_DISABLED`,
  `E_ONLINE_HOST_REFUSED`, `E_NON_LOOPBACK`, `E_DAEMON_UNREACHABLE`, `E_HEALTH_FAILED`, `E_CORS`, `E_STREAM_TIMEOUT`,
  `E_ONLINE_UNAVAILABLE`) becomes `NO_PROPOSER`, which has its own translated sentence. Every other code (`E_CONTEXT_BUDGET`,
  `E_CANCELLED`, `E_EGRESS_DENIED`, `E_MODEL_MISMATCH`, `E_EMPTY_ANSWER`...) is a refusal that keeps its own reason inside the
  wrapper. A thrown call is an error, as in slice 1.

**7.2.4 `packages/fixloop/page.js`** - `createPageFixLoop({check, propose, apply, snapshot, lang})` returns
`{afterCheck, offer, run, last}`.
- `afterCheck(result)` records the last CheckResult. It is the only thing that can make an offer appear.
- `offer()` returns the question text and starts NOTHING: no check, no model call, no write, no snapshot.
- `run()` performs exactly one loop run and returns `{result, lines, text}`. Before its FIRST write it calls `snapshot()` exactly
  once (not once per attempt): one snapshot per run, matching the undo stack's whole-map unit and the collab precedent.
- No timer, no listener, no path from mounting the page to a run.

**7.2.5 The mount and the offer surface** in `core/forge-tools-ui.js`: the panel gets a fix-loop section that shows the question
and ONE button, both languages, drawn only when the last check result is a failure - no offer after a pass, no offer before any
check. Pressing that button is the only way `run()` is ever called. The mount builds `Forge.fixLoop` from the pieces the page
actually has (`Forge.modelInvoke`, `window.parseFiles`, `window.runCheck`, `Forge.state.getFiles`, the installed tool runtime,
the snapshot helper); if one is missing it exposes an object that says which one and offers nothing.

### 7.3 Strings (decided wording)
- `fixloop.offer`: `أحاول أصلحها؟ ده هيشغّل المشروع عشان يتأكد` / `Shall I try to fix it? This runs the project to check it.`
  The second half is not decoration: a loop run executes the model's code in the sandbox.
- `fixloop.offerAction`: `أصلحها` / `Fix it`
- `fixloop.refused.withReason`: `الإصلاح اترفض: {reason}` / `the fix was refused: {reason}` - wrapper in both languages, with the
  guard's or the project's own words after it.
- `fixloop.refused.noModel` keeps its own sentence and is not wrapped.
- `fixloop.unavailable`: `الإصلاح التلقائي مش جاهز هنا: {why}` / `the fix loop is not ready here: {why}`

### 7.4 Bounds, money and the rules that still hold
- The loop runs only when the user presses the button. Nothing auto-starts after a failed check.
- A failed patch is KEPT (section 4); the lines say the changes the run made are still on disk; Undo is one snapshot back.
- The loop adds no provider and no transport: its one call per attempt goes wherever the page's port already goes. The app's
  providers are free tiers, the port is local-only by default, and with no local model and no key the call fails closed and the
  loop stops `refused` with `no model available to propose a fix`. No cloud model is added, nothing is spent, no key is read.
- One network fact the loop inherits and does not add: a PYTHON project's check loads the Pyodide runtime from a CDN the first
  time (`app2.js:30`, V5's own behaviour). It fetches a runtime, never a model, and the offer says the project will be run.
- Every write goes through the guarded runtime on a `write`-risk tool, so a patch is decided by the same guard as a tool call.
  The approval presets are idea 4 and are NOT built: today the consent is the button press itself, and when the presets land
  (idea 4) `ask-all` will make the loop prepare and wait instead of writing on that press.

### 7.5 Tests (named, each fails on the old code)
- `project.write: it writes the map the check reads, and refuses a path it must not write`
- `project.write: it refuses a prototype-family key (__proto__, constructor, prototype) and leaves the map untouched`
- `project.write: a save() that throws puts the entry back exactly and refuses, so nothing unpersisted is left in the map`
- `project.write: content above the named cap is refused with the cap in the reason`
- `fixloop: the app's own check becomes a CheckResult, and a null check is never a pass`
- `fixloop: an all-empty Python output is inconclusive, not a pass and not a failure`
- `fixloop: a check that returns something unexpected is inconclusive, not a pass`
- `fixloop: the proposer makes exactly one model call, sends the files the failures name, and asks for file:PATH blocks`
- `fixloop: a file too large to send makes the proposal a refusal naming the cap, not a truncated file`
- `fixloop: a model answer with no file block is a refusal with its reason, not an error`
- `fixloop: every no-model code becomes the translated no-model sentence, and a project refusal keeps its own reason`
- `fixloop: the page loop offers the question and starts nothing`
- `fixloop: a page run with a failing check then a pass reports attempt 2 of 3 and passed`
- `fixloop: a page run takes exactly one snapshot, before its first write, whatever the number of attempts`
- `fixloop: a page run without the guarded runtime refuses to start`
- `the page mount offers the fix only after a failed check, and a pass offers nothing`
- `the page mount never runs the loop on its own`

### 7.6 Mutations (each must be killed by the test above it)
The app's `null` treated as a pass; an all-empty array treated as a pass; an unexpected shape treated as a pass; the proposer
called twice per attempt; the proposer sending a truncated file instead of refusing; a no-model code treated as an error; a
project refusal unwrapped; `offer()` calling `run()`; the mount offering after a pass; the snapshot taken per attempt instead of
per run; the snapshot taken after the first write; `project.write` writing the real disk tool instead of the map; `project.write` accepting a prototype-family key; a `save()`
failure leaving the mutated entry in the map; the content cap removed; the guarded
applier replaced by a direct write.

### 7.6a Corrections found while building (recorded, not hidden)
- **The file-size cap is 20,000 characters, not 2,000,000.** `core/forge-tools.js` `checkArgs` refuses a longer string argument
  before the tool runs, so a bigger cap in `project.write` would be dead code. The tool has none, the proposer refuses at 20,000
  with the number in the reason, and a test pins both the registry's refusal and the proposer's.
- **`page.js` refuses an applier that is not already the guarded one.** Its own wrapper marks the applier it hands the loop as
  guarded, so without this check it would launder a plain `write` into the loop's write path. The constructor throws instead, and
  a test pins it.
- **The offer's producer is the app's own check, watched rather than changed.** The mount reroutes `window.runCheck` (the same
  technique the tool runtime already uses to reroute `Forge.tools.run`), calls the original with its own arguments, returns its
  answer untouched, and records the verdict after it. No V5 file is edited for it.

### 7.7 What this does NOT prove
- **A loop run executes the model's code.** `checkWeb` runs the assembled project in a sandboxed iframe for up to 3 seconds
  (`app2.js:65-66,81`), and the Python path runs `main.py` in Pyodide (`app2.js:31`, which loads Pyodide from a CDN on first
  use). A pass means "it ran 3 seconds in the sandbox with no `ERROR` lines", and nothing more: not a test suite, not a proof the
  app does what it says.
- V5's HTML check keeps only lines matching `/^ERROR/`, so ordinary console output is dropped: a project that logs an error with
  `console.log` is not caught. The Python path returns the whole output on failure, and an empty output is inconclusive by
  design.
- The page loop is proven against the real modules with the page's globals stubbed, as `page-mount.test.js` already does. No
  browser run is claimed until one is taken.
- The proposer's quality is not proven. The loop bounds how long it can be wrong, not how good it is.

## 8. Effort
Two slices, roughly the size of 9(c): (a) the loop and its digest with a fake checker and a fake proposer; (b) the counter in
the panel and in chat. No V5 file changes; no new transport; nothing leaves the machine in the tests.
