// packages/persistence/migrate.js
// The migration runner (ADR-P8-08 §1 and §4.2). A step is `up(db)` running SQL, inside one transaction, with the version
// recorded LAST so a crash mid-step leaves the database at the old version and the step is simply re-run.
//
// Two engine facts are asserted before any DDL runs: the driver's `sqlite_version()` must be the version the schema was
// written against, and the version the driver reported is recorded in the migration record. A schema run against an engine
// nobody tested is the failure this refuses.

import { SCHEMA_VERSION, stepsFrom } from './schema.js';

export const EXPECTED_SQLITE = '3.54.1';

export function sqliteVersion(db) {
  const rows = db.exec('SELECT sqlite_version() AS v');
  return rows[0].values[0][0];
}

/**
 * @param {any} db a database with `exec(sql)` returning sql.js-shaped rows
 * @param {{expected?:string}} [options]
 */
export function assertEngine(db, options = {}) {
  const expected = options.expected || EXPECTED_SQLITE;
  const got = sqliteVersion(db);
  if (got !== expected) {
    const err = new Error(`engine version ${got} is not the tested ${expected}; refusing to run DDL against an untested engine`);
    /** @type {any} */ (err).code = 'engine-version-mismatch';
    throw err;
  }
  return got;
}

export function currentVersion(db) {
  const rows = db.exec('PRAGMA user_version');
  return Number(rows[0].values[0][0]) || 0;
}

/**
 * Run every step above the current version. Idempotent: a second run finds the version and does nothing.
 * @param {any} db
 * @param {{expected?:string, onStep?:(step:any)=>void, steps?:any[]}} [options]
 */
export function migrate(db, options = {}) {
  const engine = assertEngine(db, options);
  const from = currentVersion(db);
  if (from > SCHEMA_VERSION) {
    const err = new Error(`the database is at version ${from}, newer than this build's ${SCHEMA_VERSION}; refusing to touch it`);
    /** @type {any} */ (err).code = 'schema-newer-than-build';
    throw err;
  }
  // `steps` exists so a test can hand in a step that fails and watch the rollback. Production always uses the schema's list.
  const steps = options.steps ? options.steps.slice().sort((a, b) => a.version - b.version) : stepsFrom(from);
  for (const step of steps) {
    db.exec('BEGIN');
    try {
      for (const sql of step.sql) db.exec(sql);
      // The version goes last, inside the same transaction: a crash before it rolls the whole step back.
      db.exec(`PRAGMA user_version = ${step.version}`);
      db.exec('COMMIT');
    } catch (err) {
      try { db.exec('ROLLBACK'); } catch { /* already rolled back */ }
      throw err;
    }
    if (options.onStep) options.onStep(step);
  }
  return { from, to: currentVersion(db), engine, ran: steps.map((s) => s.name) };
}
