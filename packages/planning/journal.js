// @ts-check
// Forge V6 planning - run journal (P3). Append-only, hash-chained records. Storage and hash function are
// injected (persistence lands in P8). Each record: { seq, type, data, prevHash, hash } where
// hash = H(prevHash + "\n" + canonical-json({seq,type,data})). Truncation of the middle, a removed line,
// a reordered line or one changed byte breaks the chain and is reported with the failing seq. A torn LAST
// line (crash mid-write) is tolerated and reported as tornTail; everything before it is trusted.
import { ERROR_CODES, ForgeError } from '../contracts/index.js';

export const GENESIS = '0'.repeat(64);

/** Stable JSON (sorted keys) so the hash does not depend on key order. @param {unknown} v @returns {string} */
export function canonical(v) {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).filter((k) => /** @type {any} */ (v)[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonical(/** @type {any} */ (v)[k])}`).join(',')}}`;
  return JSON.stringify(v === undefined ? null : v);
}

/**
 * @param {{ storage: { append: (line: string) => void, readAll: () => string[] }, hash: (text: string) => string }} deps
 */
export function createJournal({ storage, hash }) {
  if (!storage || typeof storage.append !== 'function' || typeof storage.readAll !== 'function') throw new ForgeError(ERROR_CODES.CONTRACT_INVALID, 'journal: storage with append() and readAll() required', {});
  if (typeof hash !== 'function') throw new ForgeError(ERROR_CODES.CONTRACT_INVALID, 'journal: hash function required', {});
  /** @param {string[]} lines */
  function verifyLines(lines) {
    /** @type {any[]} */
    const records = [];
    let prev = GENESIS;
    for (let i = 0; i < lines.length; i += 1) {
      let rec;
      try { rec = JSON.parse(lines[i]); } catch {
        if (i === lines.length - 1) return { ok: true, records, count: records.length, tornTail: true, error: null };
        return { ok: false, records, count: records.length, tornTail: false, error: { seq: i + 1, reason: 'unparseable line' } };
      }
      if (rec.seq !== i + 1) return { ok: false, records, count: records.length, tornTail: false, error: { seq: i + 1, reason: `sequence gap (found ${rec.seq})` } };
      if (rec.prevHash !== prev) return { ok: false, records, count: records.length, tornTail: false, error: { seq: rec.seq, reason: 'prevHash mismatch' } };
      if (hash(`${prev}\n${canonical({ seq: rec.seq, type: rec.type, data: rec.data })}`) !== rec.hash) return { ok: false, records, count: records.length, tornTail: false, error: { seq: rec.seq, reason: 'hash mismatch (record altered)' } };
      records.push(rec);
      prev = rec.hash;
    }
    return { ok: true, records, count: records.length, tornTail: false, error: null };
  }
  const state = verifyLines(storage.readAll());
  if (!state.ok) throw new ForgeError(ERROR_CODES.CONFLICT, `journal is corrupt at seq ${state.error?.seq}: ${state.error?.reason}`, { details: state.error });
  let seq = state.count;
  let prevHash = state.records.length ? state.records[state.records.length - 1].hash : GENESIS;
  return {
    verify: () => verifyLines(storage.readAll()),
    /** @param {string} type @param {unknown} data */
    append(type, data) {
      seq += 1;
      const rec = { seq, type, data, prevHash, hash: hash(`${prevHash}\n${canonical({ seq, type, data })}`) };
      storage.append(JSON.stringify(rec));
      prevHash = rec.hash;
      return rec;
    },
    records: () => verifyLines(storage.readAll()).records,
  };
}
