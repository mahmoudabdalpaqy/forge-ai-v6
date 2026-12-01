// Forge V6 P4 slice 2 - collaboration package surface: the versioned handoff envelope.
// Pure: see envelope.js. Nothing here runs models, tools or files.
export { SCHEMA_VERSION, createHandoff, validateEnvelope, scopeWithin } from './envelope.js';
export { canDelegate, MAX_DELEGATION_DEPTH } from './delegation.js';
