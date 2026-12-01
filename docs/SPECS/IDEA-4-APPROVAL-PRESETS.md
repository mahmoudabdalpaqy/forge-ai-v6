# Idea 4 - per-action approval presets (spec, for review before any code)

Status: r2. Slice 1 (the preset, the rule engine and the spending marker) is BUILT; slice 2 (the settings row and the panel
line) is not. Corrections made while building are in section 9.
Requirement source: main's relay of a research task (2026-12-01 16:47, item 4): "per-action approval presets (Ask all /
Safe auto / Full auto)". Binding user rules: nothing spends money without his word, no paid API or cloud model, V5's own
approval behaviour is preserved, and the helper's "you approve every command" default is not weakened by a preset.

## 1. What exists today, measured
- `packages/tool-runtime/records.generated.js` + `manifest.js`: every tool has a `risk` (read, write, run), `capabilities`
  and `egress {needs, hosts}`; an imported manifest may only narrow.
- `packages/tool-runtime/guarded-run.js`: one attempt trail per installation, a per-call `allowed`/`denied` decision with a
  record, timeouts, and no path that lets a non-2xx read as an answer.
- `core/forge-broker.js` (V5): every helper effect method is brokered; the human's channel (`approve`, `kill`, `pair`,
  `revoke`) passes through unbrokered by design.
- `core/forge-policy.js` (V5): flag-gated egress policy, capability report, resource caps, execution boundary.
- V5 helper approval: commands are approved in the helper window by default, or in the app if the helper was started with
  `--approve ui`.
So: the DECISION POINT exists and records every call; what is missing is a standing, user-chosen RULE that decides before the
call instead of asking each time.

## 2. What is missing
1. Three named presets with exact, testable meanings.
2. A pure decision function between the record and the call.
3. A guarantee that a preset can never widen what a record allows, never touch money, and is never changed by a model, a
   manifest or a tool call.
4. A record of everything a preset allowed without asking, in the same trail the panel already reads.

## 3. Design
### 3.1 The presets, exactly
`packages/approvals/preset.js`:
```js
decide({ record, call, preset, scope }) -> { decision: 'allow'|'ask'|'deny', why }
```
- `ask-all` (the default, and what V5 does today): every call that is not read-only and local asks. Reads with no egress run
  without asking, as they do today.
- `safe-auto`: allows reads with no egress, and writes inside the project folder. Asks for: any write outside the project
  folder, any `run` (a command), any tool whose `egress.needs` is true. Denies nothing that `ask-all` would allow - it only
  replaces some ASKS with ALLOWS, it never removes an ask.
- `full-auto`: allows everything the registry permits for that record - the app's own tools, within each record's own limits.
  It still cannot: widen a record's host list, run a tool whose kill switch is off, spend money, or reach a host the record
  does not name. Those stay `deny` whatever the preset.
  **It does not touch the helper.** The computer helper asks before every command on the user's computer, in the helper window
  (or in the app only if the helper was started with `--approve ui`). No preset changes that, and the Settings row says so in
  one plain line: `preset.fullAuto.helper`: `أوامر الجهاز لسه بتسأل` / `commands on your computer still ask`.

### 3.2 The spending marker - what the money rule actually reads
A rule that says "no preset authorises spending" is only worth what it can read, so the record gets a field:

- **Where the cost is declared.** In the tool's own definition in `core/forge-tools.js` (`register(def)`), as
  `def.spends: true`, next to `risk` - so the person writing the tool states it where the tool lives, not in the approval
  layer. `recordFromDefinition` in `packages/tool-runtime/manifest.js` carries it into the record mechanically, and the
  manifest schema gains the same field (`validateRecord`/`validateManifest`), narrow-only as below.
- **The generated table gains it too.** `packages/tool-runtime/records.generated.js` is rebuilt by
  `scripts/generate-tool-records.mjs`, and `tests/tool-runtime/manifest.test.js` already regenerates the table from the live
  registry and fails on any drift. That test becomes the guard that `spends` cannot be dropped from the table or added to a
  record by hand: the field arrives by regeneration, and a hand edit fails the existing test with its existing message.
- `record.spends: true|false` on every record; `false` only when the tool has no way to spend.
- The manifest validator treats it as narrow-only in the one direction that matters: a manifest may SET `spends: true` on its
  own record, and can never clear it on a built-in - an imported record that narrows `web.read` inherits `spends: true` if the
  built-in has it, and a manifest that omits the field on a spending built-in keeps it true.
- A second, independent net: a fixed deny-list of paid hosts. It is NOT written freehand - it is pinned to the model port's
  own fixed provider host set, `ONLINE_PROVIDER_HOSTS` in `packages/model/online-transport.js` (today exactly
  `generativelanguage.googleapis.com`), plus the payment hosts the app knows about. A test asserts every host in
  `ONLINE_PROVIDER_HOSTS` is in the deny-list, so adding a provider host to the port without adding it here fails the test
  instead of silently widening what a preset may reach. A call to a denied host is `deny` even if a record forgot to mark
  itself.
- `decide` reads both and returns `deny` with `why: 'spends'`. There is no preset, and no setting, that authorises spending:
  that needs the user's word each time, as it does now.

### 3.3 The project-write boundary, resolved
`safe-auto` allows "writes inside the project". That phrase needs a rule, not a feeling, so `decide` takes a resolved path:

- **Which filesystem.** Two, judged separately. V5's virtual files (`Forge.state.files`, keys that are already project-relative
  paths) are judged by normalising the key: `a/../b` collapses to `b`, a leading `/` or a drive letter is refused, and a
  resolved path outside the project root is refused. The helper's real paths on the user's computer are judged by the helper's
  own roots, which the helper already enforces - the app passes the resolved absolute path and the helper re-checks it, so a
  preset in the page cannot talk the helper into a path outside its root.
- **Escapes.** `..` that climbs out, an absolute path outside the root, a Windows drive letter or UNC path, and a symlink
  that resolves outside the root are each `ask` at best and `deny` when the resolution cannot be trusted.
- **Unresolvable.** A path that cannot be normalised (empty, a NUL byte, a control character, a relative path with no root)
  is `deny` with `why: 'unresolvable'`. Failing closed here costs nothing; guessing does.

### 3.4 What no preset can ever do
- **Widen.** `decide` reads the record and may only narrow. A `full-auto` allow is still bounded by `record.egress.hosts`,
  `record.capabilities` and the kill switches.
- **Be set by anyone but the user.** The preset is a setting the user changes in Settings. A model reply, a tool call and an
  imported manifest cannot write it: the setter is reachable only from the settings surface, the same rule the model port's
  mode follows.
- **Be silent.** Every `allow` a preset makes without asking lands in the attempt trail with the preset's name and the rule
  that matched, so the panel's "what happened" is complete. An auto-allow with no record is the failure this feature must not
  have.

### 3.5 Changing the preset
- A change is journaled: from, to, when.
- Going from a looser preset to `ask-all` takes effect on the next call, not on reload.
- `full-auto` cannot be selected as a default by the app, a manifest or a migration; it starts unselected on a fresh profile,
  and the settings row says in plain words what it will stop asking about.

### 3.6 The words (string table, both languages)
- `preset.title`: `إذن الأدوات` / `Tool permissions`
- `preset.askAll`: `يسألني قبل أي حاجة` / `Ask me before anything`
- `preset.safeAuto`: `يشتغل لوحده في المشروع بس` / `Work on its own inside the project only`
- `preset.fullAuto`: `كل اللي التطبيق يقدر يعمله` / `Everything the app can do`
- `preset.autoAllowed`: `اشتغل لوحده: {tool}` / `ran on its own: {tool}`
- `preset.denied.money`: `ده بيصرف فلوس، فلازم موافقتك` / `this spends money, so it needs your approval`
- `preset.denied.path`: `المسار ده برّه المشروع` / `that path is outside the project`
- `preset.denied.unresolvable`: `المسار ده مش مفهوم` / `that path cannot be read`

## 4. Decisions taken (reviewer's recommendations, adopted)
- No `run` allowlist in the first slice: a command allowlist is its own design and gets its own spec.
- The helper's approval is unchanged by every preset, and the Settings row says so (section 3.1). A preset governs the app's
  own tools within each record.

## 5. Tests (named)
- `presets: ask-all asks for every write and every run`
- `presets: safe-auto allows a project write and asks for a write outside the project`
- `presets: safe-auto asks for anything with egress, and for every run`
- `presets: full-auto still denies a host the record does not name`
- `presets: every record marked spends is denied under all three presets, and the manifest validator cannot clear the marker`
- `presets: a paid host is denied even when the record forgot to mark itself`
- `presets: the deny-list contains every host in ONLINE_PROVIDER_HOSTS, so the two cannot drift`
- `presets: spends travels from the tool definition through recordFromDefinition into the generated table, and the existing regeneration test fails on a hand edit`
- `presets: a preset cannot be set by a manifest, a model reply or a tool call`
- `presets: every auto-allow appears in the trail with its preset and rule`
- `presets: switching to ask-all takes effect on the next call`
- `presets: a path that climbs out with .. is asked at best and denied when it cannot be trusted`
- `presets: an absolute path outside the project is asked under safe-auto, never allowed` (3.3's rule - ask at best - governs;
the earlier wording here said denied)
- `presets: a symlink resolving outside the project is denied`
- `presets: an unresolvable path is denied with why 'unresolvable'`
- `presets: a helper path outside the helper's root is denied even under full-auto`
- `presets: the Settings row states that the helper still asks, in both languages`
## 6. Mutations
`full-auto` bypassing the host list; the money rule removed; the `spends` marker clearable by a manifest; `spends` dropped
from `recordFromDefinition`; the paid-host net removed; the paid-host list unhooked from `ONLINE_PROVIDER_HOSTS`; the path resolver skipping `..` normalisation; the unresolvable branch turned into an allow; the trail write removed
for auto-allows; the preset setter exposed on the tool runtime; `safe-auto` turning a deny into an allow; the helper-still-asks
line removed from the Settings row.

## 7. Effort
Two slices: (a) `decide` as a pure function with the trail write, judged by a fake registry and the real records; (b) the
settings row and the panel line, both languages. No V5 file edited; the helper's approval path untouched.

## 8. Not in this spec
Idea 1 (a provider registry with priority failover and a custom OpenAI-compatible provider form) is NOT specified here and is
not planned: adding any provider beyond the free Gemini path, or anything that spends or changes billing, needs the user's
explicit approval first.

## 9. What slice 1 changed, and what building it corrected
Built: `packages/approvals/preset.js` (`PRESETS`, `PAID_HOSTS`, `resolveProjectPath`, `decide`, `createPresetEngine`), the
`spends` field through `recordFromDefinition` and the manifest validator, the regenerated table, `tests/approvals/preset.test.js`
(23 tests) and `scripts/mutations/p7-post10-approvals-s1.mjs` (37 rows, all killed).

- **The registry-side `spends` field was dead code and is not there.** The generator captures the definition object passed to
  `register()`, so a field stored on the registry's frozen tool never reaches the table. The marker travels definition ->
  `recordFromDefinition` -> generated table, which is the path a test can see. A mutation row proved this: dropping the registry
  field changed nothing, which is what dead code looks like.
- **`builtin.spends || record.spends` on an accepted record was a second cap.** The refusal above it already guarantees the two
  are equal, so the `||` could never do work; it is now `record.spends === true`.
- **The generated file is now compared as text.** `buildTable()` is exported and both the CLI and a test use it, so the committed
  table cannot be a hand edit that happens to deep-equal the registry. Before this, the CLI's own write path was untested.
- **A helper call is judged on its real path too.** `call.realPath` (the path after the helper followed a link) is resolved and
  refused when it lands outside the root, which is how the symlink rule is enforced without reading a filesystem in a pure module.
- **No live tool spends today** (`TOOL_RECORDS` has 83 records, all `spends: false`), and that is stated in a test rather than
  hidden: the floor is proven on records that ARE marked, and on the paid-host net, so the day a tool declares `spends: true` the
  deny is already in place. The paid list is pinned exactly, provider hosts included.
- **The product's voice is Fusha.** Main's register decision (2026-12-01 22:19): the UI is what Mahmoud shows and sells, and his
  branding rule is Fusha for anything published; colloquial is for chat with him. The snapshot row was rewritten in Fusha in the
  same pass, and "align the rest of the panel to the same register" is a later pass, not this one.

## 10. Slice 2 built, and what main changed about the helper
Built: the run path consults `decide` before the fetch and before the executor (`packages/tool-runtime/guarded-run.js`), deny is
`E_TOOL_DENIED` with its reason, ask is `E_TOOL_PENDING_APPROVAL` and does NOT run, held in `pending()` with a counter id and a cap
of 50. `packages/approvals/words.js` gives every reason a plain sentence in both languages; a denial says it will not run and never
offers an approval, because a deny has no route to one. `page-wiring` passes the engine through and exposes `pending()`.

**The helper rule changed (main, 2026-12-01 22:51).** Holding every pc-tier record was wrong: 56 of 83 records run on the user's
computer, and a coding agent that asks before every file read is not a product anyone uses. What `safe-auto` means for the helper
now, and what the tests and mutation rows pin:
- helper read inside the project: allowed under safe-auto and full-auto, asked under ask-all;
- helper read outside the project: asked under safe-auto, allowed under full-auto;
- helper command: asked under safe-auto, allowed under full-auto;
- helper write: asked under safe-auto at this point, and allowed inside the project by the correction in section 12 (a helper
  write outside the project stays asked under safe-auto, like any outside write);
- a path that cannot be resolved, or a real path after a link that lands outside the root, is refused under every preset;
- the money floor is untouched: a spending record or a paid host is denied before any of this is read.

**The floor's own boundaries, in this spec's words.** The decision is only live when the tool runtime is installed, which is
`forge.toolruntime.enforce` on; with the flag off, `Forge.tools.run` is V5's own and no preset is consulted. Two boundaries are
known and are not closed here: a reference to `Forge.tools.run` taken BEFORE the runtime was installed still points at the
unguarded function, and a tool that ignores the fetch the guard configured reaches the network without the egress check. Slice 3
must not assume either is closed.

**The setter's authority.** `packages/approvals/settings.js` mints the capability, owns `forge.approval.preset` and is the only
writer. Until the settings row ships, nothing mints one in the page, so the app is fixed at ask-all: that is the honest wording
and it is what the app does.

## 11. Slice 3 built: the settings row, the held calls, and the answers
- `packages/approvals/settings.js` is the only writer: it mints the capability, owns `forge.approval.preset`, writes it only after
  the engine accepted the change, and hands out the engine (not the capability). A store that cannot be read or written fails
  closed to ask-all.
- `packages/tool-runtime/panel.js` draws the permission row (`[data-forge-presets]`): three presets, the one in force marked
  `data-current="1"`, a sentence for what that preset still asks for, and the line that says what a preset does not touch. It also
  draws the held calls (`[data-forge-pending]`): each with its id, its plain sentence and the two answers, and the line for what
  the last answer did.
- The guard answers a held call exactly once: `resolvePending(id, 'grant'|'refuse')` removes the entry and runs it on grant. A
  grant is one call, never a standing permission; a replay of the same id is `E_PENDING_UNKNOWN`.
- `tests/browser/presets-panel.playwright.mjs` proves it in the real page at 380px in both languages: the row, a choice written
  to the store, a real `project.write` held, granted (and it actually wrote), then held again and refused (and it did not).

## 12. Slice 3, the reviewer's blocking defect: the words and the rule, and a grant that re-reads the record
The reviewer's verdict on `87cb11f` was that the row's sentences described behaviour the engine did not have. Both sides were
wrong, and both are corrected here.

**The rule: the project folder is the sandbox for writes too.** Under `safe-auto` a helper write inside the project now runs on
its own, with `why: 'project-write'` - the same reason the app's own write gets. Before this, `tier: 'pc', risk: 'write'` asked
while the identical write through the app ran, so whether a write prompted depended on which tier happened to handle it. A helper
command still asks under `safe-auto`, a path outside the root still asks, and anything that leaves the machine asks from either
tier: `egressNeeds || callHosts.length` is computed once as `leavesMachine` and read by both branches. Money is untouched.

**The words: one sentence, one preset, and every claim decided.** Each preset's sentence is written as the truth about that
preset and no other, and `PRESET_SENTENCES` in `packages/tool-runtime/strings.js` is the same sentence broken into clauses, each
naming the calls it is about and the outcome it promises. `tests/approvals/sentences-vs-engine.test.js` runs every clause through
`decide()` for a local read, a helper read inside, a write inside (app and helper), a write outside, a command, an egress read
and a spending record, and fails when the engine answers differently. It also holds the drawn string to exactly its clauses,
keeps the three sentences distinct, and requires any clause that says something asks while the engine allows it to name the helper
as the one asking. The full-auto sentence says what is true - everything the tool permits runs, and the helper window still asks
before it runs a command, which is the helper's ask and not the app's.

**Money is a standing line, not a clause.** `preset.moneyLine` is drawn under every preset, so a user on ask-all reads it too;
the sentence table never promises anything about money, and the test checks the spending record against the money line's claim
under all three presets.

**A grant re-reads the record.** `resolvePending(id, 'grant')` used to run the held call with an unconditional allow. It now goes
through `grantedDecision`, which re-runs `decide()` with `preset: 'full-auto'` and the record as it is at answer time: a tool
switched off while its call waited does not run (`why: 'switched-off'`), a host list that stopped reading is refused
(`why: 'bad-hosts'`), and money stays refused. A grant is one call, never a standing permission, and it is not a way past the
record either.

**The known limit, in this spec's words.** `resolvePending` is reachable from page code, so it is a convention and not a boundary,
exactly as `settings.js` says about its own surface: any script in the page can call it, just as it can call the registry itself.
No later slice may lean on it as a boundary.
