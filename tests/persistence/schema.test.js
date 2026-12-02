// P8 slice 2: the schema and the migration runner on a real engine. The unit suite runs the same DDL through node:sqlite, which
// is the Windows build's driver (ADR-P8-08 §1); the browser probe runs it through the wasm. A schema that only works on one of
// the two is the failure this pair exists for.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { migrate, assertEngine, currentVersion, EXPECTED_SQLITE, sqliteVersion } from '../../packages/persistence/migrate.js';
import { SCHEMA_VERSION, STEPS } from '../../packages/persistence/schema.js';
import { assertBindable } from '../../packages/persistence/values.js';

/** The sql.js-shaped `exec` the runner and the engine assertion expect, over node:sqlite. */
function execShape(db) {
  return {
    raw: db,
    exec(sql) {
      const stmt = db.prepare(sql);
      const cols = stmt.columns().map((c) => c.name);
      const rows = stmt.all();
      return [{ columns: cols, values: rows.map((r) => cols.map((c) => r[c])) }];
    },
  };
}

const fresh = () => execShape(new DatabaseSync(':memory:'));
const tables = (db) => db.raw.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().map((r) => r.name);

test('the driver is the version the schema was written against, and the check refuses anything else', () => {
  const db = fresh();
  assert.equal(sqliteVersion(db), EXPECTED_SQLITE);
  assert.equal(assertEngine(db), EXPECTED_SQLITE);
  assert.throws(() => assertEngine(db, { expected: '9.9.9' }), /not the tested/);
});

test('a fresh database migrates to the schema version and gets all four tables', () => {
  const db = fresh();
  const result = migrate(db);
  assert.equal(result.from, 0);
  assert.equal(result.to, SCHEMA_VERSION);
  assert.equal(result.engine, EXPECTED_SQLITE);
  assert.deepEqual(result.ran, STEPS.map((s) => s.name));
  assert.deepEqual(tables(db), ['artifacts', 'meta', 'restoreLog', 'snapshots']);
  assert.equal(currentVersion(db), SCHEMA_VERSION);
});

test('a second run does nothing: the version is the guard, not a flag', () => {
  const db = fresh();
  migrate(db);
  const again = migrate(db);
  assert.deepEqual(again.ran, []);
  assert.equal(again.from, SCHEMA_VERSION);
});

test('a step that fails rolls back: no table, no version bump', () => {
  const db = fresh();
  const bad = [{ version: 1, name: 'bad', sql: ['CREATE TABLE ok_before (id TEXT)', 'CREATE TABLE meta (nonsense) STRICT BAD SYNTAX'] }];
  assert.throws(() => migrate(db, { steps: bad }));
  assert.deepEqual(tables(db), []);
  assert.equal(currentVersion(db), 0);
});

test('a database newer than the build is refused, not touched', () => {
  const db = fresh();
  migrate(db);
  db.exec(`PRAGMA user_version = ${SCHEMA_VERSION + 5}`);
  assert.throws(() => migrate(db), /newer than this build/);
});

test('ids are TEXT, so a large identifier is stored and read back exactly', () => {
  const db = fresh();
  migrate(db);
  const id = '9007199254740993';
  db.exec(`INSERT INTO restoreLog (id, step_id, at, record) VALUES ('${id}', 'step-1', 1, '{}')`);
  const got = db.raw.prepare('SELECT id, typeof(id) AS t FROM restoreLog').get();
  assert.equal(got.id, id);
  assert.equal(got.t, 'text');
});

test('the integer policy refuses an unsafe integer at the bind, and accepts the safe boundary', () => {
  // Not a String round-trip: String(n) === String(Number(n)) holds for every number JS can hold, so it cannot fail. These are
  // the values that are actually representable and actually lossy.
  assert.equal(assertBindable(Number.MAX_SAFE_INTEGER, 'n'), Number.MAX_SAFE_INTEGER);
  assert.throws(() => assertBindable(Number.MAX_SAFE_INTEGER + 2, 'n'), /outside the exact integer range/);
  assert.throws(() => assertBindable(1e21, 'n'), /outside the exact integer range/);
  assert.throws(() => assertBindable(-(Number.MAX_SAFE_INTEGER + 2), 'n'), /outside the exact integer range/);
  assert.throws(() => assertBindable(1.5, 'n'), /not an integer/);
  assert.throws(() => assertBindable(9007199254740993n, 'n'), /BigInt/);
  assert.equal(assertBindable('9007199254740993', 'id'), '9007199254740993');
});
