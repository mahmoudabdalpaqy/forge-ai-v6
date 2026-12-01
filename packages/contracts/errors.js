// @ts-check
// Forge V6 contracts - error codes and the single error shape every layer returns.
// Pure module: no DOM, no globals, no imports from V5 scripts (enforced by
// tests/architecture/contracts-boundaries.test.js).

/** Canonical error codes. Adding a code is a contract change: update docs/API_CONTRACTS.md. */
export const ERROR_CODES = Object.freeze({
  CONTRACT_INVALID: 'E_CONTRACT_INVALID',
  POLICY_DENIED: 'E_POLICY_DENIED',
  APPROVAL_REQUIRED: 'E_APPROVAL_REQUIRED',
  MODEL_UNAVAILABLE: 'E_MODEL_UNAVAILABLE',
  MODEL_FAILED: 'E_MODEL_FAILED',
  TOOL_FAILED: 'E_TOOL_FAILED',
  STORAGE_FAILED: 'E_STORAGE_FAILED',
  CANCELLED: 'E_CANCELLED',
  TIMEOUT: 'E_TIMEOUT',
  NOT_FOUND: 'E_NOT_FOUND',
  CONFLICT: 'E_CONFLICT',
  INTERNAL: 'E_INTERNAL',
});

/** @typedef {typeof ERROR_CODES[keyof typeof ERROR_CODES]} ErrorCode */

/**
 * @typedef {object} ForgeErrorShape
 * @property {ErrorCode} code
 * @property {string} message
 * @property {string} [correlationId]
 * @property {unknown} [details]
 * @property {Error} [cause]
 */

export class ForgeError extends Error {
  /**
   * @param {ErrorCode} code
   * @param {string} message
   * @param {{ correlationId?: string, details?: unknown, cause?: Error }} [opts]
   */
  constructor(code, message, opts = {}) {
    super(message);
    this.name = 'ForgeError';
    this.code = code;
    if (opts.correlationId) this.correlationId = opts.correlationId;
    if (opts.details !== undefined) this.details = opts.details;
    if (opts.cause) this.cause = opts.cause;
  }
}

/**
 * Normalize anything thrown into a ForgeErrorShape. Never throws.
 * @param {unknown} err
 * @param {{ correlationId?: string, fallbackCode?: ErrorCode }} [opts]
 * @returns {ForgeErrorShape}
 */
export function toForgeError(err, opts = {}) {
  const fallbackCode = opts.fallbackCode || ERROR_CODES.INTERNAL;
  if (err instanceof ForgeError) {
    /** @type {ForgeErrorShape} */
    const out = { code: err.code, message: err.message };
    const cid = err.correlationId || opts.correlationId;
    if (cid) out.correlationId = cid;
    if (err.details !== undefined) out.details = err.details;
    if (err.cause instanceof Error) out.cause = err.cause;
    return out;
  }
  if (err instanceof Error) {
    /** @type {ForgeErrorShape} */
    const out = { code: fallbackCode, message: err.message || String(err), cause: err };
    if (opts.correlationId) out.correlationId = opts.correlationId;
    return out;
  }
  /** @type {ForgeErrorShape} */
  const out = { code: fallbackCode, message: String(err) };
  if (opts.correlationId) out.correlationId = opts.correlationId;
  return out;
}

/**
 * @param {unknown} value
 * @returns {value is ErrorCode}
 */
export function isErrorCode(value) {
  return typeof value === 'string' && Object.values(ERROR_CODES).includes(/** @type {ErrorCode} */ (value));
}
