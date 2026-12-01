// @ts-check
// Forge V6 contracts - tool schema shape and dispatch gating (ADR-006: a tool is
// described before it can be dispatched, and risky classes need isolation/approval).
import { validateShape } from './validation.js';

/**
 * @typedef {object} ToolSchema
 * @property {string} id
 * @property {string} description
 * @property {'read'|'write'|'exec'|'network'} riskClass
 * @property {Record<string, { type: 'string'|'number'|'boolean'|'object'|'array', required?: boolean }>} args
 */

/** @param {unknown} value */
export function validateToolSchema(value) {
  const shape = validateShape(value, {
    id: { type: 'string', required: true, minLength: 1 },
    description: { type: 'string', required: true, minLength: 1 },
    riskClass: { type: 'string', required: true, enum: ['read', 'write', 'exec', 'network'] },
    args: { type: 'object', required: true },
  });
  if (!shape.ok) return shape;
  const v = /** @type {any} */ (value);
  /** @type {string[]} */
  const errors = [];
  for (const [argName, argSpec] of Object.entries(v.args)) {
    if (!argSpec || typeof argSpec !== 'object') { errors.push(`args.${argName}: must be an object`); continue; }
    if (!['string', 'number', 'boolean', 'object', 'array'].includes(/** @type {any} */ (argSpec).type)) errors.push(`args.${argName}.type: unsupported type`);
  }
  return errors.length ? { ok: false, errors } : { ok: true, value };
}

/**
 * Validate call arguments against a tool schema.
 * @param {ToolSchema} schema
 * @param {unknown} args
 */
export function validateToolArgs(schema, args) {
  return validateShape(args, schema.args, `args(${schema.id})`);
}

/**
 * ADR-006/ADR-002 gating: returns the reasons a call must be blocked.
 * @param {ToolSchema} schema
 * @param {{ isolationBackend?: string|null, approved?: boolean }} env
 * @returns {string[]} blocking reasons (empty = dispatchable)
 */
export function dispatchBlockers(schema, env) {
  /** @type {string[]} */
  const blockers = [];
  if (schema.riskClass === 'exec' && !env.isolationBackend) blockers.push('exec tool requires an OS isolation backend (none installed)');
  if (schema.riskClass === 'network') blockers.push('network tools are blocked under ADR-002/ADR-006');
  if ((schema.riskClass === 'write' || schema.riskClass === 'exec') && !env.approved) blockers.push('requires explicit approval');
  return blockers;
}
