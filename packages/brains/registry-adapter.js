// @ts-check
// Forge V6 P4 adapter slice - adapt a live V5 brain registry entry into a BrainPort (ADR-P4-01).
// V5 keeps a brain's properties in the contract definition (brainType, capabilities, toolRequirements,
// runtimeRequirements, modelRequirements, permissionProfile) plus facts that live outside it: the roles the brain is
// addressed as, the lifecycle state the manager owns, and the memory-isolation model. This adapter maps each one and
// REFUSES to invent the ones it was not given, so a migration cannot quietly drop or fake a property.
import { createBrainPort, PRESERVED_PROPERTIES } from './port.js';
import { ERROR_CODES, ForgeError } from '../contracts/index.js';

/**
 * Where each preserved property comes from, so the mapping is a fact in the code rather than a claim in a doc.
 * `definition` means the V5 contract definition; anything else must be supplied by the caller because V5 keeps it
 * elsewhere.
 */
export const PROPERTY_SOURCE = Object.freeze({
  brainType: 'definition',
  capabilities: 'definition',
  toolRequirements: 'definition',
  runtimeRequirements: 'definition',
  permissionProfile: 'definition',
  modelBinding: 'definition.modelRequirements',
  roles: 'caller',
  memoryIsolation: 'caller',
  lifecycleState: 'caller',
});

/**
 * @param {any} entry a registry entry as `Forge.brain.registry.get(id, version)` returns it:
 *   `{ brainId, version, definition, disabled }`
 * @param {{ hash: (text: string) => string, deps: any, roles?: string[], memoryIsolation?: string, lifecycleState?: string }} opts
 */
export function adaptRegistryEntry(entry, opts) {
  if (!entry || typeof entry !== 'object') throw new ForgeError(ERROR_CODES.CONTRACT_INVALID, 'adapter: a registry entry is required', {});
  if (entry.disabled === true) throw new ForgeError(ERROR_CODES.CONFLICT, `adapter: brain ${String(entry.brainId)} is disabled`, {});
  const def = entry.definition;
  if (!def || typeof def !== 'object') throw new ForgeError(ERROR_CODES.CONTRACT_INVALID, `adapter: brain ${String(entry.brainId)} has no contract definition`, {});

  // Properties V5 keeps outside the definition: refuse to guess them.
  for (const key of /** @type {const} */ (['roles', 'memoryIsolation', 'lifecycleState'])) {
    const given = opts && /** @type {any} */ (opts)[key];
    if (key === 'roles' ? !Array.isArray(given) || given.length === 0 : typeof given !== 'string' || given.trim() === '') {
      throw new ForgeError(ERROR_CODES.CONTRACT_INVALID, `adapter: ${key} is not in the V5 definition; it must be supplied by the caller (source: ${PROPERTY_SOURCE[key]})`, {});
    }
  }

  const definition = {
    id: String(entry.brainId),
    version: String(entry.version),
    roles: [.../** @type {string[]} */ (opts.roles)],
    brainType: def.brainType,
    capabilities: def.capabilities,
    toolRequirements: def.toolRequirements,
    runtimeRequirements: def.runtimeRequirements,
    permissionProfile: def.permissionProfile,
    // V5 names the model binding `modelRequirements`; the port's name is `modelBinding`, same object, not a copy of a copy.
    modelBinding: def.modelRequirements,
    memoryIsolation: String(opts.memoryIsolation),
    lifecycleState: String(opts.lifecycleState),
  };

  // Every property the port promises to preserve must now be present, or the mapping above is incomplete.
  for (const p of PRESERVED_PROPERTIES) {
    if (definition[/** @type {keyof typeof definition} */ (p)] === undefined) {
      throw new ForgeError(ERROR_CODES.CONTRACT_INVALID, `adapter: V5 brain ${definition.id}@${definition.version} has no ${p} (source: ${PROPERTY_SOURCE[p]})`, {});
    }
  }

  return createBrainPort({ definition, deps: opts.deps, hash: opts.hash });
}
