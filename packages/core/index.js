// @ts-check
// Forge V6 core - single entry point for the core package. Other packages
// import from here only (enforced by tests/architecture/core-boundaries.test.js).
export { createServiceRegistry, SERVICE_STATE } from './service-registry.js';
export { createOwnershipRegistry, createOwnedState, STATE_KEYS } from './state-ownership.js';
export { FACADE_CONTRACT, createCompatibilityFacade, installCompatibilityFacade, createCancellationScope } from './facade.js';
