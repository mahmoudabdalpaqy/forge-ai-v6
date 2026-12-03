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

export const FOLD_STORES = Object.freeze(['blobs', 'snapshots', 'journal', 'meta']);
export const SNAPSHOT_PREFIX = 'snapshot:';
export const MIGRATION_KEY = 'migration';
export const FOLD_KEYS = Object.freeze({
  started: 'fold:started',
  complete: 'fold:complete',
  cleaned: 'fold:cleaned',
  store: (name) => `fold:store:${name}`,
});
export const BACKUP_PREFIX = 'backup:';
export const LAST_BACKUP_KEY = 'lastBackup';
const MAX_VERIFY_PASSES = 5;

export class FoldError extends Error {
  /** @param {string} code @param {string} message */
  constructor(code, message) { super(message); this.name = 'FoldError'; this.code = code; }
}
const fail = (code, message) => { throw new FoldError(code, message); };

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

/** The same checksum, computed from a row already in the target. Shares `recordChecksum` with the source side. */
function targetChecksum(hash, table, row) {
  if (table === 'artifacts') return recordChecksum(hash, row.key, canonicalJson({ key: row.key, sha256: row.sha256, size: row.size }), row.text);
  const pk = table === 'snapshots' ? row.step_id : table === 'restoreLog' ? row.id : row.key;
  const plain = table === 'snapshots' ? { step_id: row.step_id, created_at: row.created_at, files: row.files, bytes: row.bytes }
    : table === 'restoreLog' ? { id: row.id, step_id: row.step_id, at: row.at, record: row.record } : { key: row.key, value: row.value };
  return recordChecksum(hash, pk, canonicalJson(plain), '');
}

const TABLE_OF = { blobs: 'artifacts', snapshots: 'snapshots', journal: 'restoreLog', meta: 'meta' };
/** The rows the fold owns in each table: everything in restoreLog and snapshots, and only `snapshot:` keys elsewhere. */
function owned(table, row) {
  if (table === 'artifacts') return row.key.startsWith(SNAPSHOT_PREFIX);
  if (table === 'meta') return row.key.startsWith(SNAPSHOT_PREFIX);
  return true;
}
const pkOf = (table, row) => (table === 'snapshots' ? row.step_id : table === 'restoreLog' ? row.id : row.key);

const readJson = async (target, key) => {
  const row = await target.get('meta', key);
  if (!row) return null;
  try { return JSON.parse(row.value); } catch { return fail('fold:bad-record', `meta ${key} is not JSON`); }
};

/**
 * Copy one store if the destination does not already match the source. Returns {changed, count, checksum}.
 * A progress record is a memory of a past verification, never a licence to skip one: the destination is re-read and compared
 * with the source every time.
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

  const have = (await target.all(table)).filter((r) => owned(table, r));
  const haveMap = new Map(have.map((r) => [pkOf(table, r), targetChecksum(hash, table, r)]));
  const same = haveMap.size === wanted.size && [...wanted].every(([pk, sum]) => haveMap.get(pk) === sum);
  const progress = await readJson(target, FOLD_KEYS.store(store));
  if (same && progress && progress.checksum === checksum && progress.copied === records.length) return { changed: false, count: records.length, checksum };

  // Rows and the store's own progress record in ONE transaction: the store is copied with its record or neither.
  await target.transaction(async (tx) => {
    for (const [pk] of haveMap) if (!wanted.has(pk)) await tx.delete(table, pk);
    for (const m of mapped) {
      if (haveMap.get(m.pk) === wanted.get(m.pk)) continue;
      const row = table === 'artifacts' ? { ...m.row, created_at: safeInt(now(), 'created_at') } : m.row;
      await tx.put(table, row);
    }
    await tx.put('meta', { key: FOLD_KEYS.store(store), value: canonicalJson({ copied: records.length, verified: true, checksum, at: now() }) });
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

/**
 * Run (or resume) the fold. Every restart takes the same path: nothing is skipped on the strength of a record.
 * @param {{source:any, target:any, hash:(t:string)=>string, lock?:any, cutover:()=>Promise<void>, now?:()=>number, hook?:(name:string)=>Promise<void>|void}} input
 * @returns {Promise<{state:'done'|'refused'|'blocked'|'unstable', reason?:string, note?:string, backupId?:string, checksums?:any, passes?:number}>}
 */
export async function runFold(input) {
  const { source, target, hash } = input;
  if (!source || !target || typeof hash !== 'function') fail('fold:setup', 'runFold needs a source, a target and a hash');
  if (typeof input.cutover !== 'function') return { state: 'refused', reason: 'no-cutover' };
  const now = input.now || (() => Date.now());
  const ctx = { source, target, hash, now, point: async (n) => { if (input.hook) await input.hook(n); } };

  // Same instance lock as migration: only the one read-write tab folds.
  if (!input.lock || input.lock.mode !== 'read-write') return { state: 'refused', reason: 'not-the-writer' };

  const cleaned = await readJson(target, FOLD_KEYS.cleaned);
  if (cleaned) return { state: 'done', note: 'already-cleaned' };

  // Precondition: the migration is complete. A declined or unfinished migration is never folded into.
  const migration = await readJson(target, MIGRATION_KEY);
  if (!migration || migration.state !== 'complete') return { state: 'refused', reason: 'fold-precondition' };

  // Resume after the delete: the proof was taken before it, so an absent old database after `fold:complete` is the finished state.
  if (!(await source.exists())) {
    if (!(await readJson(target, FOLD_KEYS.complete))) return { state: 'refused', reason: 'source-missing' };
    await target.transaction((tx) => tx.put('meta', { key: FOLD_KEYS.cleaned, value: canonicalJson({ at: now(), note: 'old-database-was-absent' }) }));
    await target.flush();
    return { state: 'done', note: 'old-database-was-absent' };
  }

  // A fold with any open connection to the old database refuses to start. It can only see this through a blocked upgrade or
  // delete, so it asks the source before it writes a single row.
  if (await source.probe() === 'blocked') return { state: 'refused', reason: 'open-connection' };

  if (!(await readJson(target, FOLD_KEYS.started))) {
    await target.transaction((tx) => tx.put('meta', { key: FOLD_KEYS.started, value: canonicalJson({ at: now() }) }));
    await target.flush();
  }

  // 1. copy, store by store (blobs first, so a snapshot's references exist when it is copied)
  await passOverStores(ctx);
  await ctx.point('after-copy');

  // 2. cut over and seal: the old store is read-only from here
  if (!(await source.isSealed())) {
    try { await input.cutover(); } catch (e) { return { state: 'refused', reason: 'cutover-failed', note: String(e && e.message) }; }
    await ctx.point('after-cutover');
    await source.writeSeal();
  }
  await ctx.point('after-seal');
  if (!(await source.isSealed())) return { state: 'refused', reason: 'seal-missing' };

  // 3. verify: fresh passes until one finds nothing to redo
  let passes = 0;
  let last;
  for (;;) {
    passes += 1;
    last = await passOverStores(ctx);
    if (!last.changed) break;
    if (passes >= MAX_VERIFY_PASSES) return { state: 'unstable', reason: 'fold:unstable', passes };
  }
  await ctx.point('after-verify');

  // 4. the fold's own backup, taken while the old database still exists
  const total = hash(FOLD_STORES.map((s) => `${s}=${last.checksums[s]}`).join('\n'));
  const backupId = `pre-fold-${total.slice(0, 16)}`;
  await takeBackup(ctx, backupId, total);
  await ctx.point('after-backup');

  // 5. complete, only now
  await target.transaction((tx) => tx.put('meta', { key: FOLD_KEYS.complete, value: canonicalJson({ at: now(), checksum: total, backupId }) }));
  await target.flush();
  await ctx.point('after-complete');

  // 6. delete the old database. An absent one is a success. A blocked one is a named state, not a hang and not a success.
  const deleted = await source.deleteDatabase();
  if (deleted === 'blocked') return { state: 'blocked', reason: 'close-other-window', backupId };
  await ctx.point('after-delete');
  const note = deleted === 'absent' ? 'old-database-was-absent' : 'deleted';
  await target.transaction((tx) => tx.put('meta', { key: FOLD_KEYS.cleaned, value: canonicalJson({ at: now(), note }) }));
  await target.flush();
  return { state: 'done', note, backupId, checksums: last.checksums, passes };
}

/** The fold's pre-delete backup: the snapshot and restore-log rows as the new database holds them, write-once. */
async function takeBackup(ctx, id, total) {
  const { target, hash, now } = ctx;
  const key = BACKUP_PREFIX + id;
  // Sorted by key: row order is the engine's business (a replaced row moves in SQLite), and the same data must give the same backup.
  const byKey = (k) => (a, b) => (a[k] < b[k] ? -1 : a[k] > b[k] ? 1 : 0);
  const snapshots = (await target.all('snapshots')).map((r) => ({ ...r })).sort(byKey('step_id'));
  const restoreLog = (await target.all('restoreLog')).map((r) => ({ ...r })).sort(byKey('id'));
  const artifacts = (await target.all('artifacts')).filter((r) => r.key.startsWith(SNAPSHOT_PREFIX)).map((r) => ({ key: r.key, sha256: r.sha256, size: r.size, text: r.text })).sort(byKey('key'));
  const body = canonicalJson({ kind: 'pre-fold', foldChecksum: total, snapshots, restoreLog, artifacts });
  const checksum = hash(body);
  const existing = await target.get('meta', key);
  if (existing) {
    // Write-once: the same id means the same content, or it is a collision and the fold stops.
    const was = JSON.parse(existing.value);
    if (was.checksum !== checksum) fail('fold:backup-exists', `backup ${id} exists with different content; backups are never rewritten`);
  } else {
    await target.transaction((tx) => tx.insert('meta', { key, value: canonicalJson({ kind: 'pre-fold', at: now(), checksum, body }) }));
  }
  await target.flush();
  // Read it back: a backup that cannot be read is not a backup.
  const back = await target.get('meta', key);
  if (!back || JSON.parse(back.value).checksum !== hash(JSON.parse(back.value).body)) fail('fold:backup-unreadable', `backup ${id} did not read back`);
  await target.transaction(async (tx) => {
    await tx.put('meta', { key: LAST_BACKUP_KEY, value: canonicalJson({ id, at: now(), kind: 'pre-fold', checksum }) });
  });
  await target.flush();
}

/**
 * Whether a rollback to this backup is allowed once the fold has started. Restoring a backup from before the fold would silently
 * drop folded snapshots whose source is already deleted, so it is refused, and the fold's own backup is offered.
 * A backup taken in the same millisecond as the fold's start counts as BEFORE it: the safe side.
 * @returns {Promise<{ok:true}|{ok:false, reason:'rollback-predates-fold', offer:string|null}|{ok:false, reason:'no-such-backup'}>}
 */
export async function checkRollback(target, backupId) {
  const backup = await readJson(target, BACKUP_PREFIX + backupId);
  if (!backup) return { ok: false, reason: 'no-such-backup' };
  const started = await readJson(target, FOLD_KEYS.started);
  if (!started) return { ok: true };
  // The fold's own backup is the one a rollback is offered; it is taken after the fold started and is always allowed.
  if (backup.kind === 'pre-fold') return { ok: true };
  if (backup.at <= started.at) {
    const last = await readJson(target, LAST_BACKUP_KEY);
    return { ok: false, reason: 'rollback-predates-fold', offer: last && last.kind === 'pre-fold' ? last.id : null };
  }
  return { ok: true };
}
