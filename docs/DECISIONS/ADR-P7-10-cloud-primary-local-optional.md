# ADR-P7-10: the free cloud model is the primary path, and a local model is optional and off

Status: **ACCEPTED** 2026-12-10 20:00 EET, by the user's own decision (WhatsApp, relayed by the main agent): the local model
needs a stronger machine than he has, so there is no local-model install on his work PC; the free cloud model becomes the
primary path, and any local option stays strictly optional and off by default. Nothing may be built that requires installing
software on that PC.

## Context

P7 built a local-only runtime first: the gateway refuses rather than reaching a cloud provider, the transport refuses anything
but a loopback host, and the app picks a default local model from the machine's reported RAM
(`packages/tool-runtime/local-model-status.js`, `pickDefaultModel`). That was the right default while a local model was
expected to be the product's engine.

The machine the app will actually run on settles it. It is an HP ProDesk 400 G7: i5-10500, 12 GB, integrated UHD 630 and no
discrete GPU, a 119 GB system SSD, domain-joined and reporting itself as monitored (`docs/LOCAL_MACHINE.md`). The numbers are
enough for a 7B model to fit in memory, and not enough for it to be fast: every token would be a CPU token on six cores. The
user's decision is that this machine is not the target for a local model at all.

## Decision

1. **The free cloud model is the primary path.** A fresh install starts with the free cloud providers in a fixed order
   (`packages/tool-runtime/provider-defaults.js`, `CLOUD_FIRST` = gemini, groq, openrouter), each with an empty model name so
   the provider's own live list decides, and the app tries them in that order.
2. **A local model is optional, off, and last.** The local row is the final entry, `on: false`, and the app never turns it on.
   Its model name is still filled in for the machine, so a user who wants it turns on one switch and does not have to guess a
   tag. `localIsOptional()` states the rule and `tests/tool-runtime/provider-defaults.test.js` pins it.
3. **Nothing the app ships asks anyone to install software.** The local route stays in the tree and stays tested, but it is
   unreachable unless the user installs a daemon themselves and turns the row on. No installer, no bundled runtime, no first-run
   download.
4. **The local runtime's own guarantees are unchanged.** In `local-only` mode the gateway still refuses instead of reaching a
   cloud provider; the transport still refuses a non-loopback host. Making the cloud primary does not loosen any of that: the
   local path is exactly as closed as it was, and it is simply not the path a fresh install takes.

## Consequences

- The app works out of the box with one free API key, on a machine that cannot run a local model at all.
- The local-model sentences on screen (the RAM note, the light/large choice) only appear when a daemon answers and the model is
  on disk, so a user without one never reads a claim about a local model he does not have.
- `docs/LOCAL_MACHINE.md` keeps the machine's real numbers as the record of why, and records this decision instead of a plan to
  measure a local run on that PC.
- The P10 qualification row that needs "a real local model on the user's own machine" is now measured against the cloud path,
  or labelled a harness run; it cannot be claimed from this box either way.
- If the user later gets a machine with a GPU and asks for the local path, the work is already there: turning the row on and
  measuring tokens per second is the whole task.
