// packages/persistence/snapshot-fold-targets.js
// Two destinations and one source model for the fold (snapshot-fold.js), none of them wired to the app.
//   memoryTarget   : tables in Maps, atomic transactions, and a DURABLE image that only flush() advances, so a test can lose
//                    everything that was committed but never flushed.
//   sqlTarget      : the same interface over any driver shaped {exec(sql), run(sql, params), all(sql, params)}. The unit suite hands
//                    it node:sqlite; this file imports no engine.
//   memorySource   : a model of the old IndexedDB: stores, open connections that block upgrade and delete, and a seal that
//                    refuses writes made through the old code path.
// What these are NOT: an IndexedDB, a browser, or the wasm engine. A source model proves what the fold does against the
// behaviour it was told about, not against a browser.

import { assertBindable } from './values.js';

const COLUMNS = {
  artifacts: { pk: 'key', cols: ['key', 'sha256', 'text', 'size', 'created_at'] },
  snapshots: { pk: 'step_id', cols: ['step_id', 'created_at', 'files', 'bytes'] },
  restoreLog: { pk: 'id', cols: ['id', 'step_id', 'at', 'record'] },
  meta: { pk: 'key', cols: ['key', 'value'] },
};
const clone = (v) => (v === undefined ? v : JSON.parse(JSON.stringify(v)));

/** A memory target rebuilt from `image()`. */
export function memoryTargetFromImage(img) {
  return memoryTarget(new Map(Object.keys(COLUMNS).map((t) => [t, new Map(((img && img[t]) || []).map((r) => [r[COLUMNS[t].pk], clone(r)]))])));
}

export function memoryTarget(initial) {
  let tables = new Map(Object.keys(COLUMNS).map((t) => [t, new Map()]));
  let durable = null;
  const snap = () => new Map([...tables].map(([t, m]) => [t, new Map([...m].map(([k, v]) => [k, clone(v)]))]));
  if (initial) { tables = initial; }
  durable = snap();
  const api = {
    flushes: 0,
    async get(table, pk) { const r = tables.get(table).get(pk); return r ? clone(r) : null; },
    async all(table) { return [...tables.get(table).values()].map(clone); },
    async transaction(fn) {
      const before = snap();
      const tx = {
        get: async (t, pk) => api.get(t, pk),
        put: async (t, row) => { tables.get(t).set(row[COLUMNS[t].pk], clone(row)); },
        insert: async (t, row) => {
          const pk = row[COLUMNS[t].pk];
          if (tables.get(t).has(pk)) throw new Error(`UNIQUE constraint failed: ${t}.${COLUMNS[t].pk}`);
          tables.get(t).set(pk, clone(row));
        },
        delete: async (t, pk) => { tables.get(t).delete(pk); },
      };
      try { return await fn(tx); } catch (e) { tables = before; throw e; }
    },
    async flush() { api.flushes += 1; durable = snap(); },
    /** The durable image as plain JSON, so a page can keep it somewhere that survives the page being killed. */
    image() { return Object.fromEntries([...durable].map(([t, m]) => [t, [...m.values()].map(clone)])); },
    /** What a kill leaves behind: the last flushed image. */
    killed() { return memoryTarget(new Map([...durable].map(([t, m]) => [t, new Map([...m].map(([k, v]) => [k, clone(v)]))]))); },
  };
  return api;
}

const G = /** @type {any} */ (globalThis);
const enc = new G.TextEncoder();
const dec = new G.TextDecoder('utf-8', { ignoreBOM: true });
export function sqlTarget(driver, options) {
  const opts = options || {};
  const bind = (t, row) => COLUMNS[t].cols.map((c) => {
    const v = row[c];
    if (c === 'text') return enc.encode(v);
    if (typeof v === 'number') return assertBindable(v, `${t}.${c}`);
    return v;
  });
  const unbind = (t, r) => {
    if (!r) return null;
    const out = {};
    for (const c of COLUMNS[t].cols) out[c] = c === 'text' ? dec.decode(r.bytes_) : r[c];
    return out;
  };
  const sel = (t) => COLUMNS[t].cols.map((c) => (c === 'text' ? 'bytes AS bytes_' : c === 'size' ? 'size' : c)).join(', ');
  const col = (t, c) => (t === 'artifacts' && c === 'text' ? 'bytes' : c);
  const insertSql = (t, verb) => `${verb} INTO ${t} (${COLUMNS[t].cols.map((c) => col(t, c)).join(', ')}) VALUES (${COLUMNS[t].cols.map(() => '?').join(', ')})`;
  const read = (t, where, params) => driver.all(`SELECT ${sel(t)} FROM ${t} ${where}`, params).map((r) => unbind(t, r));
  let depth = 0;
  const ops = {
    get: async (t, pk) => read(t, `WHERE ${COLUMNS[t].pk} = ?`, [pk])[0] || null,
    put: async (t, row) => { driver.run(insertSql(t, 'INSERT OR REPLACE'), bind(t, row)); },
    insert: async (t, row) => { driver.run(insertSql(t, 'INSERT'), bind(t, row)); },
    delete: async (t, pk) => { driver.run(`DELETE FROM ${t} WHERE ${COLUMNS[t].pk} = ?`, [pk]); },
  };
  return {
    flushes: 0,
    async get(t, pk) { return ops.get(t, pk); },
    async all(t) { return read(t, '', []); },
    async transaction(fn) {
      if (depth) throw new Error('nested transaction');
      depth += 1;
      driver.exec('BEGIN');
      try { const r = await fn(ops); driver.exec('COMMIT'); return r; } catch (e) { driver.exec('ROLLBACK'); throw e; } finally { depth -= 1; }
    },
    async flush() { this.flushes += 1; if (opts.flush) await opts.flush(); },
  };
}

/** A model of the old database. `stores` maps store name to records keyed by id. */
export function memorySource(stores) {
  const data = new Map(Object.entries(stores || {}).map(([n, recs]) => [n, new Map(recs.map((r) => [r.id, clone(r)]))]));
  for (const n of ['blobs', 'snapshots', 'journal', 'meta']) if (!data.has(n)) data.set(n, new Map());
  const state = { sealed: false, connections: 0, deleted: false, reads: 0, deleteCalls: 0, emptied: false, beforeDelete: null, afterEmpty: null };
  const api = {
    state,
    /** The old code path's write. After the seal it is refused. */
    async write(store, rec) {
      if (state.deleted) throw new Error('the database is gone');
      if (state.sealed) throw Object.assign(new Error('the old snapshot store is sealed: it moved into the new database'), { code: 'sealed' });
      data.get(store).set(rec.id, clone(rec));
    },
    async remove(store, id) { if (state.sealed) throw Object.assign(new Error('sealed'), { code: 'sealed' }); data.get(store).delete(id); },
    /** A writer that never saw the seal (a second tab on the old version). Bypasses it on purpose. */
    forceWrite(store, rec) { data.get(store).set(rec.id, clone(rec)); },
    forceRemove(store, id) { data.get(store).delete(id); },
    connect() { state.connections += 1; return () => { state.connections -= 1; }; },
    async readStore(name) { state.reads += 1; if (state.deleted) throw new Error('the database is gone'); return [...data.get(name).values()].map(clone); },
    async exists() { return !state.deleted; },
    async probe() { return state.connections > 0 ? 'blocked' : 'ok'; },
    async isSealed() { return state.sealed; },
    async writeSeal() { state.sealed = true; },
    async clearSeal() { state.sealed = false; },
    /** Empty the stores and keep the database, as the real source does inside its exclusive step. */
    emptyOut() { for (const m of data.values()) m.clear(); state.emptied = true; },
    async isEmptied() { return state.emptied; },
    /** `verify(recordsByStore)` is the check the fold wants made atomically with the delete; it returns the changed stores. */
    async deleteDatabase(opts) {
      state.deleteCalls += 1;
      if (state.deleted) return 'absent';
      if (state.connections > 0) return 'blocked';
      if (state.beforeDelete) await state.beforeDelete();
      if (!state.emptied) {
        if (opts && typeof opts.verify === 'function') {
          const all = {}; for (const [n, m] of data) all[n] = [...m.values()].map(clone);
          const changed = opts.verify(all);
          if (changed.length) return { changed };
        }
        api.emptyOut();
        if (state.afterEmpty) await state.afterEmpty();
      }
      state.deleted = true; data.clear();
      return 'deleted';
    },
  };
  return api;
}

const KS_PREFIX = 'fold:t:';
/**
 * The fold's destination over the key store (packages/persistence/key-store.js): in a browser, the real IndexedDB 'forge.kv'.
 * Rows are JSON under `fold:t:<table>:<pk>`. A transaction buffers its writes, reads its own writes, and lands them with ONE
 * `apply` only if the callback returns; a throw writes nothing. `flush` has nothing to do: `apply` resolves only after the
 * IndexedDB transaction has completed. Cost: reading a table is a key listing plus one get per row.
 * @param {{get:Function, keys:Function, apply:Function, available?:boolean}} kv
 */
export function keyStoreTarget(kv) {
  const key = (table, pk) => `${KS_PREFIX}${table}:${pk}`;
  const read = async (table, pk) => { const raw = await kv.get(key(table, pk)); return raw === null ? null : JSON.parse(raw); };
  const api = {
    flushes: 0,
    get: (table, pk) => read(table, pk),
    async all(table) {
      const prefix = `${KS_PREFIX}${table}:`;
      const out = [];
      for (const k of await kv.keys()) if (k.startsWith(prefix)) { const raw = await kv.get(k); if (raw !== null) out.push(JSON.parse(raw)); }
      return out;
    },
    async transaction(fn) {
      const set = new Map(); const remove = new Set();
      const seen = async (t, pk) => { const k = key(t, pk); if (remove.has(k)) return null; if (set.has(k)) return JSON.parse(set.get(k)); return read(t, pk); };
      const tx = {
        get: seen,
        put: async (t, row) => { const k = key(t, row[COLUMNS[t].pk]); remove.delete(k); set.set(k, JSON.stringify(row)); },
        insert: async (t, row) => {
          const pk = row[COLUMNS[t].pk];
          if (await seen(t, pk)) throw new Error(`UNIQUE constraint failed: ${t}.${COLUMNS[t].pk}`);
          const k = key(t, pk); remove.delete(k); set.set(k, JSON.stringify(row));
        },
        delete: async (t, pk) => { const k = key(t, pk); set.delete(k); remove.add(k); },
      };
      const result = await fn(tx);
      await kv.apply({ set: Object.fromEntries(set), remove: [...remove] });
      return result;
    },
    async flush() { api.flushes += 1; },
  };
  return api;
}
