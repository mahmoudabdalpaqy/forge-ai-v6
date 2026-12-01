// Forge V6 P4 slice 7 - the browser entry for the brains package: what the classic-script app can load.
// The ESM sources stay the source of truth; this file is the bundle's entry and adds no logic of its own beyond the
// one loop that turns a list of live registry entries into ports and checksums.
export { createBrainPort, PRESERVED_PROPERTIES } from './port.js';
export { adaptRegistryEntry, PROPERTY_SOURCE } from './registry-adapter.js';
export { runHarness, renderHarnessReport, HARNESS_LABEL } from './harness.js';
import { adaptRegistryEntry } from './registry-adapter.js';
// The one sha256 the app already ships (P3's planning bundle uses it for file hashes). Re-exported here so the wiring
// module does not have to depend on the planning bundle being loaded.
export { sha256 } from '../planning-ui/sha256.js';

/**
 * Build one port per registry entry. A brain that cannot be adapted is not dropped silently: it lands in `refused` with
 * the reason, so the caller can report it. Pure: no storage, no globals; the caller supplies the hash and the facts V5
 * keeps outside the definition.
 * @param {any[]} entries registry entries as Forge.brain.registry.list() returns them
 * @param {{ hash: (text: string) => string, deps: any, roles: string[], memoryIsolation: string, lifecycleState: string }} opts
 */
export function adaptRegistry(entries, opts) {
  const ports = [];
  const refused = [];
  for (const entry of Array.isArray(entries) ? entries : []) {
    try {
      ports.push({ entry, port: adaptRegistryEntry(entry, opts) });
    } catch (err) {
      refused.push({ brainId: entry && entry.brainId, version: entry && entry.version, code: (err && err.code) || 'ADAPTER_FAILED', reason: String((err && err.message) || err) });
    }
  }
  return { ports, refused };
}
