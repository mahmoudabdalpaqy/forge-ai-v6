// @ts-check
// P8 retention for the backups taken before a move. The line is a SIZE, not a count (his decision through the reviewer,
// 2026-12-10): a count is blind to size, so four copies of a large project can fill the storage while four copies of a small one
// waste nothing. Two rules come with it and are enforced here, not in the panel:
//   - the copy that holds the way back for the step about to be taken is never removed, even when that leaves the store over the line;
//   - a copy nobody can read may go: keeping it protects nothing.
// Nothing in this module deletes anything. It answers which copies would go, oldest first, and the caller does the deleting and
// records what it deleted, so a removal is never silent.

/** The line: total bytes of backups kept in the store. A constant, deliberately not derived from the project's size. */
export const BACKUP_LIMIT_BYTES = 48 * 1024 * 1024;

/**
 * @typedef {{ id: string, at?: number, bytes?: number, unreadable?: boolean }} BackupFacts
 * @param {BackupFacts[]|null|undefined} backups what the store holds
 * @param {{ limitBytes?: number, protectedIds?: string[] }} [options] the line, and the copies that may not be removed
 * @returns {{ remove: {id: string, bytes: number}[], freed: number, total: number, over: number, kept: string[] }}
 *   `over` is what is still above the line after the plan runs: above zero only when every remaining copy is protected.
 */
export function planRetention(backups, options = {}) {
  const limitBytes = typeof options.limitBytes === 'number' && options.limitBytes >= 0 ? options.limitBytes : BACKUP_LIMIT_BYTES;
  const protect = new Set((options.protectedIds || []).filter((x) => typeof x === 'string' && x));
  const list = (Array.isArray(backups) ? backups : []).filter((b) => b && typeof b.id === 'string' && b.id);
  const size = (b) => (typeof b.bytes === 'number' && Number.isFinite(b.bytes) && b.bytes > 0 ? b.bytes : 0);
  const total = list.reduce((n, b) => n + size(b), 0);
  if (total <= limitBytes) return { remove: [], freed: 0, total, over: 0, kept: list.map((b) => b.id) };
  // Oldest first. A copy with no readable time sorts before one with a time: its value is the one we can say least about, and an
  // unreadable copy may go. An unreadable copy is also the first to go among equals, so a damaged old row does not outlive a
  // healthy one of the same age.
  const order = list.slice().sort((a, b) => {
    const ta = Number.isFinite(a.at) ? /** @type {number} */ (a.at) : -Infinity;
    const tb = Number.isFinite(b.at) ? /** @type {number} */ (b.at) : -Infinity;
    if (ta !== tb) return ta - tb;
    return (b.unreadable ? 1 : 0) - (a.unreadable ? 1 : 0);
  });
  /** @type {{id: string, bytes: number}[]} */
  const remove = [];
  let freed = 0;
  let remaining = total;
  for (const b of order) {
    if (remaining <= limitBytes) break;
    if (protect.has(b.id)) continue;
    remove.push({ id: b.id, bytes: size(b) });
    freed += size(b);
    remaining -= size(b);
  }
  const gone = new Set(remove.map((r) => r.id));
  return { remove, freed, total, over: Math.max(0, remaining - limitBytes), kept: list.filter((b) => !gone.has(b.id)).map((b) => b.id) };
}
