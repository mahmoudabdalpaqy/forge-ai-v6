# ADR-P8-07: the snapshot database is folded in by its own slice, with a named cutover and a crash rule

Status: PROPOSED (design draft, nothing built).

## Context
`forge-snapshots` is a live database with two live consumers: `core/forge-tools-ui.js:336-341` (ensureSnapshots opens it and
builds the page's store) and `packages/tool-runtime/browser-entry.js:18` (imports the adapter, the store and the limits). Two
databases would mean two recovery paths, two backup stories and two ways for the panel to be half-restored. But the fold
cannot be a line inside another slice, and it cannot be one transaction: an IndexedDB transaction cannot span two databases.

## Decision
- The fold is **its own slice**, with its own gate, its own tests and a named cutover that switches BOTH consumers in the same
  commit. A consumer left pointing at the old database is a review reject.
- The fold is **copy, verify, mark, delete**, each step durable on its own: copy every record into the new schema, verify every
  checksum against the source, mark the fold complete in `meta`, then delete the old database.
- **The crash rule is stated, not hidden:** a crash between copy and delete leaves both databases in place and the fold is
  resumable from its mark, because copy and verify are idempotent. A crash in the middle loses nothing already copied, but
  snapshot writes made through the panel in that window go to the old database and are not in the copy - they are copied by
  the resume, and the window is named in the phase report rather than called impossible.
- The old database is deleted only after the verification pass reports every record present, and the deletion is recorded in
  `meta` so a later inspection can tell "never folded" from "folded and cleaned".

## Consequences
- One database, one recovery path, and a fold that can be interrupted without corrupting either side.
- The cutover is a reviewable commit: two files, one commit, both consumers.
- The phase report names the copy-to-delete window as the one interval where a snapshot can be written to the old store; that
  is the honest cost of a two-database cutover inside a browser.
