# Post-slice-10 idea specs

Spec only: nothing in this folder is built. Each file states what V6 already has (by file and function, measured), what is
missing, the design, the fail-closed rules, named tests, the mutations that must be killed, and the effort in slices.

Provenance, stated plainly: the ideas themselves came from MY research task (main's relay, 2026-12-01 16:47), not from the
user. What IS the user's own words, quoted with its message id, is the rule every spec must obey - free only, no paid API, no
cloud model, every V5 function kept (`wamid.HBgMMjAxMTMxNTc5NDYzFQIAEhggQUNENkVGODFFQTRBRDE1MEE5OUUwREI3MjlDREEyMDEA`).
So these are proposals that fit his rules, not things he asked for.

| Idea | File | Status | Slices |
| --- | --- | --- | --- |
| 2 - automatic fix loop, max 3, "attempt 2/3" | `IDEA-2-FIX-LOOP.md` | DRAFT r1 | 2 |
| 3 - per-step snapshots with split restore | `IDEA-3-STEP-SNAPSHOTS.md` | DRAFT r1 | 2 |
| 4 - per-action approval presets | `IDEA-4-APPROVAL-PRESETS.md` | DRAFT r1 | 2 |

Not specified here, and not planned:
- Idea 1, a provider registry with priority failover and a custom OpenAI-compatible provider form. Adding any provider beyond
  the free Gemini path, or anything that spends or changes billing, needs the user's explicit approval first. The user's own
  words that bind it: free only, no paid API, no cloud model
  (`wamid.HBgMMjAxMTMxNTc5NDYzFQIAEhggQUNENkVGODFFQTRBRDE1MEE5OUUwREI3MjlDREEyMDEA`).
- Idea 5, a remote runner through GitHub Actions or a Codespace. It uploads the project off the machine, and the standing rule
  is that nothing is uploaded, published or released.

Every spec keeps the same shape of promise: no V5 file edited, nothing leaves the machine in a test, no paid call, and every
new guard carries a named test that fails on the old code plus a mutation row that must be killed.
