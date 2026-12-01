# Project Intelligence (V6 P2)

Pure, injectable modules in `packages/project-intelligence/`. Filesystem access is injected (`fs-node.js` for Node, an in-memory adapter in tests); no cloud, no network, no model.

| Module | Role |
|---|---|
| discovery.js | Walk a project under a policy: ignored dirs, lockfiles, secret-named files (.env, keys, pem), binaries, size cap, symlink skip, file cap. Every skip is reported with a reason. |
| detect.js | Languages, frameworks, toolchain and commands, each with the evidence file. |
| parsers/js.js, parsers/py.js | Textual symbol/import/export extractors with line numbers (JS/TS, Python). |
| redact.js | Pattern-based secret redaction applied to all text BEFORE tokenizing, parsing and excerpting. |
| index-builder.js | Inverted index (BM25-style), symbol table, dependency graph, search with path/line/hash references and a character budget, `verify(path, hash)` freshness check, hash-keyed cache for incremental rebuilds. |

## Honest limits
- Not an AST. Parsers are line-based scanners; they miss dynamically generated declarations and multi-line edge cases.
- Not SQLite FTS5. The V6 spec names FTS5; it needs the P8 persistence layer. This is an in-memory index rebuilt on load. Local embeddings are not implemented (optional in the spec).
- C#/C++ parsers are NOT implemented (spec: "per need"). Files of those types are still text-searchable.
- Python relative imports are not resolved into graph edges; JS/TS relative imports are.
- Incremental indexing re-parses only files whose hash changed, but postings are rebuilt from cached tokens each time (linear in file count, measured below). File watchers are not part of the pure module (to be wired by the app layer).
- Redaction catches known token shapes and secret-looking assignments (key/token/password/secret names). It cannot guarantee every possible secret. It also produces false positives (61 redactions on this repo, mostly test fixtures and detection patterns).
- Retrieval accuracy: see `docs/TEST_EVIDENCE/P2/measurement.json`, regenerate with `node scripts/measure-project-intelligence.mjs`. Real repo: 9 hand-labeled queries, 7 at rank 1, 8 in top 3, 1 miss. The synthetic small/medium/large (50/1000/10000 files) use unique tokens per file, so 100% top-1 there shows scaling and speed, not difficulty.
- Windows runtime: DEFERRED BY USER (EXCEPTION-001), not tested.
