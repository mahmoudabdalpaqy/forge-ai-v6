// @ts-check
// Forge V6 P4 slice 1 - BrainPort (ADR-P4-01).
// A frozen, pure adapter surface over one existing brain definition. It does not implement a brain: it carries the
// properties a brain already has, pins them to a checksum, and routes an invocation through injected dependencies, so a
// migrated brain cannot silently lose a property and the exact bytes that answered can be named later.
// Pure: no ambient globals, no network, no storage. Everything it needs is injected.
import { canonical } from '../planning/index.js';
import { ERROR_CODES, ForgeError } from '../contracts/index.js';

/**
 * The properties a port must carry unchanged from the definition it adapts. The adapter test asserts every one of them
 * for every brain it migrates, so a dropped property fails a test instead of disappearing quietly.
 */
export const PRESERVED_PROPERTIES = /** @type {const} */ ([
  'brainType',
  'capabilities',
  'toolRequirements',
  'runtimeRequirements',
  'permissionProfile',
  'modelBinding',
  'memoryIsolation',
  'lifecycleState',
]);

/** @param {any} cond @param {string} code @param {string} message */
function need(cond, code, message) {
  if (!cond) throw new ForgeError(/** @type {any} */ (code), message, {});
}

/** @param {any} v @param {string} field */
function needString(v, field) {
  need(typeof v === 'string' && v.trim().length > 0, ERROR_CODES.CONTRACT_INVALID, `brain definition: ${field} must be a non-empty string`);
}

/**
 * Build a port over an existing brain definition.
 * @param {{ definition: any, deps: { invoke: (call: any) => any, audit?: (record: any) => void }, hash: (text: string) => string }} args
 */
export function createBrainPort({ definition, deps, hash }) {
  need(definition && typeof definition === 'object' && !Array.isArray(definition), ERROR_CODES.CONTRACT_INVALID, 'brain definition: an object is required');
  need(typeof hash === 'function', ERROR_CODES.CONTRACT_INVALID, 'brain definition: a hash function is required');
  need(deps && typeof deps === 'object', ERROR_CODES.CONTRACT_INVALID, 'brain definition: dependencies are required');
  need(typeof deps.invoke === 'function', ERROR_CODES.CONTRACT_INVALID, 'brain definition: deps.invoke is required');
  if (deps.audit !== undefined) need(typeof deps.audit === 'function', ERROR_CODES.CONTRACT_INVALID, 'brain definition: deps.audit must be a function when given');

  needString(definition.id, 'id');
  needString(definition.version, 'version');
  need(Array.isArray(definition.roles) && definition.roles.length > 0, ERROR_CODES.CONTRACT_INVALID, 'brain definition: roles must be a non-empty array');
  need(Array.isArray(definition.capabilities) && definition.capabilities.every((/** @type {any} */ c) => typeof c === 'string' && c.trim() !== ''), ERROR_CODES.CONTRACT_INVALID, 'brain definition: capabilities must be an array of non-empty strings');
  for (const p of PRESERVED_PROPERTIES) {
    need(definition[p] !== undefined, ERROR_CODES.CONTRACT_INVALID, `brain definition: ${p} is required (a port cannot invent a property the brain does not have)`);
  }

  // The checksum is over the canonical form of the whole definition. canonical() refuses anything that is not plain JSON
  // data, so a definition carrying a function or a live object cannot be pinned - and is refused here rather than hashed
  // to something that means nothing.
  let canonicalText;
  try { canonicalText = canonical(definition); }
  catch (err) { throw new ForgeError(ERROR_CODES.CONTRACT_INVALID, `brain definition ${String(definition.id)} is not canonical JSON data: ${String((err && /** @type {any} */ (err).message) || err)}`, {}); }
  const checksum = hash(canonicalText);
  needString(checksum, 'checksum');

  // Deep-copied, so a caller mutating the definition afterwards cannot change what the port says it preserved
  // (review defect 7). canonical() above already proved the definition is plain JSON data, so a JSON copy is faithful.
  const snapshot = /** @type {any} */ (JSON.parse(canonical(definition)));
  for (const p of PRESERVED_PROPERTIES) {
    if (snapshot[p] === undefined) throw new ForgeError(ERROR_CODES.CONTRACT_INVALID, `brain definition: ${p} did not survive the snapshot copy`, {});
  }

  return Object.freeze({
    id: definition.id,
    version: definition.version,
    checksum,
    roles: Object.freeze([...definition.roles]),
    capabilities: Object.freeze([.../** @type {any[]} */ (definition.capabilities)]),
    /** The preserved properties, copied so a caller cannot mutate the port's view of them. */
    snapshot: () => JSON.parse(JSON.stringify(snapshot)),
    /**
     * Route one handoff envelope through the injected invoke, tagged with the identity and checksum of this port.
     * @param {any} envelope
     */
    invoke(envelope) {
      need(envelope && typeof envelope === 'object' && !Array.isArray(envelope), ERROR_CODES.CONTRACT_INVALID, 'invoke: an envelope object is required');
      needString(envelope.intent, 'envelope.intent');
      needString(envelope.schemaVersion, 'envelope.schemaVersion');
      const call = { brain: { id: definition.id, version: definition.version, checksum }, envelope };
      const result = deps.invoke(call);
      if (deps.audit) deps.audit({ type: 'brain-invoke', brainId: definition.id, version: definition.version, checksum, intent: envelope.intent });
      return result;
    },
  });
}
