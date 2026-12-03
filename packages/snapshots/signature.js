// The takeover signature (design D1/D11): what a fold records about the old step store so that, later, "has it changed since the
// copy" can be answered without hashing every byte. Reads only; writes nothing.
//   counts            rows per store
//   order, bytes      the usage row's counters (every capture moves order)
//   snapshots         a checksum over the snapshot rows only (entry metadata, not file text). recordStep rewrites a row in place with
//                     the same id and order, so counts and order cannot see it; this does
//   blobs             the exact blob key set (blobs are content-addressed, so the keys name the contents)
//   journal           the exact journal key set
// A record without every one of these fields is never equal to anything (a fold that completed before this existed falls back to
// the full hash; it is not read as "nothing changed").
const STORES = ['blobs', 'snapshots', 'journal', 'meta'];
const canon = (v) => JSON.stringify(v, (k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((q) => [q, x[q]])) : x));

export async function takeSignature(db, sha256) {
  const all = {};
  for (const s of STORES) all[s] = (await db.all(s)) || [];
  const ids = (rows) => rows.map((r) => r.id).filter((id) => typeof id === 'string').sort();
  const usage = all.meta.find((r) => r && r.id === 'usage') || null;
  const snapRows = all.snapshots.slice().sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return {
    counts: { blobs: all.blobs.length, snapshots: all.snapshots.length, journal: all.journal.length, meta: all.meta.filter((r) => r && !String(r.id).startsWith('__')).length },
    order: usage ? usage.order || 0 : 0,
    bytes: usage ? usage.bytes || 0 : 0,
    snapshots: sha256(canon(snapRows)),
    blobs: ids(all.blobs),
    journal: ids(all.journal),
  };
}

const FIELDS = ['counts', 'order', 'bytes', 'snapshots', 'blobs', 'journal'];
export function sameSignature(a, b) {
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  for (const f of FIELDS) if (a[f] === undefined || b[f] === undefined) return false;
  return canon(FIELDS.map((f) => a[f])) === canon(FIELDS.map((f) => b[f]));
}
