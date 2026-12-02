// packages/persistence/values.js
// The integer policy (ADR-P8-08 §1). One schema serves two drivers: SQLite's INTEGER is 64-bit, JavaScript's number is exact
// only to 2^53. A value that cannot survive the round trip must fail where it is bound, not where it is read, because a read
// that silently returns a different number is a data bug nobody sees.
//
// Ids are TEXT in both layers, so a row's identity never depends on a numeric column.

export const MAX_SAFE = Number.MAX_SAFE_INTEGER;

/**
 * Refuse a value that would not survive the JS/SQLite round trip.
 * @param {unknown} value
 * @param {string} what the column or parameter name, for the error message
 */
export function assertBindable(value, what) {
  // Number.isSafeInteger, not a String round-trip: String(n) === String(Number(n)) is true of every number that can exist in
  // JS, including the lossy ones (9007199254740993 is already 9007199254740992 before any check sees it), so a round-trip
  // assertion cannot fail and proves nothing. isSafeInteger answers the only question that matters at the bind boundary.
  if (typeof value === 'number' && !Number.isInteger(value)) {
    const err = new Error(`${what}: ${value} is not an integer; an INTEGER column takes integers only`);
    /** @type {any} */ (err).code = 'integer-not-exact';
    throw err;
  }
  if (typeof value === 'number' && !Number.isSafeInteger(value)) {
    const err = new Error(`${what}: ${value} is outside the exact integer range (|n| <= 2^53 - 1); store it as TEXT or as a BigInt-safe string`);
    /** @type {any} */ (err).code = 'integer-not-exact';
    throw err;
  }
  if (typeof value === 'bigint') {
    const err = new Error(`${what}: a BigInt cannot be bound to this layer; convert it to TEXT at the edge`);
    /** @type {any} */ (err).code = 'integer-not-exact';
    throw err;
  }
  return value;
}

/** Bind every value of a parameter list through the policy. */
export function bindable(params, what = 'parameter') {
  if (!Array.isArray(params)) return params;
  return params.map((v, i) => assertBindable(v, `${what}[${i}]`));
}
