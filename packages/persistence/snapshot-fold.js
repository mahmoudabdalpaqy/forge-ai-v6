// packages/persistence/snapshot-fold.js
// P8 slice 6: the snapshot fold (ADR-P8-07), written against two small interfaces and no engine. NOT WIRED: nothing in the page
// calls this, no consumer has been cut over, and the old database is never opened by the product through it.
//
// The fold copies the four stores of the old `forge-snapshots` IndexedDB into the SQL schema, proves the copy, seals the old
// store, proves it again, takes its own backup, records completion, deletes the old database, records cleanup. It cannot be one
// transaction (the two sides share none), so every step leaves a record and every restart re-derives the truth from the data.
//
// SOURCE (the old database), `source`:
//   readStore(name) -> Promise<record[]>   one read-only pass over one store
//   probe()         -> Promise<'ok'|'blocked'>   can the database be upgraded or deleted right now (any open connection blocks it)
//   exists()        -> Promise<boolean>   is the old database still there
//   isSealed()      -> Promise<boolean>;  writeSeal() -> Promise<void>
//   deleteDatabase()-> Promise<'deleted'|'absent'|'blocked'>
// TARGET (the SQL side), `target`:
//   get(table, pk) -> Promise<row|null>;  all(table) -> Promise<row[]>
//   transaction(fn) -> Promise<any>   fn(tx) runs atomically: tx.get / tx.put (upsert) / tx.insert (strict) / tx.delete
//   flush() -> Promise<void>          make what is committed durable
// Tables: artifacts{key,sha256,text,size,created_at} snapshots{step_id,created_at,files,bytes} restoreLog{id,step_id,at,record}
//         meta{key,value}.

import { assertBindable } from './values.js';
import { planRetention, BACKUP_LIMIT_BYTES } from './retention.js';

export const FOLD_STORES = Object.freeze(['blobs', 'snapshots', 'journal', 'meta']);
export const SNAPSHOT_PREFIX = 'snapshot:';
export const MIGRATION_KEY = 'migration';
export const FOLD_KEYS = Object.freeze({
  started: 'fold:started',
  manifest: 'fold:manifest',
  cutover: 'fold:cutover',
  cutoverStarted: 'fold:cutover-started',
  aborted: 'fold:aborted',
  complete: 'fold:complete',
  cleaned: 'fold:cleaned',
  keep: 'fold:keep',
  reset: 'fold:reset',
  store: (name) => `fold:store:${name}`,
});
export const BACKUP_PREFIX = 'backup:';
/** Written in the same key-store transaction as the first step saved after the move: "a step was actually saved" is exact (D6). */
export const STEPS_MARKER_KEY = 'steps:first-after-move';
/** Private pass: only resetFold hands it out, so a fold started by anything else while a reset is open is refused. */
const RESET_PASS = Symbol('forge.reset-pass');
// A reset's pass is a grant, not a bearer token: it names ONE token the running reset registered for its target, it works once, and it
// dies when the reset ends. A saved copy of it opens nothing later, and a second use while the refold runs is refused.
const RESET_GRANTS = new WeakMap();
const takeGrant = (target, input) => { const t = input && input[RESET_PASS]; if (t && RESET_GRANTS.get(target) === t) { RESET_GRANTS.delete(target); return true; } return false; };
export const LAST_BACKUP_KEY = 'lastBackup';
/** Where the removals retention made are recorded, one entry per run, so a removal is never silent. */
export const BACKUP_REMOVALS_KEY = 'backupRemoved';
const MAX_VERIFY_PASSES = 5;

export class FoldError extends Error {
  /** @param {string} code @param {string} message */
  constructor(code, message) { super(message); this.name = 'FoldError'; this.code = code; }
}
/**
 * Every reason a backup listing or a restore can hand a person. listBackups, checkRollback and restoreBackup take their reasons ONLY from
 * here (a test fails if a quoted reason literal comes back into them), and tests/persistence/backup-ui.test.js fails when a reason in
 * this table has no sentence. A new reason therefore cannot reach the screen without words.
 */
export const BACKUP_REASONS = Object.freeze({
  refused: Object.freeze({notWriter: 'not-the-writer', noSuchBackup: 'no-such-backup', foldRunning: 'fold-running', backupDamaged: 'backup-damaged', notRestorable: 'not-restorable', predatesFold: 'rollback-predates-fold', writeFailed: 'write-failed', alreadyRunning: 'already-running', sourceMissing: 'source-missing', stepsSince: 'steps-written-since-move', manifestBackup: 'manifest-backup'}),
  damaged: Object.freeze({unreadable: 'unreadable', checksum: 'checksum', manifest: 'manifest', pin: 'pin'}),
});
// A key that is not in the table is a thrown error where it is written (a typo cannot become `undefined` and fall to a generic sentence)...
export const strictReasons = (t, label) => new Proxy(t, { get(o, k) { if (typeof k === 'string' && !(k in o)) throw new Error(`BACKUP_REASONS.${label}.${k} is not a reason`); return o[k]; } });
const RR = strictReasons(BACKUP_REASONS.refused, 'refused');
const DR = strictReasons(BACKUP_REASONS.damaged, 'damaged');
// ...and every reason that actually leaves listBackups, checkRollback or restoreBackup is checked against the table at runtime, whatever
// expression produced it (a ternary, a computed value, a literal).
const ALL_REASONS = new Set([...Object.values(BACKUP_REASONS.refused), ...Object.values(BACKUP_REASONS.damaged)]);
export function assertBackupReasons(out, where) {
  const bad = [];
  if (out && typeof out === 'object') {
    if (typeof out.reason === 'string' && out.state !== 'restored' && !ALL_REASONS.has(out.reason)) bad.push(out.reason);
    if (Array.isArray(out.backups)) for (const b of out.backups) if (b && b.restorable === false) { const r = b.state === 'damaged' ? b.reason : b.why; if (!ALL_REASONS.has(r)) bad.push(r); }
  }
  if (bad.length) throw new Error(`${where} returned a reason that is not in BACKUP_REASONS: ${bad.map(String).join(', ')}`);
  return out;
}
export async function checkRollback(...a) { return assertBackupReasons(await checkRollbackRaw(...a), 'checkRollback'); }
export async function listBackups(...a) { return assertBackupReasons(await listBackupsRaw(...a), 'listBackups'); }
export async function restoreBackup(...a) { return assertBackupReasons(await restoreBackupRaw(...a), 'restoreBackup'); }
export async function removeBackup(...a) { return assertBackupReasons(await removeBackupRaw(...a), 'removeBackup'); }
const fail = (code, message) => { throw new FoldError(code, message); };

/**
 * Every reason runFold or abortFold can hand a caller, keyed by reason, with the state it comes with. A launcher takes its sentence from
 * here (shell.fold.reason.<reason>, ar and en), and tests/persistence/fold-reasons.test.js fails when a reason has no sentence. The
 * guard below checks every result at runtime, whatever expression produced it: a reason that is not in this table throws where it is
 * returned, so no refusal can reach a person as a code or as nothing.
 */
export const FOLD_REASONS = Object.freeze({
  'not-the-writer': 'refused',
  'no-cutover': 'refused',
  'fold-precondition': 'refused',
  'source-missing': 'refused',
  'abort-in-progress': 'refused',
  'sealed-by-someone-else': 'refused',
  'open-connection': 'refused',
  'old-database-changed-after-manifest': 'refused',
  'old-lost-rows': 'refused',
  'unknown-store': 'refused',
  'cutover-failed': 'refused',
  'cutover-unsure': 'refused',
  'seal-missing': 'refused',
  'old-already-deleted': 'refused',
  'old-changed-after-cutover': 'refused',
  'reset-in-progress': 'refused',
  'already-running': 'refused',
  'steps-written-since-move': 'refused',
  'reset-backup-failed': 'refused',
  'old-gone': 'refused',
  'fold-complete': 'refused',
  'uncutover-needed': 'refused',
  'close-other-window': 'blocked',
  'fold:unstable': 'unstable',
});
export function assertFoldReasons(out, where) {
  if (out && typeof out === 'object' && (out.state === 'refused' || out.state === 'blocked' || out.state === 'unstable')) {
    const r = out.reason;
    if (typeof r !== 'string' || !Object.prototype.hasOwnProperty.call(FOLD_REASONS, r) || FOLD_REASONS[r] !== out.state) {
      throw new Error(`${where} returned a reason that is not in FOLD_REASONS for state ${String(out.state)}: ${String(r)}`);
    }
  }
  return out;
}
/** The one way an export carries the reasons guard: every result of `raw` passes assertFoldReasons before a caller sees it. */
export const guarded = (raw, name) => async (input) => assertFoldReasons(await raw(input), name);
export const runFold = guarded(runFoldRaw, 'runFold');
export const abortFold = guarded(abortFoldRaw, 'abortFold');

/** JSON with keys sorted at every depth, so two writers of the same data produce the same string. */
export function canonicalJson(v) {
  if (v === undefined) return 'null';
  if (v === null || typeof v !== 'object') {
    if (typeof v === 'number' && !Number.isFinite(v)) fail('fold:bad-record', 'a non-finite number cannot be checksummed');
    return JSON.stringify(v);
  }
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  return `{${Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(v[k])}`).join(',')}}`;
}

/** Per record: the key, the canonical JSON and the blob bytes, each length-prefixed so no field can run into the next. */
export function recordChecksum(hash, key, json, blobText) {
  const part = (s) => `${s.length}:${s}`;
  return hash(part(key) + part(json) + part(blobText));
}
/** Per store: sha256 over the sorted record checksums. */
export function storeChecksum(hash, sums) {
  return hash(sums.slice().sort().join('\n'));
}

const safeInt = (v, what) => {
  if (!Number.isSafeInteger(v) || v < 0) fail('fold:bad-record', `${what} must be a non-negative safe integer`);
  return assertBindable(v, what);
};

/**
 * The store-by-store mapping (ADR-P8-07). Returns the destination row in the SHAPE BOTH SIDES CHECKSUM, plus what is checksummed.
 * `blobs` -> artifacts under `snapshot:`; `snapshots` -> snapshots with `blobKey` on each captured entry; `journal` -> restoreLog
 * (the restore records, NOT the event journal); `meta` -> meta under `snapshot:`.
 */
export function mapRecord(hash, store, rec) {
  if (!rec || typeof rec !== 'object' || typeof rec.id !== 'string' || !rec.id) fail('fold:bad-record', `a ${store} record has no id`);
  if (store === 'blobs') {
    if (typeof rec.text !== 'string' || typeof rec.sha256 !== 'string') fail('fold:bad-record', `blob ${rec.id} has no text or sha256`);
    // The key is rewritten from the hash, and both must agree with the bytes: a blob whose id, hash and bytes disagree is
    // refused, not copied under a key that would look verified.
    if (rec.id !== rec.sha256 || hash(rec.text) !== rec.sha256) fail('fold:corrupt-blob', `blob ${rec.id} does not hash to its own name`);
    const key = SNAPSHOT_PREFIX + rec.sha256;
    const size = safeInt(rec.bytes, 'blob.bytes');
    return { table: 'artifacts', pk: key, row: { key, sha256: rec.sha256, text: rec.text, size }, json: canonicalJson({ key, sha256: rec.sha256, size }), blob: rec.text };
  }
  if (store === 'snapshots') {
    const entries = Array.isArray(rec.entries) ? rec.entries : [];
    const mapped = entries.map((e) => (e && typeof e.sha256 === 'string' && e.sha256 ? { ...e, blobKey: SNAPSHOT_PREFIX + e.sha256 } : { ...e }));
    const files = canonicalJson({ ...rec, entries: mapped });
    let bytes = 0;
    for (const e of entries) if (e && e.status === 'captured' && Number.isSafeInteger(e.bytes)) bytes += e.bytes;
    const row = { step_id: rec.id, created_at: safeInt(rec.at, 'snapshot.at'), files, bytes: safeInt(bytes, 'snapshot.bytes') };
    return { table: 'snapshots', pk: rec.id, row, json: canonicalJson(row), blob: '', refs: mapped.filter((e) => e.status === 'captured' && e.blobKey).map((e) => ({ key: e.blobKey, sha256: e.sha256 })) };
  }
  if (store === 'journal') {
    const row = { id: rec.id, step_id: String(rec.stepId == null ? '' : rec.stepId), at: safeInt(rec.at, 'restore.at'), record: canonicalJson(rec) };
    return { table: 'restoreLog', pk: rec.id, row, json: canonicalJson(row), blob: '' };
  }
  if (store === 'meta') {
    const { id, ...rest } = rec;
    const row = { key: SNAPSHOT_PREFIX + id, value: canonicalJson(rest) };
    return { table: 'meta', pk: row.key, row, json: canonicalJson(row), blob: '' };
  }
  return fail('fold:bad-store', `unknown store ${store}`);
}

/** The (key, json, blob) a row already in the target is checksummed over. Shares `recordChecksum` with the source side. */
function targetParts(table, row) {
  if (table === 'artifacts') return [row.key, canonicalJson({ key: row.key, sha256: row.sha256, size: row.size }), row.text];
  const pk = table === 'snapshots' ? row.step_id : table === 'restoreLog' ? row.id : row.key;
  const plain = table === 'snapshots' ? { step_id: row.step_id, created_at: row.created_at, files: row.files, bytes: row.bytes }
    : table === 'restoreLog' ? { id: row.id, step_id: row.step_id, at: row.at, record: row.record } : { key: row.key, value: row.value };
  return [pk, canonicalJson(plain), ''];
}
const targetChecksum = (hash, table, row) => recordChecksum(hash, ...targetParts(table, row));

const TABLE_OF = { blobs: 'artifacts', snapshots: 'snapshots', journal: 'restoreLog', meta: 'meta' };
const pkOf = (table, row) => (table === 'snapshots' ? row.step_id : table === 'restoreLog' ? row.id : row.key);

const readJson = async (target, key, code = 'fold:bad-record') => {
  const row = await target.get('meta', key);
  if (!row) return null;
  try { return JSON.parse(row.value); } catch { return fail(code, `meta ${key} is not JSON`); }
};

/**
 * Copy one store if the destination does not already match the source. Returns {changed, count, checksum}.
 * A progress record is a memory of a past verification, never a licence to skip one: the destination is re-read and compared
 * with the source every time.
 * The fold only ever looks at, rewrites or removes rows it knows are its own: the keys the source maps to, and the keys its own
 * earlier progress record says it wrote. A row anything else put in the same table is not the fold's and is left alone.
 */
async function syncStore(ctx, store) {
  const { hash, source, target, now } = ctx;
  const table = TABLE_OF[store];
  const records = await source.readStore(store);
  const mapped = records.map((r) => mapRecord(hash, store, r));
  const seen = new Set();
  for (const m of mapped) { if (seen.has(m.pk)) fail('fold:bad-record', `${store} has two records for ${m.pk}`); seen.add(m.pk); }
  const wanted = new Map(mapped.map((m) => [m.pk, recordChecksum(hash, m.pk, m.json, m.blob)]));
  const checksum = storeChecksum(hash, [...wanted.values()]);

  // A snapshot naming a blob the destination does not hold would be copied as a dangling reference: refuse before writing it.
  if (store === 'snapshots') {
    for (const m of mapped) {
      for (const ref of m.refs || []) {
        const art = await target.get('artifacts', ref.key);
        if (!art || art.sha256 !== ref.sha256) fail('fold:missing-blob', `snapshot ${m.pk} names ${ref.key}, which the destination does not hold`);
      }
    }
  }

  const progress = await readJson(target, FOLD_KEYS.store(store));
  const prior = progress && Array.isArray(progress.keys) ? progress.keys : [];
  const rows = new Map((await target.all(table)).map((r) => [pkOf(table, r), r]));
  const strays = prior.filter((pk) => !wanted.has(pk) && rows.has(pk));
  const stale = [...wanted].filter(([pk, sum]) => !rows.has(pk) || targetChecksum(hash, table, rows.get(pk)) !== sum).map(([pk]) => pk);
  if (!strays.length && !stale.length && progress && progress.checksum === checksum && progress.copied === records.length) return { changed: false, count: records.length, checksum };

  // Rows and the store's own progress record in ONE transaction: the store is copied with its record or neither.
  await target.transaction(async (tx) => {
    for (const pk of strays) await tx.delete(table, pk);
    for (const m of mapped) {
      if (!stale.includes(m.pk)) continue;
      const row = table === 'artifacts' ? { ...m.row, created_at: safeInt(now(), 'created_at') } : m.row;
      await tx.put(table, row);
    }
    await tx.put('meta', { key: FOLD_KEYS.store(store), value: canonicalJson({ copied: records.length, verified: true, checksum, at: now(), keys: [...wanted.keys()].sort() }) });
  });
  await target.flush();
  return { changed: true, count: records.length, checksum };
}

async function passOverStores(ctx) {
  const out = {};
  let changed = false;
  for (const store of FOLD_STORES) {
    const r = await syncStore(ctx, store);
    out[store] = r.checksum;
    if (r.changed) changed = true;
    await ctx.point(`after-store:${store}`);
  }
  return { changed, checksums: out };
}

/** Stores among `names` where the old database no longer holds a row the fold had copied (the copy's own progress record names them). */
async function storesWithLostRows(ctx, names) {
  const out = [];
  for (const store of names) {
    const progress = await readJson(ctx.target, FOLD_KEYS.store(store));
    const prior = progress && Array.isArray(progress.keys) ? progress.keys : [];
    if (!prior.length) continue;
    const now = new Set((await ctx.source.readStore(store)).map((r) => mapRecord(ctx.hash, store, r).pk));
    if (prior.some((pk) => !now.has(pk))) out.push(store);
  }
  return out;
}

/** The stores whose old-database content is no longer what the manifest captured. Reads the source; compares; changes nothing. */
async function storesChangedSince(ctx, manifest) {
  const all = {};
  for (const store of FOLD_STORES) all[store] = await ctx.source.readStore(store);
  return changedFromRecords(ctx.hash, manifest, all);
}

/** Synchronous, so a source can run it inside its own exclusive step (an IndexedDB versionchange transaction cannot await). */
function changedFromRecords(hash, manifest, all) {
  const out = [];
  for (const store of FOLD_STORES) {
    const mapped = (all[store] || []).map((r) => mapRecord(hash, store, r));
    const sum = storeChecksum(hash, mapped.map((m) => recordChecksum(hash, m.pk, m.json, m.blob)));
    if (sum !== (manifest.stores || {})[store]) out.push(store);
  }
  return out;
}

// One fold at a time per source and per target object. A second start is our own named error, not whatever the store throws when
// two writers collide.
const RUNNING = new WeakSet();

/**
 * Run (or resume) the fold.
 *
 * THE CONTRACT: the fold carries the old database as it stood at the last read before the cutover, and nothing later. That read is
 * captured as a manifest (a checksum per store) BEFORE the cutover callback runs and is written to the target; from then on the
 * manifest, not a fresh read of the old database, says what was supposed to arrive. After the cutover the target belongs to the
 * consumers: the fold never rewrites, repairs or deletes a row in it. A write that still reaches the old database after the
 * manifest (a tab that never saw the seal) is not carried and not silently dropped: the old database is kept, nothing completes,
 * and the stores are named. `abortFold` is the way out.
 * @param {{source:any, target:any, hash:(t:string)=>string, lock?:any, cutover:()=>Promise<void>, now?:()=>number, hook?:(name:string)=>Promise<void>|void}} input
 * @returns {Promise<{state:'done'|'refused'|'blocked'|'unstable', reason?:string, note?:string, backupId?:string, stores?:string[], checksums?:any, passes?:number}>}
 */
async function runFoldRaw(input) {
  const { source, target, hash } = input;
  if (!source || !target || typeof hash !== 'function') fail('fold:setup', 'runFold needs a source, a target and a hash');
  if (typeof input.cutover !== 'function') return { state: 'refused', reason: 'no-cutover' };
  // The reset holds RUNNING for its whole length, refold included; its one-shot grant lets that refold in without releasing the hold.
  if (takeGrant(target, input)) return runFoldOnce({ ...input, [RESET_PASS]: true });
  if (RUNNING.has(source) || RUNNING.has(target)) return { state: 'refused', reason: 'already-running' };
  RUNNING.add(source); RUNNING.add(target);
  try { return await runFoldOnce(input); } finally { RUNNING.delete(source); RUNNING.delete(target); }
}

/** @param {any} input @returns {Promise<any>} */
async function runFoldOnce(input) {
  const { source, target, hash } = input;
  const now = input.now || (() => Date.now());
  const ctx = { source, target, hash, now, point: async (n) => { if (input.hook) await input.hook(n); } };

  // Same instance lock as migration: only the one read-write tab folds.
  if (!input.lock || input.lock.mode !== 'read-write') return { state: 'refused', reason: 'not-the-writer' };

  // An open reset owns the fold rows: nothing else starts a fold until it has finished (resetFold passes RESET_PASS to its own refold).
  if (input[RESET_PASS] !== true && await readJson(target, FOLD_KEYS.reset)) return { state: 'refused', reason: 'reset-in-progress' };

  const cleaned = await readJson(target, FOLD_KEYS.cleaned);
  // A run that asks to keep cannot be satisfied once an earlier fold has deleted the old store: say so, never report it as kept.
  if (cleaned) return input.keepOld === true ? { state: 'refused', reason: 'old-already-deleted' } : { state: 'done', note: 'already-cleaned' };
  // The intent to keep has its OWN row, written before anything else and never removed by the reset: the complete row can be
  // deleted by the reset, and a run called without the option must still find the decision.
  if (input.keepOld === true && !(await readJson(target, FOLD_KEYS.keep))) {
    await target.transaction((tx) => tx.put('meta', { key: FOLD_KEYS.keep, value: canonicalJson({ at: now() }) }));
    await target.flush();
  }

  // Precondition: the migration is complete. A declined or unfinished migration is never folded into.
  const migration = await readJson(target, MIGRATION_KEY, 'fold:bad-migration-record');
  if (!migration || migration.state !== 'complete') return { state: 'refused', reason: 'fold-precondition' };

  // Resume after the delete: the proof was taken before it, so an absent old database after `fold:complete` is the finished state.
  if (!(await source.exists())) {
    if (!(await readJson(target, FOLD_KEYS.complete))) return { state: 'refused', reason: 'source-missing' };
    await target.transaction((tx) => tx.put('meta', { key: FOLD_KEYS.cleaned, value: canonicalJson({ at: now(), note: 'old-database-was-absent' }) }));
    await target.flush();
    return { state: 'done', note: 'old-database-was-absent' };
  }

  const aborted = await readJson(target, FOLD_KEYS.aborted);
  if (aborted && aborted.phase === 'aborting') return { state: 'refused', reason: 'abort-in-progress' };

  // The cutover callback RETURNING is what records the cutover (a durable marker), never the presence of a seal. A seal without
  // the marker is somebody else's: the consumers were not moved, and deleting the old database would strand them.
  let cutDone = !!(await readJson(target, FOLD_KEYS.cutover));
  if (!cutDone && await source.isSealed()) return { state: 'refused', reason: 'sealed-by-someone-else' };

  let manifest = await readJson(target, FOLD_KEYS.manifest);
  if (manifest) {
    const problems = await manifestProblems(ctx, manifest, cutDone);
    if (problems.length) {
      // Before the cutover the old database is still the live one and the target rows are the fold's own: copy again.
      // After it, the consumers own the target and the manifest cannot be compared with it; a damaged backup stops the fold.
      if (cutDone) fail('fold:backup-invalid', `the backup the manifest names is not the one that was verified (${problems.join(', ')}); nothing was completed or deleted`);
      await target.transaction((tx) => tx.delete('meta', FOLD_KEYS.manifest));
      await target.flush();
      manifest = null;
    }
  }

  // A fold with any open connection to the old database refuses to start. It can only see this through a blocked upgrade or
  // delete, so it asks the source before it writes a single row. Once the manifest exists the old database is already spoken for.
  if (!manifest && await source.probe() === 'blocked') return { state: 'refused', reason: 'open-connection' };

  if (!(await readJson(target, FOLD_KEYS.started))) {
    await target.transaction((tx) => tx.put('meta', { key: FOLD_KEYS.started, value: canonicalJson({ at: now() }) }));
    await target.flush();
  }
  if (aborted) await target.transaction((tx) => tx.delete('meta', FOLD_KEYS.aborted));

  let passes = 0;
  if (!manifest) {
    // 1. copy until a pass finds nothing to redo; that clean pass is the proof, and the old database is still the live one
    let last;
    for (;;) {
      passes += 1;
      last = await passOverStores(ctx);
      if (passes === 1) await ctx.point('after-copy');
      if (!last.changed) break;
      if (passes >= MAX_VERIFY_PASSES) return unstableOut(ctx, passes);
    }
    await ctx.point('after-verify');

    // 2. the fold's own backup, of exactly what was verified, while the old database is untouched and unsealed
    const backup = await takeBackup(ctx);
    await ctx.point('after-backup');

    // 3. the manifest: what the old database held at this last read, which backup holds the verified target, and what the
    // target's own rows hashed to. Durable before anything is cut over.
    manifest = { at: now(), backupId: backup.id, backupChecksum: backup.checksum, backupPin: backup.pin, stores: last.checksums };
    await target.transaction((tx) => tx.put('meta', { key: FOLD_KEYS.manifest, value: canonicalJson(manifest) }));
    await target.flush();
    // A copied row lost since the last clean pass is caught here, while the old database is still live and nothing is moved.
    if ((await manifestProblems(ctx, manifest, false)).length) {
      await target.transaction((tx) => tx.delete('meta', FOLD_KEYS.manifest));
      await target.flush();
      const redo = (input._redo || 0) + 1;
      if (redo >= MAX_VERIFY_PASSES) return unstableOut(ctx, passes);
      return runFoldOnce({ ...input, _redo: redo });
    }
  }
  await ctx.point('after-manifest');

  // 4. cut over, record that it happened, then seal: the old store is read-only from here.
  // Before the consumers are moved, look at the old database once more: a manifest known to be stale moves nobody.
  if (!cutDone) {
    // D12: cutover started without cutover recorded means the callback may be half done. An unattended run (a resume at open) never
    // re-enters it; a person pressing the button may. The engine holds this rule, not the caller.
    if (input.unattended === true && await readJson(target, FOLD_KEYS.cutoverStarted)) return { state: 'refused', reason: 'cutover-unsure' };
    const stale = await storesChangedSince(ctx, manifest);
    if (stale.length) {
      // D3: before the cutover nobody was moved, so a manifest the old database has outgrown is thrown away and made again from what is
      // there now; a retry then does what the sentence says. Once the callback may have run (cutoverStarted), only the reset recovers.
      // An EMPTIED old database is not a change to carry across: nothing proves the copy, so it stays refused.
      const emptiedNow = typeof source.isEmptied === 'function' && await source.isEmptied();
      // B: rows ADDED to the old copy are carried across by the rebuild. Rows REMOVED from it are not a change to carry: dropping the
      // target's matching rows would make the move finish on a history that lost steps. Refused, with its own reason.
      if (!emptiedNow) {
        const lost = await storesWithLostRows(ctx, stale);
        if (lost.length) return { state: 'refused', reason: 'old-lost-rows', stores: lost };
      }
      if (emptiedNow || await readJson(target, FOLD_KEYS.cutoverStarted)) return { state: 'refused', reason: 'old-database-changed-after-manifest', stores: stale };
      await target.transaction((tx) => tx.delete('meta', FOLD_KEYS.manifest));
      await target.flush();
      const redo = (input._redo || 0) + 1;
      if (redo >= MAX_VERIFY_PASSES) return unstableOut(ctx, passes);
      return runFoldOnce({ ...input, _redo: redo });
    }
    // Written BEFORE the callback: from here a person may already have moved the consumers, so abort must undo, never say 'nothing happened'.
    if (!(await readJson(target, FOLD_KEYS.cutoverStarted))) {
      await target.transaction((tx) => tx.put('meta', { key: FOLD_KEYS.cutoverStarted, value: canonicalJson({ at: now() }) }));
      await target.flush();
    }
    try { await input.cutover(); } catch (e) { return { state: 'refused', reason: 'cutover-failed', note: String(e && e.message) }; }
    await ctx.point('after-callback');
    await target.transaction((tx) => tx.put('meta', { key: FOLD_KEYS.cutover, value: canonicalJson({ at: now() }) }));
    await target.flush();
    cutDone = true;
  }
  await ctx.point('after-cutover');
  if (!(await source.isSealed())) await source.writeSeal();
  await ctx.point('after-seal');
  if (!(await source.isSealed())) return { state: 'refused', reason: 'seal-missing' };

  // A source emptied by an earlier delete that did not finish, after fold.complete, is a finished copy: only the delete is left.
  const emptied = !!(await readJson(target, FOLD_KEYS.complete)) && typeof source.isEmptied === 'function' && await source.isEmptied();

  // 5. detect only: did the old database change after the manifest? The target is not read, compared or touched here.
  const changed = emptied ? [] : await storesChangedSince(ctx, manifest);
  // D13: from here the consumers were moved and the store is sealed, so a retry cannot fix this: only the reset can.
  if (changed.length) return { state: 'refused', reason: 'old-changed-after-cutover', stores: changed };

  // 6. complete, only now, and only with the backup the manifest names still intact
  const bad = await manifestProblems(ctx, manifest, true);
  if (bad.length) fail('fold:backup-invalid', `the backup the manifest names is not the one that was verified (${bad.join(', ')}); nothing was completed or deleted`);
  if (!(await readJson(target, FOLD_KEYS.complete))) {
    // The row records which way the old store goes. deleteOld deletes only when it says 'delete' (fail closed).
    await target.transaction((tx) => tx.put('meta', { key: FOLD_KEYS.complete, value: canonicalJson({ at: now(), manifest: manifest.stores, backupId: manifest.backupId, old: input.keepOld === true ? 'keep' : 'delete' }) }));
    await target.flush();
  }
  await ctx.point('after-complete');

  // 7. delete the old database, after one more look at it and at the backup. An absent one is a success. A blocked one is a named state.
  const again = emptied ? [] : await storesChangedSince(ctx, manifest);
  if (again.length) return { state: 'refused', reason: 'old-changed-after-cutover', stores: again };
  const bad2 = await manifestProblems(ctx, manifest, true);
  if (bad2.length) fail('fold:backup-invalid', `the backup the manifest names changed before the delete (${bad2.join(', ')}); nothing was deleted`);
  await ctx.point('before-delete');
  // The last look is made INSIDE the delete, atomically with it: a write that lands between the looks above and the delete is seen
  // there, and the source refuses to empty or delete. The source that cannot do this (no `verify` support) keeps the window.
  // `keepUnknown` is the person's choice, made after an `unknown-store` refusal: delete the fold's own stores, leave the others where they are.
  const deleted = await deleteOld(ctx, { verify: (all) => changedFromRecords(hash, manifest, all), keepUnknown: input.keepUnknown === true });
  if (deleted === 'kept-old') return { state: 'done', note: 'kept-old', backupId: manifest.backupId, checksums: manifest.stores, passes };
  if (deleted && typeof deleted === 'object' && Array.isArray(deleted.unknown)) return { state: 'refused', reason: 'unknown-store', stores: deleted.unknown };
  if (deleted && typeof deleted === 'object' && deleted.changed) return { state: 'refused', reason: 'old-changed-after-cutover', stores: deleted.changed };
  if (deleted === 'blocked') return { state: 'blocked', reason: 'close-other-window', backupId: manifest.backupId };
  await ctx.point('after-delete');
  const note = deleted === 'absent' ? 'old-database-was-absent' : deleted === 'kept-unknown' ? 'kept-unknown-stores' : 'deleted';
  await target.transaction((tx) => tx.put('meta', { key: FOLD_KEYS.cleaned, value: canonicalJson({ at: now(), note }) }));
  await target.flush();
  return { state: 'done', note, backupId: manifest.backupId, checksums: manifest.stores, passes };
}

/**
 * The ONLY place the old database is deleted. The decision is read from the target (the keep row, then the complete row), never from
 * the caller's option: the guard is here, not in the caller, so no path that reaches the delete can skip it.
 */
async function deleteOld(ctx, opts) {
  // Fail closed: delete only when a keep row is absent AND the complete row says delete was chosen. A missing row, a row without the
  // choice (written before this existed) or a keep row all leave the old store where it is.
  if (await readJson(ctx.target, FOLD_KEYS.keep)) return 'kept-old';
  const row = await readJson(ctx.target, FOLD_KEYS.complete);
  if (!row || row.old !== 'delete') return 'kept-old';
  return ctx.source.deleteDatabase(opts);
}

/** A backup row as a backup, or null when it is not JSON, not an object, or has no checksum and body. Never throws. */
const pinOf = (hash, kind, at, checksum) => hash(`${kind}|${at}|${checksum}`);
/** True when the row's kind and time are the ones the fold pinned with its checksum (checkRollback reads exactly those). */
function backupPinned(hash, v) { return !!v && v.kind === 'pre-fold' && typeof v.at === 'number' && typeof v.pin === 'string' && v.pin === pinOf(hash, v.kind, v.at, v.checksum); }
function parseBackup(row) {
  if (!row || typeof row.value !== 'string') return null;
  let v;
  try { v = JSON.parse(row.value); } catch { return null; }
  return v && typeof v === 'object' && !Array.isArray(v) && typeof v.checksum === 'string' && typeof v.body === 'string' ? v : null;
}

/**
 * Read-only: what no longer matches the manifest. The backup must be there, parse, hash to its own checksum and be the checksum the
 * manifest recorded. Before the cutover only, the fold's own rows in the target must still hash to what the manifest holds.
 */
async function manifestProblems(ctx, manifest, afterCutover) {
  const { target, hash } = ctx;
  const out = [];
  const backup = parseBackup(await target.get('meta', BACKUP_PREFIX + manifest.backupId));
  if (!backup || hash(backup.body) !== backup.checksum || backup.checksum !== manifest.backupChecksum || !backupPinned(hash, backup) || backup.pin !== manifest.backupPin) out.push('backup');
  if (!afterCutover) {
    for (const store of FOLD_STORES) {
      const table = TABLE_OF[store];
      const progress = await readJson(target, FOLD_KEYS.store(store));
      const keys = progress && Array.isArray(progress.keys) ? progress.keys : null;
      if (!keys) { out.push(store); continue; }
      const rows = new Map((await target.all(table)).map((r) => [pkOf(table, r), r]));
      const sums = keys.map((k) => (rows.has(k) ? recordChecksum(hash, ...targetParts(table, rows.get(k))) : null));
      if (sums.includes(null) || storeChecksum(hash, sums) !== manifest.stores[store]) out.push(store);
    }
  }
  return out;
}

/**
 * The way out of a fold that is stuck or unwanted, allowed only before `fold:complete`. It deletes nothing: the old database stays
 * as it was, the copied rows stay, the manifest and per-store records are cleared so a later fold starts from a fresh read. If the
 * old database was already sealed the caller must say how to point the consumers back (`uncutover`); the seal is cleared after it.
 * What the new database gained since the cutover stays in the new database and is NOT in the old one, and the result says so.
 */
async function abortFoldRaw(input) {
  const { source, target } = input;
  const now = input.now || (() => Date.now());
  if (RUNNING.has(source) || RUNNING.has(target)) return { state: 'refused', reason: 'already-running' };
  RUNNING.add(source); RUNNING.add(target);
  try { return await abortOnce(input, now); } finally { RUNNING.delete(source); RUNNING.delete(target); }
}

/** @param {any} input @param {()=>number} now @returns {Promise<any>} */
async function abortOnce(input, now) {
  const { source, target } = input;
  if (!input.lock || input.lock.mode !== 'read-write') return { state: 'refused', reason: 'not-the-writer' };
  if (await readJson(target, FOLD_KEYS.reset)) return { state: 'refused', reason: 'reset-in-progress' };
  if (await readJson(target, FOLD_KEYS.complete) || await readJson(target, FOLD_KEYS.cleaned)) return { state: 'refused', reason: 'fold-complete' };
  if (!(await source.exists())) return { state: 'refused', reason: 'source-missing' };
  // The cutover marker, not the seal, says whether the consumers were moved: a crash between the callback and the seal leaves a marker and no seal.
  const wasSealed = (await source.isSealed()) || !!(await readJson(target, FOLD_KEYS.cutover)) || !!(await readJson(target, FOLD_KEYS.cutoverStarted));
  if (wasSealed && typeof input.uncutover !== 'function') return { state: 'refused', reason: 'uncutover-needed' };
  // Marked first, before the seal or the consumers are touched: a crash from here on leaves a fold that refuses to delete anything
  // until this abort has finished, which is the safe direction.
  const marker = await readJson(target, FOLD_KEYS.aborted);
  if (!marker || marker.phase !== 'aborting') {
    await target.transaction((tx) => tx.put('meta', { key: FOLD_KEYS.aborted, value: canonicalJson({ at: now(), phase: 'aborting', wasSealed }) }));
    await target.flush();
  }
  if (wasSealed) {
    await input.uncutover();
    if (await source.isSealed()) await source.clearSeal();
  }
  // The manifest and the cutover marker go; the per-store records (the list of rows that are the fold's own) stay, so the next
  // fold still knows which copied rows to remove if the old database has since lost them.
  await target.transaction(async (tx) => {
    await tx.delete('meta', FOLD_KEYS.manifest);
    await tx.delete('meta', FOLD_KEYS.cutover);
    await tx.delete('meta', FOLD_KEYS.cutoverStarted);
    await tx.put('meta', { key: FOLD_KEYS.aborted, value: canonicalJson({ at: now(), phase: 'done', wasSealed }) });
  });
  await target.flush();
  if (typeof input.lock.release === 'function') input.lock.release();
  return { state: 'aborted', wasSealed, note: wasSealed ? 'the old database is unsealed and unchanged; the new database keeps whatever it gained since the cutover, and that is not in the old one' : 'the old database was never sealed and is unchanged; the new database keeps the rows already copied' };
}

// ---------- the reset: one resumable operation behind both "go back" and "start again" ----------

/**
 * Rollback (mode 'rollback') and a fresh fold (mode 'fresh') are the same seven ordered, idempotent steps, each durable, so a crash
 * resumes by calling this again. The row `fold:reset` records the mode: on resume the recorded mode wins.
 *  0. before anything is written: rollback is refused if a post-switch step exists (R7); fresh takes a NEW backup when one does (D14)
 *     and is refused, changing nothing, if that backup cannot be taken and read back through the listing
 *  1. write fold:reset {mode, backupId}: from here no fold may start except this reset's own (reset-in-progress)
 *  2. write fold:aborted so nothing reads the new store as chosen
 *  3. delete fold:complete
 *  4. clear the seal on the old store (only after complete is gone: the old store is never writable while the new one is chosen)
 *  5. delete fold:cutover and fold:cutover-started and the manifest; fresh also deletes fold:started and NO table row: blobs are shared
 *     by content, so a row the fold wrote can be the one a later step uses; the refold's sync reconciles the fold's rows. A post-switch
 *     recordStep that rewrote a fold-copied row in place is reset by the refold (it is in the record's key list); the fresh sentence says so.
 *     Never fold:keep, never the steps marker
 *  6. the caller's clearHint (the "switched" hint), so nobody is sent to the old store before it is writable
 *  7. fresh only: refold(pass), the caller's new fold; the reset ends only if it returns done
 *  8. delete fold:reset
 * @param {any} input {source, target, hash, lock, mode, clearHint?, refold?, now?, hook?}
 */
async function resetFoldRaw(input) {
  const { source, target } = input;
  if (!source || !target || typeof input.hash !== 'function') fail('fold:setup', 'resetFold needs a source, a target and a hash');
  if (!input.lock || input.lock.mode !== 'read-write') return { state: 'refused', reason: 'not-the-writer' };
  if (RUNNING.has(source) || RUNNING.has(target)) return { state: 'refused', reason: 'already-running' };
  RUNNING.add(source); RUNNING.add(target);
  try { return await resetOnce(input); } finally { RESET_GRANTS.delete(target); RUNNING.delete(source); RUNNING.delete(target); }
}

async function resetOnce(input) {
  const { source, target, hash } = input;
  const now = input.now || (() => Date.now());
  const ctx = { source, target, hash, now };
  const point = async (n) => { if (input.hook) await input.hook(n); };
  let row = await readJson(target, FOLD_KEYS.reset);
  const mode = row ? row.mode : input.mode;
  if (mode !== 'rollback' && mode !== 'fresh') fail('fold:setup', 'resetFold needs mode rollback or fresh');
  if (mode === 'fresh' && typeof input.refold !== 'function') fail('fold:setup', 'a fresh reset needs the refold callback');
  if (await readJson(target, FOLD_KEYS.cleaned)) return { state: 'refused', reason: 'old-gone' };

  let backupId = row ? row.backupId || null : null;
  if (!row) {
    const folded = await readJson(target, FOLD_KEYS.complete) || await readJson(target, FOLD_KEYS.manifest) || await readJson(target, FOLD_KEYS.cutover) || await readJson(target, FOLD_KEYS.started);
    if (!folded) return { state: 'reset', mode, note: 'nothing-to-reset' };
    const marker = await target.get('meta', STEPS_MARKER_KEY);
    if (mode === 'rollback' && marker) return { state: 'refused', reason: 'steps-written-since-move' };
    if (mode === 'fresh') {
      // The backup the reset relies on is always one that holds the live rows as they are NOW (see below). Read back through the panel listing.
      const listed = async (id) => { const v = await listBackupsRaw({ target, hash }); const b = v.backups.find((x) => x.id === id); return !!b && b.state === 'ok'; };
      try {
        // Make room first: backups are never rewritten, so without this each reset with a different live state adds a full copy. Keep
        // the newest two (the new one makes three) and the fold's own backup, which is never a candidate.
        const own = await readJson(target, FOLD_KEYS.complete) || await readJson(target, FOLD_KEYS.manifest);
        await evictBackups(target, [own && own.backupId], KEEP_BACKUPS - 1);
        // The fold's own backup is reused only when its body equals what is about to be deleted: takeBackup is content-addressed, so it
        // hands back that very backup then and writes a new one otherwise.
        {
          const b = await takeBackup(ctx);
          if (!(await listed(b.id))) return { state: 'refused', reason: 'reset-backup-failed' };
          backupId = b.id;
        }
      } catch (e) {
        if (e instanceof FoldError || (e && /refused|storage|write/i.test(String(e.message)))) return { state: 'refused', reason: 'reset-backup-failed' };
        return { state: 'refused', reason: 'reset-backup-failed' };
      }
    }
    await target.transaction((tx) => tx.put('meta', { key: FOLD_KEYS.reset, value: canonicalJson({ mode, at: now(), backupId }) }));
    await target.flush();
  }
  await point('after-reset-row');

  await target.transaction((tx) => tx.put('meta', { key: FOLD_KEYS.aborted, value: canonicalJson({ at: now(), phase: 'reset', mode }) }));
  await target.flush();
  await point('after-reset-aborted');

  await target.transaction((tx) => tx.delete('meta', FOLD_KEYS.complete));
  await target.flush();
  await point('after-reset-complete-deleted');

  if (await source.exists() && await source.isSealed()) await source.clearSeal();
  await point('after-reset-unsealed');

  await target.transaction(async (tx) => {
    await tx.delete('meta', FOLD_KEYS.manifest);
    await tx.delete('meta', FOLD_KEYS.cutover);
    await tx.delete('meta', FOLD_KEYS.cutoverStarted);
    // Fresh deletes NO table row: blobs are shared by content, so a blob the fold wrote can be the one a later step still uses. The
    // refold's own sync reconciles the fold's rows against the source using the per-store records, which stay.
    if (mode === 'fresh') await tx.delete('meta', FOLD_KEYS.started);
  });
  await target.flush();
  await point('after-reset-rows');

  if (typeof input.clearHint === 'function') await input.clearHint();
  await point('after-reset-hint');

  if (mode === 'fresh') {
    // The reset keeps the running guard across the refold; the refold gets a one-shot grant instead of the hold.
    const token = {}; RESET_GRANTS.set(target, token);
    const res = await input.refold({ [RESET_PASS]: token });
    await point('after-reset-refold');
    if (!res || res.state !== 'done') return res && typeof res === 'object' ? res : { state: 'refused', reason: 'reset-in-progress' };
  }

  await target.transaction((tx) => tx.delete('meta', FOLD_KEYS.reset));
  await target.flush();
  return { state: 'reset', mode, backupId };
}
export const resetFold = guarded(resetFoldRaw, 'resetFold');

/**
 * The fold's pre-delete backup: the snapshot and restore-log rows as the new database holds them, write-once. The id comes from the
 * body, so a different body is a different backup and an identical retry finds the same one.
 */
/** The body a backup holds: the snapshot and restore-log rows and the snapshot artifacts as the target has them now, sorted by key. */
async function currentBody(target) {
  // Sorted by key: row order is the engine's business (a replaced row moves in SQLite), and the same data must give the same backup.
  const byKey = (k) => (a, b) => (a[k] < b[k] ? -1 : a[k] > b[k] ? 1 : 0);
  const snapshots = (await target.all('snapshots')).map((r) => ({ ...r })).sort(byKey('step_id'));
  const restoreLog = (await target.all('restoreLog')).map((r) => ({ ...r })).sort(byKey('id'));
  const artifacts = (await target.all('artifacts')).filter((r) => r.key.startsWith(SNAPSHOT_PREFIX)).map((r) => ({ key: r.key, sha256: r.sha256, size: r.size, text: r.text })).sort(byKey('key'));
  return canonicalJson({ kind: 'pre-fold', snapshots, restoreLog, artifacts });
}

const KEEP_BACKUPS = 3;

async function evictBackups(target, protectedIds, keepNewest) {
  const rows = (await target.all('meta')).filter((r) => typeof r.key === 'string' && r.key.startsWith(BACKUP_PREFIX) && r.key !== LAST_BACKUP_KEY);
  const items = rows.map((r) => ({ key: r.key, id: r.key.slice(BACKUP_PREFIX.length), at: (parseBackup(r) || {}).at })).sort((a, b) => (Number.isFinite(b.at) ? b.at : -1) - (Number.isFinite(a.at) ? a.at : -1));
  const protect = new Set(protectedIds.filter(Boolean));
  const candidates = items.filter((x) => !protect.has(x.id)).slice(keepNewest);
  if (!candidates.length) return 0;
  await target.transaction(async (tx) => { for (const c of candidates) await tx.delete('meta', c.key); });
  await target.flush();
  return candidates.length;
}
/** C: an unstable end leaves the rebuild's backups behind; keep only the newest KEEP_BACKUPS so repeated attempts cannot pile them up. */
async function unstableOut(ctx, passes) {
  // Protected: the completed fold's own backup, the one a reset took first (its refold may be the thing that ended unstable) and the one
  // the manifest names. Everything else is a rebuild copy.
  const keep = [];
  for (const k of [FOLD_KEYS.complete, FOLD_KEYS.reset, FOLD_KEYS.manifest]) { const r = await readJson(ctx.target, k); if (r && typeof r.backupId === 'string') keep.push(r.backupId); }
  await evictBackups(ctx.target, keep, KEEP_BACKUPS);
  return { state: 'unstable', reason: 'fold:unstable', passes };
}

/**
 * Keep the backups under the size line and say what went. The line is bytes, not a count (his decision through the reviewer,
 * 2026-12-10); the copy that holds the way back for the step about to be taken is never removed, even when that leaves the store over
 * the line; a copy nobody can read may go. The delete and its record are written in ONE transaction, so the panel can always say a copy
 * was removed, which one, when, and how much it freed - a removal that happened without a line saying so would be the silent deletion
 * the rule exists to prevent.
 * @param {any} target the store
 * @param {(t: string) => string} hash
 * @param {string[]} protectedIds copies that may not be removed
 * @param {{ limitBytes?: number }} [options] the line, for a test that cannot make a 48 MiB backup
 * @returns {Promise<{removed: {id: string, bytes: number}[], freed: number, over: number, at: number|null}>}
 */
export async function retainBackups(target, hash, protectedIds, options = {}) {
  const limitBytes = typeof options.limitBytes === 'number' ? options.limitBytes : BACKUP_LIMIT_BYTES;
  const rows = (await target.all('meta')).filter((r) => typeof r.key === 'string' && r.key.startsWith(BACKUP_PREFIX));
  const facts = rows.map((r) => {
    const v = parseBackup(r);
    const bytes = typeof r.value === 'string' ? r.value.length : JSON.stringify(r.value === undefined ? null : r.value).length;
    return { id: r.key.slice(BACKUP_PREFIX.length), at: v && typeof v.at === 'number' ? v.at : undefined, bytes, unreadable: !v };
  });
  const plan = planRetention(facts, { limitBytes, protectedIds });
  if (!plan.remove.length) return { removed: [], freed: 0, over: plan.over, at: null };
  const at = Date.now();
  const prior = await readJsonSafe(target, BACKUP_REMOVALS_KEY);
  const log = Array.isArray(prior) ? prior : [];
  const gone = new Set(plan.remove.map((x) => x.id));
  const leftBytes = facts.filter((f) => !gone.has(f.id)).reduce((n, f) => n + f.bytes, 0);
  const entry = { at, reason: 'retention', limitBytes, removed: plan.remove.map((x) => ({ id: x.id, bytes: x.bytes })), freed: plan.freed, leftBytes };
  await target.transaction(async (tx) => {
    for (const id of gone) await tx.delete('meta', BACKUP_PREFIX + id);
    await tx.put('meta', { key: BACKUP_REMOVALS_KEY, value: canonicalJson(log.concat([entry])) });
  });
  await target.flush();
  return { removed: plan.remove, freed: plan.freed, over: plan.over, at };
}

async function takeBackup(ctx) {
  const { target, hash, now } = ctx;
  // Do NOT move this below the read. A step saved between the read and the stamp would get marker.at < backup.at while missing from the
  // body, so the backup would read as restorable without his step. Stamped first, that gap flips to the safe side (refused). Only a
  // convention check pins the order (the gap cannot be observed in a test).
  const stamped = now();
  const body = await currentBody(target);
  const checksum = hash(body);
  const baseId = `pre-fold-${checksum.slice(0, 16)}`;
  // Write-once: an existing backup with the same body is this one (an identical retry). An existing backup with a different body
  // is never rewritten and never blocks the fold: the next suffix is tried, and only if all of them are taken does the fold stop,
  // BEFORE it seals anything.
  let id = null;
  let existing = null;
  for (let n = 1; n <= 9 && id === null; n += 1) {
    const candidate = n === 1 ? baseId : `${baseId}-${n}`;
    const row = await target.get('meta', BACKUP_PREFIX + candidate);
    if (!row) { id = candidate; continue; }
    // A row that is not a backup at all (not JSON, null, no checksum) is just another taken id: step past it.
    const was = parseBackup(row);
    if (was && was.checksum === checksum && hash(was.body) === was.checksum && backupPinned(hash, was)) { id = candidate; existing = row; }
  }
  if (id === null) fail('fold:backup-exists', 'every backup id for this content is taken by a different backup; backups are never rewritten');
  const key = BACKUP_PREFIX + id;
  if (!existing) { const at = stamped; await target.transaction((tx) => tx.insert('meta', { key, value: canonicalJson({ kind: 'pre-fold', at, checksum, body, pin: pinOf(hash, 'pre-fold', at, checksum) }) })); }
  await target.flush();
  // Read it back: a backup that cannot be read is not a backup.
  const back = parseBackup(await target.get('meta', key));
  if (!back || back.checksum !== checksum || hash(back.body) !== checksum || !backupPinned(hash, back)) fail('fold:backup-unreadable', `backup ${id} did not read back`);
  await target.transaction(async (tx) => {
    await tx.put('meta', { key: LAST_BACKUP_KEY, value: canonicalJson({ id, at: now(), kind: 'pre-fold', checksum }) });
  });
  await target.flush();
  // The store grows only here, so the size line runs here. The copy just taken and the fold's own way-back copies are protected: the
  // rule may never remove the copy the person is relying on for the step in front of them.
  const protect = [id];
  for (const k of [FOLD_KEYS.complete, FOLD_KEYS.reset, FOLD_KEYS.manifest]) { const r = await readJson(target, k); if (r && typeof r.backupId === 'string') protect.push(r.backupId); }
  const retained = await retainBackups(target, hash, protect);
  return { id, checksum, pin: back.pin, retained };
}

/**
 * Whether a rollback to this backup is allowed once the fold has started. Restoring a backup from before the fold would silently
 * drop folded snapshots whose source is already deleted, so it is refused, and the fold's own backup is offered.
 * A backup taken in the same millisecond as the fold's start counts as BEFORE it: the safe side.
 * @returns {Promise<{ok:true}|{ok:false, reason:'rollback-predates-fold', offer:string|null}|{ok:false, reason:'no-such-backup'}>}
 */
async function checkRollbackRaw(target, backupId, hash) {
  if (typeof hash !== 'function') fail('fold:setup', 'checkRollback needs the hash, to check the fold backup\'s pinned kind and time');
  const backup = await readJson(target, BACKUP_PREFIX + backupId);
  if (!backup) return { ok: false, reason: RR.noSuchBackup };
  // R7 (D6): once a step has been saved after the move, no backup is restorable: it would drop that step silently. The marker is a
  // row written in the same transaction as that step, so its presence means a step really was saved.
  // The marker records WHEN it was written: only a backup taken at or before that moment lacks the step, so only those are refused. The
  // same millisecond counts as before (the safe side). A marker with no readable time refuses everything, as before.
  const markerRow = await target.get('meta', STEPS_MARKER_KEY);
  if (markerRow) {
    let at = null;
    try { at = JSON.parse(markerRow.value).at; } catch { at = null; }
    // A first post-move step cannot predate the fold: a marker earlier than the OLDEST backup the fold took (-5, 0, seconds instead of
    // milliseconds) is unreadable and refuses every backup. The oldest backup is used, not fold:started, because a fresh reset rewrites
    // fold:started to a time later than the step, which would refuse the very backup that holds it.
    const times = (await target.all('meta')).filter((r) => typeof r.key === 'string' && r.key.startsWith(BACKUP_PREFIX)).map((r) => parseBackup(r)).filter(Boolean).map((b) => b.at).filter(Number.isFinite);
    const floor = times.length ? Math.min(...times) : Infinity;
    if (!Number.isFinite(at) || at < floor || !Number.isFinite(backup.at) || backup.at <= at) return { ok: false, reason: RR.stepsSince };
  }
  const started = await readJson(target, FOLD_KEYS.started);
  if (!started) return { ok: true };
  // The fold's own backup is the one a rollback is offered; it is taken after the fold started and is always allowed, but only
  // when its kind and time still match the pin made with its checksum. A row that merely says 'pre-fold' is an ordinary row.
  if (backupPinned(hash, backup)) return { ok: true };
  if (backup.at <= started.at) {
    // The offer comes from the fold's own records, never from the lastBackup row, which anything may rewrite.
    const own = await readJson(target, FOLD_KEYS.complete) || await readJson(target, FOLD_KEYS.manifest);
    const last = await readJson(target, LAST_BACKUP_KEY);
    return { ok: false, reason: RR.predatesFold, offer: own && own.backupId ? own.backupId : last && last.kind === 'pre-fold' ? last.id : null };
  }
  return { ok: true };
}

// ---------- the backups a person can see, and the restore behind the button ----------

const readJsonSafe = async (target, key) => { try { const row = await target.get('meta', key); return row ? JSON.parse(row.value) : null; } catch { return null; } };

/**
 * Every backup row, read-only, with whether it can be trusted and whether a restore of it would be honoured RIGHT NOW. The panel
 * draws this and nothing else: a backup is `restorable` only when `restoreBackup` would accept it, so a button never fails when
 * pressed for a reason this call could have named.
 * @returns {Promise<{fold:'none'|'running'|'done', own:string|null, backups:any[], removals:any[], rollback:{id:string, offered:true}|null}>}
 */
async function listBackupsRaw(input) {
  const { target, hash } = input;
  const started = await readJsonSafe(target, FOLD_KEYS.started);
  const manifest = await readJsonSafe(target, FOLD_KEYS.manifest);
  const complete = await readJsonSafe(target, FOLD_KEYS.complete);
  const cleaned = await readJsonSafe(target, FOLD_KEYS.cleaned);
  const fold = complete || cleaned ? 'done' : started && manifest ? 'running' : 'none';
  const own = complete || manifest;
  const rows = (await target.all('meta')).filter((r) => typeof r.key === 'string' && r.key.startsWith(BACKUP_PREFIX));
  const backups = [];
  for (const row of rows) {
    const id = row.key.slice(BACKUP_PREFIX.length);
    const v = parseBackup(row);
    const item = { id, kind: null, at: null, state: 'damaged', reason: DR.unreadable, restorable: false, counts: { snapshots: 0, restoreLog: 0 }, bytes: typeof row.value === 'string' ? row.value.length : JSON.stringify(row.value === undefined ? null : row.value).length };
    if (v) {
      item.kind = typeof v.kind === 'string' ? v.kind : null;
      item.at = typeof v.at === 'number' ? v.at : null;
      let reason = null;
      if (hash(v.body) !== v.checksum) reason = DR.checksum;
      else if (own && own.backupId === id && manifest && (v.checksum !== manifest.backupChecksum || v.pin !== manifest.backupPin)) reason = DR.manifest;
      else if (v.kind === 'pre-fold' && !backupPinned(hash, v)) reason = DR.pin;
      else if (own && own.backupId === id && v.kind !== 'pre-fold') reason = DR.pin;
      if (!reason) {
        try { const body = JSON.parse(v.body); item.counts = { snapshots: Array.isArray(body.snapshots) ? body.snapshots.length : 0, restoreLog: Array.isArray(body.restoreLog) ? body.restoreLog.length : 0 }; item.state = 'ok'; item.reason = null; } catch { item.reason = DR.unreadable; }
      } else item.reason = reason;
    }
    if (item.state === 'ok') {
      if (fold === 'running') { item.why = RR.foldRunning; } else {
        const c = /** @type {any} */ (await checkRollbackRaw(target, id, hash));
        if (c.ok) item.restorable = true; else { item.why = c.reason; if ('offer' in c) item.offer = c.offer; }
      }
    }
    backups.push(item);
  }
  backups.sort((a, b) => (b.at || 0) - (a.at || 0) || (a.id < b.id ? -1 : 1));
  const ownId = own && own.backupId;
  const offered = fold === 'done' && ownId ? backups.find((b) => b.id === ownId) : null;
  // What retention removed, so the panel can say it happened without asking a question at the time.
  const logged = await readJsonSafe(target, BACKUP_REMOVALS_KEY);
  const removals = (Array.isArray(logged) ? logged : []).filter((e) => e && typeof e === 'object');
  return { fold, own: ownId || null, backups, removals, rollback: offered && offered.restorable ? { id: offered.id, offered: true } : null };
}

/**
 * Remove ONE backup, the one the person picked. Nothing calls this on its own: retention is a warning and a manual action, never a cap
 * (the person's own backups are not the app's to delete). Everything is decided before anything is written: the writer lock, the fold,
 * the id, and the one backup the fold's own complete row names - that one is the way back to before the move, so it is refused rather
 * than quietly taken away. A damaged backup can be removed: it is unreadable, and keeping it is not protection.
 */
async function removeBackupRaw(input) {
  const { target, hash, id } = input;
  if (!input.lock || input.lock.mode !== 'read-write') return { state: 'refused', reason: RR.notWriter };
  if (RUNNING.has(target)) return { state: 'refused', reason: RR.alreadyRunning };
  RUNNING.add(target);
  try {
    const view = await listBackupsRaw({ target, hash });
    const item = view.backups.find((b) => b.id === id);
    if (!item) return { state: 'refused', reason: RR.noSuchBackup };
    if (view.fold === 'running') return { state: 'refused', reason: RR.foldRunning };
    if (view.own && view.own === id) return { state: 'refused', reason: RR.manifestBackup };
    await target.transaction(async (/** @type {any} */ tx) => { await tx.delete('meta', BACKUP_PREFIX + id); });
    return { state: 'removed', id };
  } finally {
    RUNNING.delete(target);
  }
}

/**
 * Put a backup's rows back. Everything is decided before anything is written: the lock, the fold, the backup's own check and the
 * rollback rule. A safety copy of what is about to be replaced is written first (so the restore can be undone with the same
 * call), then the live snapshot, restore-log and snapshot-artifact rows are replaced in ONE transaction: all of it or none of it.
 * What the new database gained since the backup is not in the backup and is gone from the live rows (it stays in the safety copy).
 */
async function restoreBackupRaw(input) {
  const { target, hash, id } = input;
  const now = input.now || (() => Date.now());
  if (!input.lock || input.lock.mode !== 'read-write') return { state: 'refused', reason: RR.notWriter };
  if (RUNNING.has(target)) fail('fold:already-running', 'a fold, an abort or a restore is already running on this database');
  RUNNING.add(target);
  try {
    const view = await listBackupsRaw({ target, hash });
    const item = view.backups.find((b) => b.id === id);
    if (!item) return { state: 'refused', reason: RR.noSuchBackup };
    if (view.fold === 'running') return { state: 'refused', reason: RR.foldRunning };
    if (item.state !== 'ok') return { state: 'refused', reason: RR.backupDamaged, detail: item.reason };
    if (!item.restorable) return { state: 'refused', reason: item.why || RR.notRestorable, offer: item.offer || null };
    const v = parseBackup(await target.get('meta', BACKUP_PREFIX + id));
    const body = JSON.parse(v.body);
    // The safety copy: what is about to be replaced, written once under the name its own content gives.
    const live = await currentBody(target);
    const liveSum = hash(live);
    const safetyId = `before-restore-${liveSum.slice(0, 16)}`;
    if (!(await target.get('meta', BACKUP_PREFIX + safetyId))) {
      // The safety copy is the first write. When the store refuses it, nothing of the live history has been touched yet, and the
      // honest answer is "the write failed", not "the backup is not restorable".
      try { await target.transaction((tx) => tx.insert('meta', { key: BACKUP_PREFIX + safetyId, value: canonicalJson({ kind: 'before-restore', at: now(), checksum: liveSum, body: live }) })); }
      catch { return { state: 'refused', reason: RR.writeFailed }; }
    }
    await target.flush();
    const at = typeof v.at === 'number' ? v.at : now();
    // The main write is one transaction: when the store refuses it nothing of the live history changed, the safety copy is already kept,
    // and the honest answer is the same as for the safety write.
    try { await target.transaction(async (tx) => {
      for (const r of await target.all('snapshots')) await tx.delete('snapshots', pkOf('snapshots', r));
      for (const r of await target.all('restoreLog')) await tx.delete('restoreLog', pkOf('restoreLog', r));
      for (const r of await target.all('artifacts')) if (r.key.startsWith(SNAPSHOT_PREFIX)) await tx.delete('artifacts', r.key);
      for (const r of body.snapshots || []) await tx.insert('snapshots', r);
      for (const r of body.restoreLog || []) await tx.insert('restoreLog', r);
      for (const r of body.artifacts || []) await tx.insert('artifacts', { ...r, created_at: at });
    }); } catch { return { state: 'refused', reason: RR.writeFailed }; }
    await target.flush();
    return { state: 'restored', id, safetyId, counts: item.counts };
  } finally { RUNNING.delete(target); }
}

// ---------- the facts the decider reads (packages/persistence/step-store-states.js) ----------

export const STEPS_ACK_KEY = 'steps:acknowledged';

/** The old copy's steps that were never brought across: source snapshot ids the fold's own per-store record does not list. */
async function broughtStepsUnchanged({ source, hash, ids, manifest }) {
  const skip = new Set(ids);
  const mapped = (await source.readStore('snapshots')).filter((r) => !(r && skip.has(r.id))).map((r) => mapRecord(hash, 'snapshots', r));
  const sum = storeChecksum(hash, mapped.map((m) => recordChecksum(hash, m.pk, m.json, m.blob)));
  return sum === manifest.snapshots;
}

async function oldOnlyIds(target, source) {
  if (!source || !(await source.exists())) return [];
  if (typeof source.isEmptied === 'function' && await source.isEmptied()) return [];
  const record = await readJsonSafe(target, FOLD_KEYS.store('snapshots'));
  const brought = new Set(record && Array.isArray(record.keys) ? record.keys : []);
  return (await source.readStore('snapshots')).map((r) => r && r.id).filter((id) => typeof id === 'string' && !brought.has(id)).sort();
}

/**
 * Integrity of the key-store step history once the move is complete. Before any step was saved after the move the fold's own rows
 * must still match the checksums the complete row recorded, so a missing row is 'missing' and a changed one 'damaged'. After one,
 * rows are legitimately replaced and evicted, so only what must hold in EVERY state is checked: every snapshot row parses ('damaged'),
 * every blob a row names exists ('missing'), and the order counter is not below a row's order ('rewound'). That last check is weaker
 * than "older than at the fold": nothing records the counter at the fold.
 *
 * KNOWN LIMIT (decided 2026-12-03, not fixed on purpose): once a step has been saved after the move (the marker exists), these
 * checks cannot tell "rows were deleted" from "rows were evicted or replaced as they legitimately are". So with a marker, all the
 * post-move step rows deleted, the fold-brought step-1 row deleted alone, a deleted usage row, or an unparsable usage row can still
 * read state 7. Closing it needs the complete row to record the row count and usage.order at the fold; that changes the shape of a
 * row older code already wrote and half the paths would not know it, so it is a documented limit instead of a late format change.
 */
async function keyStoreIntegrity(target, hash, complete, hasMarker) {
  if (!hasMarker) {
    for (const store of FOLD_STORES) {
      const table = TABLE_OF[store];
      const record = await readJsonSafe(target, FOLD_KEYS.store(store));
      const keys = record && Array.isArray(record.keys) ? record.keys : null;
      if (!keys) return 'missing';
      const rows = new Map((await target.all(table)).map((r) => [pkOf(table, r), r]));
      if (keys.some((k) => !rows.has(k))) return 'missing';
      const want = complete.manifest && complete.manifest[store];
      if (storeChecksum(hash, keys.map((k) => recordChecksum(hash, ...targetParts(table, rows.get(k))))) !== want) return 'damaged';
    }
    return 'ok';
  }
  const blobKeys = new Set((await target.all('artifacts')).map((r) => r.key));
  let maxOrder = 0;
  for (const row of await target.all('snapshots')) {
    let rec; try { rec = JSON.parse(row.files); } catch { return 'damaged'; }
    if (!rec || typeof rec !== 'object') return 'damaged';
    for (const e of Array.isArray(rec.entries) ? rec.entries : []) if (e && e.status === 'captured' && !blobKeys.has(e.blobKey)) return 'missing';
    if (Number.isFinite(rec.order)) maxOrder = Math.max(maxOrder, rec.order);
  }
  const usage = await readJsonSafe(target, SNAPSHOT_PREFIX + 'usage');
  if (usage && Number.isFinite(usage.order) && usage.order < maxOrder) return 'rewound';
  return 'ok';
}

/**
 * Read the facts decideStepStore needs. `keyStore` is the caller's bounded open: 'unavailable' on a timeout or an open error, and then
 * nothing else is read (the decider chooses no store). `lockElsewhere` is whether another window holds the writer lock;
 * `markerAtOpen` is the marker row's value when this window opened (undefined on the first read); `resumeFailed` is the caller's
 * result of the D8 resume. Never writes.
 * @param {any} input @returns {Promise<any>}
 */
export async function readStepFacts(input) {
  const { target, source, hash } = input;
  const keyStore = input.keyStore === 'ok' ? 'ok' : 'unavailable';
  const f = { keyStore, integrity: 'ok', takeover: 'ok', abortedBy: null, oldOnlySteps: 0, started: false, cutoverStarted: false, cutover: false, manifest: false, complete: false, aborted: false, reset: false, sealed: false, runningHere: false, runningElsewhere: false, hint: input.hint === true, marker: false, markerChanged: false, resumeFailed: input.resumeFailed === true, oldRemovalPending: false, oldLostRows: false, oldChanged: false, abortUnfinished: false, migrated: false };
  if (keyStore !== 'ok') {
    // The old copy is a separate database: whether it is closed is still readable, and a closed one is never written.
    try { f.sealed = !!source && await source.exists() && await source.isSealed(); } catch { f.sealed = false; }
    return f;
  }
  if (!target || typeof hash !== 'function') fail('fold:setup', 'readStepFacts needs a target and a hash');
  const row = (k) => readJsonSafe(target, k);
  const [started, cutoverStarted, cutover, manifest, complete, aborted, reset, cleaned, keep] = await Promise.all([FOLD_KEYS.started, FOLD_KEYS.cutoverStarted, FOLD_KEYS.cutover, FOLD_KEYS.manifest, FOLD_KEYS.complete, FOLD_KEYS.aborted, FOLD_KEYS.reset, FOLD_KEYS.cleaned, FOLD_KEYS.keep].map(row));
  Object.assign(f, { started: !!started, cutoverStarted: !!cutoverStarted, cutover: !!cutover, manifest: !!manifest, complete: !!complete, aborted: !!aborted, reset: !!reset });
  // The fold's own precondition, read as a fact so the screen never offers a start the engine would refuse: without the
  // completed project-copy migration the answer is the unmigrated variant of state 1 - no button, the steps keep saving.
  const migration = await row(MIGRATION_KEY);
  f.migrated = !!(migration && migration.state === 'complete');
  const here = !!source && (RUNNING.has(source) || RUNNING.has(target));
  f.runningHere = here;
  f.runningElsewhere = !here && input.lockElsewhere === true && !!(started || cutoverStarted || cutover || manifest) && !complete;
  f.abortUnfinished = !!aborted && aborted.phase !== 'done' && aborted.phase !== 'reset';
  f.abortedBy = aborted ? (aborted.phase === 'reset' ? 'reset' : 'user') : null;
  const markerRow = await target.get('meta', STEPS_MARKER_KEY);
  f.marker = !!markerRow;
  if (input.markerAtOpen !== undefined) f.markerChanged = (markerRow ? markerRow.value : null) !== input.markerAtOpen;
  const sourceThere = !!source && await source.exists();
  f.sealed = sourceThere && await source.isSealed();
  if (cutover && !complete && sourceThere && manifest && manifest.stores && !(typeof source.isEmptied === 'function' && await source.isEmptied())) {
    // The same look the engine takes (step 5): if the old copy no longer matches the manifest after the cutover, only the reset gets out.
    f.oldChanged = (await storesChangedSince({ source, target, hash }, { stores: manifest.stores })).length > 0;
  }
  // 3: before the cutover, rows REMOVED from the old copy since the manifest are refused by the engine on every retry (old-lost-rows): a
  // fact of its own, so the decider offers no move the engine will refuse. The same look the engine takes.
  if (!cutover && !complete && manifest && manifest.stores && sourceThere && !(typeof source.isEmptied === 'function' && await source.isEmptied())) {
    const stale = await storesChangedSince({ source, target, hash }, { stores: manifest.stores });
    f.oldLostRows = stale.length > 0 && (await storesWithLostRows({ source, target, hash }, stale)).length > 0;
  }
  if (complete) {
    f.integrity = await keyStoreIntegrity(target, hash, complete, f.marker);
    f.oldRemovalPending = complete.old === 'delete' && !cleaned && !keep && sourceThere;
    if (sourceThere && !(typeof source.isEmptied === 'function' && await source.isEmptied())) {
      const changed = await storesChangedSince({ source, target, hash }, { stores: complete.manifest || {} });
      if (changed.length) {
        // D10: when the key store also took steps (marker) and the old copy gained steps the fold never brought across, steps exist in
        // BOTH places: state 19, not a failed takeover. The acknowledged list (D15) is not counted again until the old copy changes.
        // Any other change to the old copy (or any change with no step after the move) is a failed takeover: state 16.
        const ids = f.marker ? await oldOnlyIds(target, source) : [];
        // The change is "only steps" if the snapshot rows the fold BROUGHT are exactly as the manifest saw them. A brought step edited or
        // removed in the old copy is a change to the move itself, never counted as a new step.
        const keptUnchanged = ids.length > 0 && await broughtStepsUnchanged({ source, hash, ids, manifest: complete.manifest || {} });
        if (ids.length > 0 && keptUnchanged) {
          const ack = await readJsonSafe(target, STEPS_ACK_KEY);
          const sum = hash(ids.join('\n'));
          f.oldOnlySteps = ack && ack.sum === sum ? 0 : ids.length;
          Object.defineProperty(f, 'oldOnlySum', { value: sum, enumerable: false });
        } else f.takeover = 'failed';
      }
    }
  }
  return f;
}

/** The person has seen state 19's sentence: remember the old copy's steps as they are, so it is drawn again only if they change. */
export async function acknowledgeOldSteps(input) {
  const { target, source, hash } = input;
  const ids = await oldOnlyIds(target, source);
  // KNOWN LIMIT: the sum covers old-only step IDS, not their content. An old-only step edited in place under the same id is acknowledged as
  // already seen. Narrow (a step row is written once), recorded here and in docs/P9_SWITCH_DESIGN.md rather than changed in this design.
  // The person acknowledges the list they were SHOWN. If the old copy gained or lost a step since, nothing is recorded: they are shown the new list.
  if (typeof input.seenSum !== 'string' || input.seenSum !== hash(ids.join('\n'))) return { acknowledged: 0, refused: 'changed' };
  await target.transaction((tx) => tx.put('meta', { key: STEPS_ACK_KEY, value: canonicalJson({ sum: hash(ids.join('\n')), n: ids.length }) }));
  await target.flush();
  return { acknowledged: ids.length };
}
