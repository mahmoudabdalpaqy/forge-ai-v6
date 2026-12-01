# ADR-P6-05: local offline checks, a scan entry point, two hit kinds, a fixture policy
Status: DRAFT r2 - proposed (revised after two design reviews)
Phase: P6 (Quality Engine)
Supersedes: none

## Context
redact.js exports only `redact`; its patterns are module-local. Discovery's secret rules are skip rules for indexing, so they name the files a scan most needs. Test fixtures are full of fake keys, so "a hit fails" would fail every project with tests.

## Decision
A new scan module exports detect-mode matching over the P2 patterns (redact behaviour unchanged) and returns path, line and rule, never the value. Hit kinds: SECRET-FILE (discovery's names/patterns/dirs/extensions) and CONTENT (a pattern match in a readable file). The scan has its own read path for files discovery skips, under the same containment and size cap, detecting only. Fixture policy: fixture/test/example paths and values on a project-declared recorded allowlist downgrade to warn findings with the reason shown; anything else fails. Dependency hygiene offline: lockfile consistency, no unpinned git/http dependency, no wildcard version, a user-supplied local advisory file only if present; otherwise "no advisory database available" and no vulnerability claim. Static risk patterns are findings. Values never reach logs, the pack or errors.

## Consequences
- Nothing is called secure; the checks can fail a run.
- No network is used.

## r2 additions
- The allowlist is user-owned (actor and reason). A project-declared entry may only downgrade a hit inside a fixture/test/example path, never a production path; every downgrade is listed in the pack with rule and reason.

## Slice 5 as built
- `scan.js`: detect-mode secret scan. It reuses the P2 `redact` unchanged (line-preserving, so a changed line is a hit with its real line number) and classifies the ORIGINAL line coarsely into five rules (secret-file, pem-private-key, url-credentials, secret-assignment, token-or-high-entropy). The classification is approximate; detection is redact's. Values are never returned. SECRET-FILE hits come from discovery's `classifyPath` by name alone. Result unit: rule evaluated, a rule with a failing hit counts as failed. Nothing scanned is inconclusive.
- Allowlist entries are `{path, rule, actor, reason, declaredBy}`. `project` entries downgrade only inside fixture, test or example paths. `user` entries (the helper approval endpoint is a later slice) may downgrade anywhere. Entries without actor, reason or a known declaredBy are ignored and reported. Every downgrade travels with the result. WITHOUT an entry a fixture hit fails (decision: the design's "fixture paths downgrade" needs a recorded entry, so a fake key is never waved through silently).
- `scan-fs.js`: Node-only read path for the scans. Skips node_modules, .git, dist, build and .forge, does not follow symlinks, refuses paths that resolve outside the root, caps file size (null = not scanned, listed), skips binary. Reads to detect; the pure scanners do not keep contents.
- `dependency.js`: offline hygiene over package.json with package-lock.json (lockfile present and consistent with the manifest root, no git/http/file/shorthand source, no wildcard or unbounded range (^ and ~ ranges and ranges with an upper bound are normal and not flagged)) and requirements.txt (pinned with ==). A supplied local advisory list is matched against exact installed versions; without one the result says "no advisory database available: no vulnerability claim is made". Other ecosystems are not covered (inconclusive when nothing supported is found).
- `static-risk.js`: line-based eval, new Function, TLS verification disabled, shell string built from a variable. Fixture paths downgrade to warn. Not a security review.
- Not claimed: the P2 patterns miss a secret in no known shape and under no secret-looking name; nothing here says "secure"; no network lookups; the plan does not yet require these kinds (slice 6 wires the gate and the pack).

## Slice 5 r1 (review)
- Nothing examined now reports counts total 0, so the Q1 inconclusive result validates (secret scan, static gate). Static-gate counts only rules that applied to an examined file.
- The read path survives an unreadable file (listed as unreadable). `skipped` from the read path flows into all three kinds and appears as a not-scanned (or not-examined) finding with its real reason; a pass states how many files were not scanned. A manifest that could not be read fails the dependency check.
- Dependency findings carry the dependency name and a source kind only, never a spec.
- A lockfile whose consistency cannot be checked (no packages root) fails; advisories are not claimed matched when nothing could be compared. Open ranges (1.x, 1.*, x.y, `|| *`) and alias, workspace and patch protocol specs are flagged. `^` and `~` ranges are normal and not flagged.
- Allowlist: actor and reason are trimmed before the check; a path with a `..` segment is never matched or judged by its prefix; ignored-entry findings are reported once per entry.
- Static rules gained globalThis.eval, vm.run*, string timers, Python exec, PHP eval, Function("...") without new. Known misses are listed in the file header (aliasing, computed access, strings built elsewhere).
- Tests pin the real-path containment (an injectable realpath) and the maxFiles cap.
