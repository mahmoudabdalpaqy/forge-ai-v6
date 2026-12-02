// packages/persistence/schema.js
// The schema, as DDL that both drivers run (ADR-P8-08 §1). Nothing here may assume the wasm build's in-memory file system:
// TEXT is UTF-8, artifacts are BLOB, and no statement depends on a MEMFS path or a journal mode only one driver supports.
//
// Identifiers are TEXT. No INTEGER column holds anything above 2^53 (values.js enforces the bind side; this file keeps the
// columns inside the safe range by choosing what they hold: epoch milliseconds, counts, byte sizes).

export const SCHEMA_VERSION = 1;

/** One migration step: a name, the DDL it runs, and nothing else. `up` runs inside the runner's transaction. */
export const STEPS = [
  {
    version: 1,
    name: 'base',
    sql: [
      // meta: the key/value store every other part of P8 reads. Keys are namespaced by the owner (`fold:`, `backup:`,
      // `snapshot:`), so no two features can collide on a bare name.
      `CREATE TABLE IF NOT EXISTS meta (
         key   TEXT PRIMARY KEY,
         value TEXT NOT NULL
       )`,
      // artifacts: content-addressed bytes. The key is the namespace prefix plus the sha256, so the fold's rewrite is a key
      // change and the hash stays the record's identity.
      `CREATE TABLE IF NOT EXISTS artifacts (
         key        TEXT PRIMARY KEY,
         sha256     TEXT NOT NULL,
         bytes      BLOB NOT NULL,
         size       INTEGER NOT NULL CHECK (size >= 0 AND size <= 9007199254740991),
         created_at INTEGER NOT NULL CHECK (created_at >= 0 AND created_at <= 9007199254740991)
       )`,
      `CREATE INDEX IF NOT EXISTS artifacts_by_sha ON artifacts (sha256)`,
      // snapshots: one row per step, with its file entries as JSON. The entries carry `blobKey`, which is what the fold
      // rewrites and what verification follows.
      `CREATE TABLE IF NOT EXISTS snapshots (
         step_id    TEXT PRIMARY KEY,
         created_at INTEGER NOT NULL CHECK (created_at >= 0 AND created_at <= 9007199254740991),
         files      TEXT NOT NULL,
         bytes      INTEGER NOT NULL CHECK (bytes >= 0 AND bytes <= 9007199254740991)
       )`,
      // restoreLog: the old IndexedDB `journal` store's records, in their own table. This is NOT the event journal
      // (packages/planning/journal.js) and is never merged into it.
      `CREATE TABLE IF NOT EXISTS restoreLog (
         id      TEXT PRIMARY KEY,
         step_id TEXT NOT NULL,
         at      INTEGER NOT NULL CHECK (at >= 0 AND at <= 9007199254740991),
         record  TEXT NOT NULL
       )`,
      `CREATE INDEX IF NOT EXISTS restoreLog_by_step ON restoreLog (step_id)`,
    ],
  },
];

/** The statements for a version, or an empty list. */
export function stepsFrom(version) {
  return STEPS.filter((s) => s.version > version).sort((a, b) => a.version - b.version);
}
