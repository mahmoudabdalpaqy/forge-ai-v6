// Forge V6 P4 slice 8 - the browser entry for the collab package: the handoff envelope and the delegation rules the
// running app can load as a classic script. The ESM sources stay the source of truth; this file only re-exports them.
export { SCHEMA_VERSION, createHandoff, validateEnvelope, scopeWithin } from './envelope.js';
export { canDelegate, MAX_DELEGATION_DEPTH } from './delegation.js';
