# The four enforce switches: what turning each one on would do, measured

Written 2026-12-09 by running the code, not by reading the comments. Each switch is a localStorage flag read at call time, and
each is off by default so that the shipped page behaves exactly as V5 does. That is why they are still off, and what it will
take to turn each one on without breaking a working project (his rule: additive only).

Re-run the numbers with `node scripts/measure-broker-refusals.mjs` (the broker half) and the preset counts in
`tests/tool-runtime/enforcement-migration.test.js` (the tool-runtime half). Both are decisions, not executions: no tool's own
run is called, so nothing is written, fetched or run by either.

## forge.broker.enforce - the Policy Broker in front of the tool registry

What it gates: every `Forge.tools.run`, wrapped at registration, plus the helper client, the model gateway and the brain
manager (`core/forge-broker.js`, `wrapAll`). With the flag on, a call is decided by `Forge.brain.permissions.authorize` under
the decider `forge.tools`, and a refusal never reaches the tool.

Measured against the whole V5 registry in one run (`node scripts/measure-broker-refusals.mjs`):

```
BROKER_PROBE tools=82 allowed=0 refused=82 guard=true
BROKER_PROBE_CODES {"E_BROKER_DENIED":82}
risk: read 40, run 33, write 9
reason on every one: Default-deny blocked "<permission>" for brain "forge.tools".
```

So turning it on today refuses 82 of 82 tools, because the default policy grants nothing to the tool decider. It is not a
safety net yet, it is an off switch.

- Owner: P4 (broker), with P5 for the policy table.
- Migration step: grant the three tool permissions (`file.read`, `file.write`, `terminal.execute`) to the `forge.tools`
  decider in the default policy, re-run the probe, and turn the flag on only when the probe reports the same allow set V5
  has today (82 allowed, 0 refused). Until then it stays off.

## forge.toolruntime.enforce - the tool runtime's guarded run path and approval floor

What it gates: `installToolRuntime` (`packages/tool-runtime/page-wiring.js`), which reroutes the page's own `Forge.tools.run`
through the guarded path, installs the record-based egress limits and the approval engine.

Measured over the 83 tool records, for every preset. `ask-all` is the shipped default since 2026-12-10, with one refusal kept
inside it: the 10 plain reads run, the 32 ordinary run and write records ask and are held at the approval surface, and the tools
that run a program or change files on the user's own computer are refused until the opt-out is written, which is the helper tier
and every record whose risk is not a read.

```
ask-all          allow 10 ask 32 deny 41   <- shipped default
ask-all + opt-out allow 10 ask 73 deny  0
deny-dangerous   allow 42 ask  0 deny 41
safe-auto        allow 10 ask 73 deny  0
full-auto        allow 83 ask  0 deny  0
```

An `ask` is not a run: the guard returns `E_TOOL_PENDING_APPROVAL` and the call does not happen (`packages/tool-runtime/guarded-run.js`).
A held call has a place to land now: `packages/approvals/pending-surface.js` draws it in the tools panel and a grant runs that one
call once, which is what let the shipped default move from `deny-dangerous` to `ask-all`. With the opt-out written, the 41 refused
records ask instead, one call at a time, so the release is never a standing permission. With `full-auto` nothing stalls, and the floor still refuses a tool that spends
money, a call to a paid host, an unrecorded tool, and a helper command (helper tiers ask by their own rule).

- Owner: P7 slice 10 (tool runtime), with P6 for the approval surface.
- Migration step, decided 2026-12-09 and revised the same day: build the approval surface FIRST (it is in
  `packages/approvals/pending-surface.js`), then flip the flag. The flip first shipped as `deny-dangerous`,
  because the surface existed but no V5 call reached it yet. It now ships as `ask-all`, which asks about every ordinary call and
  keeps the refusal of the 41 that act on the user's machine, and the opt-out is a stored word
  (`forge.approval.dangerous-tools` = `allow`) a person has to write, not a default. The flag is on unless it is exactly `off`.
  Why the flip is gated on the surface, in the numbers above: with the flag on and no surface, 73 of 83 calls stop and wait for
  an approval nobody can see, which breaks a working project. The other shape considered and rejected was shipping
  `full-auto` as the default preset: it approves all 83, so the page would look enforced while nothing is ever asked, and the
  next person to read it would believe there is a net. An honest off is better than a net that only looks like one.

## forge.policy.enforce - the policy layer (helper paths, egress, resources)

What it gates: `core/forge-policy.js`, wrapping the helper client and `window.fetch`. With it on, every helper path classified
`run` or `write` requires a live paired helper, an unknown path refuses, and egress is limited to the census host table.

Measured effect today: a machine with no paired helper has every `run`/`write` helper path refused (`E_POLICY_NO_BOUNDARY`).
That is most machines, including his.

- Owner: P5 (policy).
- Migration step: a visible sentence in the page when a path is refused for want of a helper, then turn it on. Until the page
  says why a button stopped working, the flag stays off.

## forge.model.enforce - the V6 model port in place of V5's direct provider calls

What it gates: `core/forge-model-port.js`, which installs the local-model gateway and the online fallback modes.

Measured effect today: with no local daemon and no key, every model call comes back refused with a reason and nothing is sent.
V5's own provider calls still work with a key.

- Owner: P7 slice 9 (model port).
- Migration step: the local daemon has to be reachable from the page and the mode has to be chosen by the person (there is a
  settings surface for it). Until then it stays off, and the shipped page keeps V5's model path.

## The rule these four share

None of them is turned on because it is off; each is turned on when the measurement says the shipped page still does everything
it did before, and the switch adds a refusal that only ever blocks what the project already forbids. Where the measurement says
the switch would stop something that works today (the broker at 82 of 82, the tool runtime at 73 of 83), the switch waits for
the work that makes it honest: grants in the first case, an approval surface in the second. The probe is the gate: a
flag goes on when its number matches V5's behaviour, and not before.
