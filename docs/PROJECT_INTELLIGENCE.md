# Project Intelligence (V6 P2)

Claim wording (reviewer-approved form): **Project Intelligence v1: policy-based discovery, line-based JS/TS and Python scanners, in-memory BM25 index with path/line/hash refs, hash-keyed incremental rebuild, pattern-based redaction of known secret shapes. Not an AST, not FTS5, no embeddings.** Keyword retrieval is good; natural-language retrieval is weak (see measurement). No claim of "no secret leakage" or of dependency-graph accuracy.

Pure, injectable modules in `packages/project-intelligence/`. Filesystem access is injected (`fs-node.js` for Node, an in-memory adapter in tests); no cloud, no network, no model.

| Module | Role |
|---|---|
| discovery.js | Walk a project under a policy. Case-insensitive secret names (.env, id_rsa, credentials, tfstate, .htpasswd, kubeconfig, firebase-adminsdk, .aws/.ssh/.kube dirs), key/cert extensions, lockfiles, binaries (extension or NUL byte), min/bundle files, size cap, symlink skip, file cap. build/out/vendor/env/target/obj are skipped only at the project root; node_modules, .git, dist etc. anywhere. Every skip has a reason. |
| fs-node.js | Node adapter: containment via realpath of the TARGET (symlinked dirs cannot escape), strict UTF-8 (invalid encoding is skipped, not mis-decoded). |
| detect.js | Languages, frameworks, toolchain and commands, each with its evidence file. |
| parsers/js.js | Masks comments, strings, templates and regex literals, then recognizes functions, classes + methods, const/let/var (arrow vs value), enum/interface/type/namespace, module.exports/exports.x, multi-line imports, `export ... from`, `export *`, dynamic import(), require(). |
| parsers/py.js | Masks comments and (triple-quoted) strings; def/class with nested `container`, multi-line `from x import (...)`. |
| redact.js | Line-preserving redaction BEFORE tokenizing/excerpting (line numbers always match the real file). |
| index-builder.js | Inverted index (BM25-style + path-token and symbol boosts, query stop words, Unicode tokens incl. Arabic), symbol table, dependency graph, search with path/line/hash refs and a char budget, `verify(path, hash)` (index freshness) and `verifyOnDisk()` (re-reads the file), hash-keyed incremental rebuild whose cache drops deleted files. |

## Honest limits
- Not an AST. Scanners are line/regex based over comment/string-masked text. Regex-literal detection is heuristic. No scope analysis, computed property names, or type-level analysis. Misses are possible; unrecognized code is still text-searchable.
- Not SQLite FTS5 (needs P8 persistence): in-memory index rebuilt on load. No local embeddings. No C#/C++ parsers (spec: "per need"). No file watchers (app-layer concern).
- Python relative imports are not resolved into graph edges. JS/TS resolution covers .js/.mjs/.cjs/.jsx/.ts/.tsx/.json, index files and TS-ESM `./a.js` -> `a.ts`; tsconfig paths and package exports are not resolved. Graph accuracy has not been measured against ground truth.
- Redaction is pattern-based for KNOWN SHAPES: secret-named keys (incl. quoted/JSON/dict/env style, short and spaced values), URL credentials, Bearer/Basic, sk-/github_pat_/ghp_/AKIA/AIza/xox/npm_, Slack webhooks, JWT, ssh keys, PEM blocks, and quoted strings of 16+ characters that are high-entropy with letters and digits. It cannot guarantee a file has no secret (for example an unquoted code identifier-shaped password, or a low-entropy short secret under an unrecognized name). It has false positives (about 500 redactions on this repo: eslint globals named like *ApiKey, test fixtures, 16+ char high-entropy strings such as hashes).
- Incremental rebuild re-parses only files whose content tag changed, but postings are rebuilt from cached tokens each time (linear in file count: 117 ms for 10,000 files with one edit).
- Retrieval measurement: `node scripts/measure-project-intelligence.mjs`, output in docs/TEST_EVIDENCE/P2/measurement.json, query sets in scripts/p2-queries.json. The measurement files are excluded from the index. Reviewer set (12): top-1 6, top-3 8, top-5 9, three misses (also partly tuned on: stop words, path boost and generated-bundle skip were added after seeing it). Builder held-out set (12, run once after tuning): top-1 3, top-3 9, top-5 12. Natural-language queries often rank related files (tests, brain-factory.js, ide-shell.js) above the intended one. The synthetic 50/1000/10000 repos now share a 20-word vocabulary with a rare term per ~4 files; they measure speed and scaling.
- Windows runtime: DEFERRED BY USER (EXCEPTION-001), not tested.
