# P7 slice 10 - the tool runtime at scale (design for review, r2)

Status: DRAFT r2, for review before any code. Nothing here is built yet.
Goal: the app can hold 200 or more tools without the model's context, the permission model or the UI collapsing, and with
no V5 file edited.

Requirement, cited by its resolvable id: user message `wamid.HBgMMjAxMTMxNTc5NDYzFQIAEhgWM0VCMDc1QjQyM0EwRTJGQUY1RjJERQA=`
(2026-12-01 16:17:16, +201131579463): "خلى فيه امكانية اضافه ادوات كتيره زى ما كنا عايزين 200 اداة او اكتر" - make it
possible to add many tools, 200 or more. That number is his target, not a measured requirement, and nothing in the V6 spec
names a tool count.

## 1. What exists today, measured
- `core/forge-tools.js` (V5, untouched): `register(def)` with id, args, desc, risk; kill switches, health, groups,
  `describe()`, and rule-based `select(text, {max})` which is lexical retrieval already. The registry is an id-keyed object
  plus an order array. No cap exists.
- 82 tools are registered in the desktop preview build, 16 of which reach the internet (web.read, wiki.*, hn.top,
  stack.search, images.search, crossref.search, pypi/npm.info, github.*, weather.now, currency.rates, wandbox.run).
- Description budget, measured by the reviewer: 82 descriptions are 5,979 characters, about 1,661 tokens, roughly 20 tokens
  per tool. 200 tools at that rate is about 4,051 tokens; 12 retrieved tools is about 243 tokens. So the earlier draft's
  "8-12k tokens" was wrong in the safe direction, and the real numbers change the design: a full 200-tool dump is not an
  automatic budget failure for every profile, but it is already 1.3x the conservative 3,072-token online budget, and it
  grows with the conversation. Retrieval is still the design, for a smaller reason than the draft claimed.
- The tool record has no egress field: a tool that calls fetch is a raw egress site the P5 census records per file, not a
  per-tool decision.
- `core/forge-broker.js` (P4, flag `forge.broker.enforce`, OFF by default and passing straight through when off) puts one
  decision in front of `Forge.tools.run` on a risk -> permission map.

## 2. Why tool egress is denied by default
The draft leaned on a sentence it attributed to the V6 spec; that sentence is not in the tree, so the design does not rest
on it. It then leaned on the user's 01:38:46 message as authority for "no cloud model, no cloud fallback" - but he narrowed
that himself the same day: at 15:35:31 (`wamid.HBgMMjAxMTMxNTc5NDYzFQIAEhggQUM3Mjg3QjU4MTdCRTcyMjIxNkE2MTUzNTRBQUFFNTYA`) he
kept the online models and cancelled the V5 cloud-removal slice, and at 15:36:08
(`wamid.HBgMMjAxMTMxNTc5NDYzFQIAEhggQUM4RUI4RUE3NDA0OEJBNjhDQzFCRDY0QzYzODJFNzUA`) he asked for an automatic online fallback
when the local model is down. The durable part of the 01:38 instruction is narrower: no paid API, and the app keeps working
with no external attempt when it can.

So the default-deny for TOOL egress rests on two things that are actually in the record:
- Our own app-level local-only proof. The model path proves zero external attempts. A tool that ships code to wandbox.run
  under a mode called `local-only` makes that proof false for the app as a whole. That is a defect whatever any sentence
  says, and it is the strongest reason here.
- His permission was about the MODEL, never about tools. The 15:36 permission to fall back online when the local model is
  down is a statement about model inference; it says nothing about a tool sending his code, his files or his prompts to a
  third party. Treating the two as one permission would be inventing an approval he never gave.

If the reviewer wants the spec doc itself in the tree for slice 10, say so and I will add it; until then this section is
the justification.

## 3. Design
### 3.1 A declarative tool record, with the runtime's table authoritative
- Record: `id`, `args` schema, `risk` (read/write/run), `capability` (files / shell / network / browser), `egress`
  `{needs: boolean, hosts: string[]}`, `description` (bounded), `group`, `tier` (built-in / imported), `provenance`.
- The runtime's table is authoritative. An imported manifest may only NARROW: a smaller host set, a higher risk, a subset of
  capabilities. It cannot widen a host set, cannot lower a risk below the built-in value, cannot add a capability the
  built-in does not have, and cannot introduce an unknown capability at all. Each violation is a named refusal at load.
- A NEW imported id has no built-in row to narrow, so its hosts are checked against the fixed host set the runtime's own
  records reach (E_TOOL_HOST_OUTSIDE_CEILING at load), and again at the fetch in 10(b). A record that says needs:false and
  names hosts is refused as inconsistent.
- Load-time validation also refuses duplicate ids, unknown arg types, and a description over the cap.
- The 82 records are GENERATED from the live registry, not typed by hand, and a test asserts the generated set equals the
  live registry exactly (ids, risk, args keys). A tool added to V5 without a record fails that test.

### 3.2 Egress is enforced where the fetch happens
- The denial lives in the run path itself and is ALWAYS on, independent of `forge.broker.enforce`. The broker adds approval
  on top; it is not the thing that denies.
- A tool does not get the page's `fetch`. It gets a wrapped fetch that knows the tool's record: a host outside the record's
  set is refused with `E_TOOL_EGRESS_DENIED` before the socket, and in `local-only` mode every host is refused, because
  that mode means no network, tools included.
- The census records the host actually contacted per tool call, not just the per-file site, so "which tool talked to what"
  is in the evidence rather than inferred.
- A model being online never opens tool egress: the two decisions stay separate, because they leak different things.

### 3.3 A tool failure is never a model stop
- A denied-egress tool, a missing helper, a tool that throws: each is a TOOL result with its own code. Tested against the
  REAL fallback classifier with the REAL tool-failure shape, asserting it does not fall back.
- Also pinned: a tool failure inside a turn that was served online must not bump `onlineFailures` and must not emit
  `model:online-failed` - those belong to the model path, not to tools.

### 3.4 Retrieval and the budget
- The described subset is `min(12, what the budget allows)`. The budget comes from the SAME resolved profile the request is
  planned against (`forge.model.onlineWindow` / `onlineMaxOutput` for the online path, the local profile for local), minus
  the system prompt and the conversation so far.
- Whole descriptions are dropped by rank until the subset fits. Never truncate mid-description: a half-sentence description
  is worse than a missing tool.
- `describe()` RECORDS the subset it actually sent, so the "what was sent" view reads the record rather than recomputing it
  (a recomputation can drift from what the model saw).
- Retrieval stays lexical and local: the existing ranking, no embedding retriever calling a provider. If one is ever
  wanted, it is egress and gets the fixed-host treatment.

### 3.5 Descriptions are untrusted text
- A description is data written by whoever wrote the tool. It is never promoted to a system message or systemInstruction;
  it goes in a delimited block with a per-description length cap, and the block says what it is.
- The rendered line carries an egress marker (a small "net" tag) whenever the tool has `egress.needs`, so a description
  that says "reads a page" cannot quietly sit next to one that says "runs your code locally".

### 3.6 UI
- Per tool: tier, risk, capability, egress and hosts, enabled state. Header: enabled count against total.
- A "what was sent" view reads the describe() record: exactly which descriptions went out on the last call, and which were
  dropped for budget.
- File-reading tools are marked as feeding the conversation, because that is what makes the notice's "contents and paths of
  files this task has read" sentence true.

## 4. Slices, each with its own gate and review
- 10(a) Manifest and validation: record shape, generated 82, equality test, narrow-only rule, named refusals.
- 10(b) Egress enforcement: the wrapped fetch, always-on denial, local-only blocking all tool egress, the census gaining a
  per-tool-call host row.
- 10(c) Retrieval and budget: min(12, budget), whole-description dropping, the describe() record, 200 synthetic tools inside
  the budget.
- 10(d) UI and the "what was sent" view, egress markers.
- Cross-cutting from the start: 3.3, the tool-failure classification tests, because that is where the two subsystems can
  hurt each other.

## 5. Not claimed
- That 200 tools are all useful, or that any one works against its real service. The count is his target.
- That per-tool health is meaningful at 200 tools: 10(a) says what it can and cannot verify.
- Any V5 edit. If one ever turns out to be unavoidable, it is named and justified before it is made.

## 6. The three open questions, answered per the review
1. Where the denial lives: in the run path, always on, independent of `forge.broker.enforce`; the broker adds approval on
   top. (Section 3.2.)
2. Top-k: `min(12, budget allows)`, budget from the same resolved profile as the request, subtract system prompt and
   conversation, drop whole descriptions by rank, never truncate, record the dropped ones. (Section 3.4.)
3. Does "local-only" cover local file reads: no. Local-only means network. File-reading tools are marked in the panel as
   feeding the conversation, which is what the notice already claims. (Section 3.6.)
