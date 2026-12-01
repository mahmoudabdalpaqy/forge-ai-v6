// @ts-check
// Minimal, dependency-free validation used by the contracts. Returns results,
// never throws, so callers decide how to surface a contract violation.

/**
 * Validation outcome. `errors` is present only when `ok` is false.
 * @typedef {{ ok: boolean, value?: any, errors?: string[] }} ValidationResult
 */

/**
 * @param {string} path
 * @param {string} message
 * @returns {string}
 */
const err = (path, message) => `${path}: ${message}`;

/**
 * Validate an object against a flat field spec.
 * @param {unknown} value
 * @param {Record<string, { type: 'string'|'number'|'boolean'|'object'|'array', required?: boolean, enum?: string[], minLength?: number }>} spec
 * @param {string} [root]
 * @returns {ValidationResult}
 */
export function validateShape(value, spec, root = '$') {
  /** @type {string[]} */
  const errors = [];
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return /** @type {ValidationResult} */ ({ ok: false, errors: [err(root, 'must be an object')] });
  }
  const obj = /** @type {Record<string, unknown>} */ (value);
  for (const [key, rule] of Object.entries(spec)) {
    const v = obj[key];
    const path = `${root}.${key}`;
    if (v === undefined || v === null) {
      if (rule.required) errors.push(err(path, 'is required'));
      continue;
    }
    const actual = Array.isArray(v) ? 'array' : typeof v;
    if (actual !== rule.type) { errors.push(err(path, `must be ${rule.type}, got ${actual}`)); continue; }
    if (rule.type === 'string') {
      const s = /** @type {string} */ (v);
      if (rule.minLength !== undefined && s.length < rule.minLength) errors.push(err(path, `must be at least ${rule.minLength} chars`));
      if (rule.enum && !rule.enum.includes(s)) errors.push(err(path, `must be one of ${rule.enum.join('|')}`));
    }
  }
  if (errors.length) return /** @type {ValidationResult} */ ({ ok: false, errors });
  return /** @type {ValidationResult} */ ({ ok: true, value });
}

/**
 * @param {unknown} value
 * @param {string} [name]
 * @returns {string[]} errors (empty = valid)
 */
export function validateId(value, name = 'id') {
  if (typeof value !== 'string' || value.length === 0) return [`${name}: must be a non-empty string`];
  if (!/^[A-Za-z0-9._:-]+$/.test(value)) return [`${name}: contains characters outside [A-Za-z0-9._:-]`];
  return [];
}
