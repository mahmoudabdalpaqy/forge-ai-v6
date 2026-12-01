# P7 slice 10 - the tool runtime at scale (design for review, r1)

Status: DRAFT r1, for review before any code. Nothing here is built yet.
Goal: the app can hold 200 or more tools without the model's context, the permission model or the UI collapsing, and with
no V5 file edited. The user's words (2026-12-01 16:17, wamid...M0VCMDc1QjQyM0EwRTJGQUY1RjJERQA=): "خلى فيه امكانية اضافه
ادوات كتيره زى ما كنا عايزين 200 اداة او اكتر" - make it possible to add many tools, 200 or more.

## 1. What exists today, measured, not assumed
- `core/forge-tools.js` (V5, untouched): `register(def)` with id, args, desc, risk; kill switches, health, groups,
  `describe()`, rule-based `select(text, {max})`. The registry is an id-keyed object plus an order array; I found no cap.
- 82 tools are registered in the desktop preview build, 16 of which reach the internet (web.read, wiki.*, hn.top,
  stack.search, images.search, crossref.search, pypi/npm.info, github.*, weather.now, currency.rates, wandbox.run).
- The tool record has no egress field: a tool that calls fetch is a raw egress site the P5 census records per file, not a
  per-tool decision.
- `core/forge-broker.js` (P4, flag `forge.broker.enforce`, off by default) puts one decision in front of `Forge.tools.run`,
  on a risk -> permission map, fail-closed.
- The model path now has modes (ADR-P7-09). `local-only` today means "no MODEL egress"; a tool that ships code to
  wandbox.run is still egress, so the mode as written does not mean what its name says.

## 2. The spec's own rule (grounding)
The V6 spec says, in the local-only rule: any network connection from the app or from the EXECUTION TOOLS must be blocked
by default. That settles the question this design would otherwise have to ask the user: tool egress is denied by default,
per tool, and a tool that needs the network says so in its record and is enabled only by an explicit per-tool decision.

## 3. Design
### 3.1 A declarative tool record, with the runtime's table authoritative
- Every tool carries a record: `id`, `args` schema, `risk` (read/write/run), `capability` (what it needs: files, shell,
  network, browser), `egress: {needs: boolean, hosts: string[]}`, `description` (bounded), `group`, `tier`
  (built-in / imported), and a `provenance` string.
- The runtime's own table is authoritative. An imported manifest may only NARROW what the runtime allows: it can set a
  smaller egress host set, never a larger one; it can raise risk, never lower it; it cannot add a host outside the fixed
  set. A manifest that tries to widen is refused at load with a named code, and the refusal is on the record.
- Load-time validation: duplicate ids refused, unknown args types refused, a description over the cap refused, an egress
  record with a host outside the fixed set refused.

### 3.2 Egress, per tool, per mode
- `local-only` blocks tool egress as well as model egress. That is the spec's rule and it closes today's gap where
  wandbox.run ships code out under a mode called local-only.
- `fallback-online` and `online-only` do not open tool egress by themselves. Tool egress is a separate per-tool switch with
  its own fixed host set, and the tool record is what names the hosts. A tool with `egress.needs` and no enabled switch is
  refused with `E_TOOL_EGRESS_DENIED`, before its implementation runs.
- A model being online never implies a tool may go online: the two decisions stay separate, because they leak different
  things (the conversation vs the user's code and files).

### 3.3 A tool failure is never a model stop
- A denied-egress tool, a missing helper, a tool that throws: each is a TOOL result with its own code. It must never
  surface as `E_NO_LOCAL_MODEL` or any model code, and never cause a fallback to the online model. Pinned by a test that
  runs the fallback classifier over a tool failure and asserts it does not fall back.

### 3.4 Retrieval instead of a full dump
- `describe()` currently renders every enabled tool. At 200 tools that is roughly 8-12k tokens of tool list on every call,
  which exceeds even a generous online budget and is hopeless on the conservative local profile.
- Retrieval stays lexical and local: the existing `select(text, {max})` ranking, extended with a token budget, so the
  described subset fits the profile. Top-k (default 12, configurable) and a hard cap on described characters.
- No embedding retriever that calls a provider in this slice. If one is ever wanted, it is egress and gets the fixed-host
  treatment, not a quiet exception.

### 3.5 Descriptions are untrusted text
- A tool description is data written by whoever wrote the tool, not an instruction. It is never promoted to a system
  message or a systemInstruction; it goes into a delimited block with a per-description length cap and the block says what
  it is.
- This matters more at 200 tools, where an imported manifest is the easy way in.

### 3.6 UI
- The tool panel shows, per tool: tier, risk, egress (and hosts when it has any), enabled state, and the count of enabled
  tools against the total. A second view shows exactly which descriptions were sent on the last call, so "what the model
  saw" is inspectable.

## 4. Slices, each with its own gate and review
- 10(a) Manifest and validation: the record shape, load-time validation, the narrow-only rule, the runtime table as the
  authority. No behaviour change for existing tools: 82 records derived from the current registry, validated, and a test
  that the derived set matches the live registry exactly.
- 10(b) Egress per tool per mode: the per-tool switch, the fixed host set, `E_TOOL_EGRESS_DENIED`, local-only blocking tool
  egress, and the census gaining a per-tool egress row instead of only per-file sites.
- 10(c) Retrieval and budget: lexical top-k with a token budget, the described-subset record, the tests that 200 synthetic
  tools stay inside the budget, and the model's prompt measured against the profile.
- 10(d) UI and the "what was sent" view.
- Cross-cutting test from the start: a tool failure never classifies as a model stop (3.3), because that is the one place
  where the two new subsystems can hurt each other.

## 5. Not claimed
- That 200 tools are all useful, or that any particular one works against its real service. The count is the user's target,
  not a measured requirement.
- That the registry's current health checks are meaningful at 200 tools: health per tool is a separate question, and 10(a)
  will say what it can and cannot verify.
- Any change to V5 files: the design is additive, and if a V5 edit ever turns out to be unavoidable it is named and
  justified before it is made.

## 6. Open questions for the reviewer
1. Should the per-tool egress switch live in the broker (one decision point) or beside the registry (per-tool record)? The
   design above puts the record beside the registry and the DECISION in the broker, so there is still one decision point.
2. Is top-k 12 the right default, or should it be the smaller of 12 and what the profile's budget allows after the system
   prompt? The design says the second, with 12 as the ceiling.
3. The spec's local-only wording covers "execution tools". Does it also cover a tool that only reads a local file? The
   design reads it as network only, and says so.
