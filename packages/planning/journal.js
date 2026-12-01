// @ts-check
// Forge V6 planning - run journal (P3). Append-only, hash-chained records. Storage and hash function are
// injected (persistence lands in P8). Each record: { seq, type, data, prevHash, hash } where
// hash = H(prevHash + "\n" + canonical-json({seq,type,data})).
//
// Detects ACCIDENTAL CORRUPTION AND CASUAL EDITS: one changed byte, a removed, reordered or duplicated
// line, a truncated record in the middle, a tampered prevHash, a non-object line ("null", "[]").
// Does NOT detect (inherent to an unkeyed hash chain, see docs/PLANNING.md): rollback to an earlier prefix
// of the same chain (including truncation back to run-created, or an empty journal), replay of an older
// valid chain, a fully re-hashed forged chain, and extra fields added to a record (they sit outside the
// hash). A head anchor or a keyed MAC would be needed to detect those; neither is claimed here.
//
// A torn LAST line (a crash mid-write) is repaired on open, before anything appends: with storage.rewrite()
// the line is dropped; with an append-only storage a `tail-repair` record is appended and verify() skips
// the torn line it covers. Left in place, a torn line becomes a middle line and the run can never be
// opened again (review P3-B1).
import { ERROR_CODES, ForgeError } from '../contracts/index.js';

export const GENESIS = '0'.repeat(64);

/** @param {string} path @param {string} why */
const unsafe = (path, why) => new ForgeError(ERROR_CODES.CONTRACT_INVALID, `journal data is not JSON-safe: ${why} at ${path}`, { details: { path } });

/**
 * Stable JSON (sorted keys) so the hash does not depend on key order. Throws ForgeError(CONTRACT_INVALID)
 * for values JSON cannot represent faithfully: BigInt, Date, function, symbol, non-finite number, cycles
 * (review S9). `undefined` object members are dropped and `undefined` array members become null, exactly
 * like JSON.stringify.
 * @param {unknown} v @returns {string}
 */
export function canonical(v) {
  /** @type {Set<object>} */
  const seen = new Set();
  /** @param {unknown} x @param {string} path @returns {string} */
  const enc = (x, path) => {
    if (x === null) return 'null';
    switch (typeof x) {
      case 'string': return JSON.stringify(x);
      case 'boolean': return x ? 'true' : 'false';
      case 'number':
        if (!Number.isFinite(x)) throw unsafe(path, 'non-finite number');
        return JSON.stringify(x === 0 ? 0 : x);
      case 'undefined': return 'null';
      case 'bigint': throw unsafe(path, 'BigInt');
      case 'function': throw unsafe(path, 'function');
      case 'symbol': throw unsafe(path, 'symbol');
      default: break;
    }
    const obj = /** @type {any} */ (x);
    // structural check, not `instanceof Date`: the purity gate forbids referencing the Date global at all
    if (Object.prototype.toString.call(obj) === '[object Date]') throw unsafe(path, 'Date');
    if (seen.has(obj)) throw unsafe(path, 'circular reference');
    seen.add(obj);
    try {
      if (Array.isArray(obj)) return `[${obj.map((e, i) => enc(e, `${path}[${i}]`)).join(',')}]`;
      return `{${Object.keys(obj).filter((k) => obj[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${enc(obj[k], `${path}.${k}`)}`).join(',')}}`;
    } finally { seen.delete(obj); }
  };
  return enc(v, '$');
}

/**
 * @typedef {{ append: (line: string) => void, readAll: () => string[], rewrite?: (lines: string[]) => void }} JournalStorage
 */

/**
 * @param {{ storage: JournalStorage, hash: (text: string) => string }} deps
 */
export function createJournal({ storage, hash }) {
  if (!storage || typeof storage.append !== 'function' || typeof storage.readAll !== 'function') throw new ForgeError(ERROR_CODES.CONTRACT_INVALID, 'journal: storage with append() and readAll() required', {});
  if (typeof hash !== 'function') throw new ForgeError(ERROR_CODES.CONTRACT_INVALID, 'journal: hash function required', {});

  /** Trailing blank lines carry no record (a file that ends with a newline is not a torn record). */
  const readLines = () => {
    const raw = storage.readAll();
    const lines = Array.isArray(raw) ? raw.map((l) => String(l)) : [];
    while (lines.length && lines[lines.length - 1].trim() === '') lines.pop();
    return lines;
  };

  /** @param {number} seq @param {string} type @param {unknown} data @param {string} prev */
  const makeRecord = (seq, type, data, prev) => ({ seq, type, data, prevHash: prev, hash: hash(`${prev}\n${canonical({ seq, type, data })}`) });

  /** @param {string[]} lines */
  function verifyLines(lines) {
    /** @type {any[]} */
    const records = [];
    let prev = GENESIS;
    let repaired = 0;
    const fail = (/** @type {number} */ seq, /** @type {string} */ reason) => ({ ok: false, records, count: records.length, tornTail: false, repaired, error: { seq, reason } });
    let i = 0;
    while (i < lines.length) {
      let rec = null;
      try { rec = JSON.parse(lines[i]); } catch { rec = null; }
      if (!rec || typeof rec !== 'object' || Array.isArray(rec)) {
        // A torn or garbage line is acceptable only when a tail-repair record immediately follows it and
        // continues this chain; anything else is corruption.
        let next = null;
        if (i + 1 < lines.length) { try { next = JSON.parse(lines[i + 1]); } catch { next = null; } }
        if (next && typeof next === 'object' && !Array.isArray(next) && next.type === 'tail-repair' && next.seq === records.length + 1 && next.prevHash === prev && next.data && next.data.tornAt === next.seq) {
          repaired += 1; i += 1; continue;
        }
        if (i === lines.length - 1) return { ok: true, records, count: records.length, tornTail: true, repaired, error: null };
        return fail(records.length + 1, 'unparseable line');
      }
      if (rec.seq !== records.length + 1) return fail(records.length + 1, `sequence gap (found ${String(rec.seq)})`);
      if (rec.prevHash !== prev) return fail(rec.seq, 'prevHash mismatch');
      let expected;
      try { expected = hash(`${prev}\n${canonical({ seq: rec.seq, type: rec.type, data: rec.data })}`); } catch (e) { return fail(rec.seq, `record data is not JSON-safe (${String(/** @type {any} */ (e).message || e)})`); }
      if (expected !== rec.hash) return fail(rec.seq, 'hash mismatch (record altered)');
      records.push(rec);
      prev = rec.hash;
      i += 1;
    }
    return { ok: true, records, count: records.length, tornTail: false, repaired, error: null };
  }

  const initial = verifyLines(readLines());
  if (!initial.ok) throw new ForgeError(ERROR_CODES.CONFLICT, `journal is corrupt at seq ${initial.error?.seq}: ${initial.error?.reason}`, { details: initial.error });

  let records = initial.records;
  let seq = records.length;
  let prevHash = records.length ? records[records.length - 1].hash : GENESIS;
  let repairedTails = initial.repaired;

  if (initial.tornTail) {
    if (typeof storage.rewrite === 'function') {
      storage.rewrite(records.map((r) => JSON.stringify(r)));
    } else {
      const repair = makeRecord(seq + 1, 'tail-repair', { tornAt: seq + 1 }, prevHash);
      storage.append(JSON.stringify(repair));
      records = [...records, repair];
      seq += 1;
      prevHash = repair.hash;
    }
    repairedTails += 1;
  }

  return {
    verify: () => verifyLines(readLines()),
    /** How many torn tails this journal repaired (one on open, plus any seen later). */
    repairedTails: () => repairedTails,
    /** @param {string} type @param {unknown} data */
    append(type, data) {
      const rec = makeRecord(seq + 1, type, data, prevHash);
      storage.append(JSON.stringify(rec));
      seq = rec.seq;
      prevHash = rec.hash;
      records = [...records, rec];
      return rec;
    },
    records: () => verifyLines(readLines()).records,
  };
}
