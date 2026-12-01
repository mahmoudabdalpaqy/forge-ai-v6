# P3 core review round 2 (review of 75c2413 / v6.3-p3-core-r1) - findings and root fixes

Reviewed tree: the reviewer's own overlay, 323/323 tests there. This round is the short list main relayed after the
re-review closed B1-B3 and S1-S9. Each finding was reproduced against 75c2413 before the fix, fixed at the root, and
covered by a named regression test. Tree after this round: ed27f78, tag v6.3-p3-core-r2.

| Finding | Pre-fix behaviour (reproduced) | Root fix | Regression test |
|---|---|---|---|
| R1 crash during the tail-repair append | the repair record is appended; a crash during THAT append leaves two torn lines, and the second one becomes a middle line on the next append, so the run could never be opened again | `verifyLines` skips a RUN of consecutive unparseable lines when a `tail-repair` record follows and continues the chain from it; a fully torn tail is still a repairable `tornTail`; `openRun` ignores a leading `tail-repair` when it looks for `run-created` | journal-run: "review R1: a crash DURING the repair append leaves two torn lines and still opens" |
| R2 `complete(id, outputs)` accepted anything | an output key outside the task's `writes` was recorded as a real output, and a non-string hash was accepted into the checkpoint | `complete` validates every output key with `scopeContains(scope, file)` against `task.writes` and requires string hashes; a violation throws `E_CONTRACT_INVALID` and leaves the run unchanged | journal-run: "review R2: complete() refuses output paths outside the task writes and non-string hashes" |
| R4 blank torn line | a trailing blank line survived as a record separator and corrupted the journal after the next append | `readLines()` returns `{lines, blankTail}`; a trailing blank line triggers the same repair-on-open path (rewrite, or a `tail-repair` record on append-only storage); `repairedTails` counts only repairs this instance performed, so opening twice is idempotent | journal-run: "review R4: a trailing blank line is repaired on open and cannot corrupt the next append" |
| R5 `canonical` encoded exotic objects | `Date`, `Map`, `Set`, typed arrays, boxed primitives and regexes were hashed as their own enumerable properties, so two different values could share a hash | `canonical` refuses any object whose tag is not `[object Object]`/`[object Array]` and any object carrying symbol keys | journal-run: "review R5: canonical refuses Map, Set, typed arrays, boxed values and symbol keys" |
| R8 purity guard missed re-exports | `export { x } from './y.js'` and `export * from './y.js'` were not checked, so a planning module could reach outside its layer | the guard checks `ExportNamedDeclaration` and `ExportAllDeclaration` sources like imports; a self-check runs it on synthetic sources so a future refactor cannot silently drop a node type | planning-boundaries: the self-check test on synthetic sources |

Docs (R3, R6, R7 and the deny-list gaps) are stated in docs/PLANNING.md: a finished task is not re-run when its read
inputs change afterwards; the scheduler is sized for tens of tasks (about 1.2 s at 400, 9 s at 800, roughly cubic);
`src/[id].tsx` is refused as a glob; and the purity gate is a deny-list that does not catch `Math['random']()`, `Intl`,
`console`, `Buffer`, `URL`, `TextEncoder` or constructor-chain escapes.

Gates on ed27f78: npm test 323/323, check:syntax 161 files, lint 0 new (tsc 93 / eslint 6 baselined), build, check:dist,
verify-p1-findings - all PASS. The UI slice was rebased onto this commit afterwards and the same gates pass on it
(331/331 with the UI tests).
