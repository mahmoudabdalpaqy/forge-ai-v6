# Idea 4 - per-action approval presets (spec, for review before any code)

Status: DRAFT r1, spec only. Nothing here is built.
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
- `full-auto`: allows everything the registry permits for that record. It still cannot: widen a record's host list, run a
  tool whose kill switch is off, spend money, or reach a host the record does not name. Those stay `deny` whatever the preset.

### 3.2 What no preset can ever do
- **Money.** A call that spends (a paid endpoint, a booking, a purchase) is `deny` under every preset. There is no preset
  that authorises spending; that needs the user's word each time, as it does now.
- **Widen.** `decide` reads the record and may only narrow. A `full-auto` allow is still bounded by `record.egress.hosts`,
  `record.capabilities` and the kill switches.
- **Be set by anyone but the user.** The preset is a setting the user changes in Settings. A model reply, a tool call and an
  imported manifest cannot write it: the setter is reachable only from the settings surface, the same rule the model port's
  mode follows.
- **Be silent.** Every `allow` a preset makes without asking lands in the attempt trail with the preset's name and the rule
  that matched, so the panel's "what happened" is complete. An auto-allow with no record is the failure this feature must not
  have.

### 3.3 Changing the preset
- A change is journaled: from, to, when.
- Going from a looser preset to `ask-all` takes effect on the next call, not on reload.
- `full-auto` cannot be selected as a default by the app, a manifest or a migration; it starts unselected on a fresh profile,
  and the settings row says in plain words what it will stop asking about.

### 3.4 The words (string table, both languages)
- `preset.title`: `إذن الأدوات` / `Tool permissions`
- `preset.askAll`: `يسألني قبل أي حاجة` / `Ask me before anything`
- `preset.safeAuto`: `يشتغل لوحده في المشروع بس` / `Work on its own inside the project only`
- `preset.fullAuto`: `يشتغل لوحده في كل حاجة` / `Work on its own everywhere`
- `preset.autoAllowed`: `اشتغل لوحده: {tool}` / `ran on its own: {tool}`
- `preset.denied.money`: `ده بيصرف فلوس، فلازم موافقتك` / `this spends money, so it needs your approval`

## 4. What this spec does not decide
- Whether `safe-auto` should also allow `run` for commands on an allowlist (npm test, lint). Recommendation: not in the
  first slice; a command allowlist is its own design.
- Where the preset lives for the helper: the helper's own window approval stays exactly as it is. A preset governs the app's
  tools, not the helper's approval of a shell command on the user's computer.

## 5. Tests (named)
- `presets: ask-all asks for every write and every run`
- `presets: safe-auto allows a project write and asks for a write outside the project`
- `presets: safe-auto asks for anything with egress, and for every run`
- `presets: full-auto still denies a host the record does not name`
- `presets: no preset allows a money-spending call`
- `presets: a preset cannot be set by a manifest, a model reply or a tool call`
- `presets: every auto-allow appears in the trail with its preset and rule`
- `presets: switching to ask-all takes effect on the next call`
## 6. Mutations
`full-auto` bypassing the host list; the money rule removed; the trail write removed for auto-allows; the preset setter exposed
on the tool runtime; `safe-auto` turning a deny into an allow.

## 7. Effort
Two slices: (a) `decide` as a pure function with the trail write, judged by a fake registry and the real records; (b) the
settings row and the panel line, both languages. No V5 file edited; the helper's approval path untouched.

## 8. Not in this spec
Idea 1 (a provider registry with priority failover and a custom OpenAI-compatible provider form) is NOT specified here and is
not planned: adding any provider beyond the free Gemini path, or anything that spends or changes billing, needs the user's
explicit approval first.
