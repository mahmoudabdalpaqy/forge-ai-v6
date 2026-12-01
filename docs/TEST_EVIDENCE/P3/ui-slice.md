# P3 UI slice - what was built, what was tested, what the screenshots are

Branch `p3-ui`, rebased onto the fixed core (ed27f78) and merged into master as one commit. Additive only: new files,
a new tab, a new bundle, two script tags, and gate wiring. No V5 file was rewritten and no V5 function was removed
(ADR-005).

## What it adds
- `packages/planning-ui/sha256.js` - a small SHA-256 so a run's recorded output hashes are real hashes, not fabricated values.
- `packages/planning-ui/controller.js` - holds the spec, task drafts, plan and durable run; persists through an injected
  storage; every call is guarded so a refusal becomes a visible notice instead of a crash.
- `packages/planning-ui/panel.js` - the panel. Safe DOM only: every node is `createElement`, every string is
  `textContent`; no `innerHTML`, no `eval`, no string-built markup (asserted by a test that scans the panel root).
- `packages/planning-ui/browser-entry.js` - `mountPlanningPanel({ window, document, Forge })`, `localStorage` when it is
  usable and an in-memory map otherwise.
- `core/forge-v6-planning-ui.js` - classic-script loader: mounts into `#plan-host`, registers the module, and on any
  failure sets `Forge.v6PlanningError` and records the error while V5 keeps running. `window.FORGE_V6_DISABLE = true`
  keeps the panel out entirely.
- `core/forge-v6-planning.bundle.js` - the esbuild output (second target in `scripts/build-v6-core.mjs`), so a plain
  `<script>` can load the ESM packages under `file://`.
- `index.html` - one nav button, one section, one host div, two script tags. `scripts/script-files.txt`,
  `scripts/gen-eslint-config.mjs`, tsconfig and package.json test globs are wired so the new code is inside every gate.

## Tested (tests/planning-ui, 3 tests; plus the architecture boundary test)
- The panel mounts into its own tab, the real nav click switches tabs and leaves the V5 tab handler working, and V5
  state (`Forge.state.files`, `Forge.state.hist`) is untouched by a full spec -> plan -> run pass.
- The whole flow through the panel's own buttons: title, requirement, assumption confirm/reject, clarification
  answer, spec version commit (and the refusal when nothing changed), tasks, plan build, run start, step, done, reload
  from the same storage with the journal still verified and `t1` still done.
- `FORGE_V6_DISABLE` keeps the panel out and leaves V5 running.
- The title field follows the spec when it changes outside the field (a reload), and a refresh never overwrites the
  field the person is typing in.
- Boundary test: `packages/planning-ui` may import `packages/planning` and `packages/contracts` and nothing else; the
  panel performs no raw `innerHTML` write.

## Screenshots (real pixels, real build)
`p3-ui-plan-spec.png` and `p3-ui-plan-run.png` are produced by `node docs/TEST_EVIDENCE/P3/ui-shot.mjs` after
`npm run build`: it copies `dist/index.html`, appends one driver script that dismisses the app's own how-it-works
dialog, clicks the app's own Plan tab, and drives the real bundle (spec, tasks, plan, run, done) - then screenshots
with headless Chrome at 1180x1500. They show the panel inside the real app chrome, with the readiness blocker
("assumption a1 is unconfirmed and underpins must-requirement r1") in the first and the live run timeline
("run created (4 tasks)", "task-started t1", "task-done t1", "task-started t2", ...) in the second.

## Limits (stated, not implied)
- It is a manager, not an executor: no model calls, no tool calls, no file writes. A person reports each task done or
  failed.
- State lives in `localStorage` under `forge.v6.planning` (or in memory when storage is blocked); clearing site data
  loses it. Project-file persistence is P8.
- The timeline is the panel's own journal, not a log of real work.
- Windows untested: DEFERRED BY USER (EXCEPTION-001), user WhatsApp 2026-12-01 07:49:27.
