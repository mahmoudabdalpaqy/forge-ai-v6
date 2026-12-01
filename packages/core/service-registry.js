// @ts-check
// Forge V6 core - service registry (dependency injection).
//
// Spec P1: "build a clear service registry/DI and remove reliance on globals
// gradually". This is the DI half: a service is declared once, resolved lazily,
// and the registry can be sealed before feature code runs, so nothing can add a
// service behind the application's back afterwards.
//
// Pure module: no DOM, no globals, no imports from V5 scripts. The caller
// injects every dependency; nothing here reads browser globals or
// ambient storage (enforced by tests/architecture/core-boundaries.test.js).
import { ERROR_CODES, ForgeError } from '../contracts/index.js';

const TOKEN_RE = /^[A-Za-z0-9._:-]+$/;

export const SERVICE_STATE = Object.freeze({
  REGISTERED: 'registered',
  RESOLVING: 'resolving',
  READY: 'ready',
  FAILED: 'failed',
});

/**
 * @typedef {{ resolve: (token: string) => any, has: (token: string) => boolean, name: string }} ResolverContext
 * @typedef {{ deps?: string[], singleton?: boolean, override?: boolean }} RegisterOptions
 */

/**
 * @param {string} token
 * @param {string} where
 */
function assertToken(token, where) {
  if (typeof token !== 'string' || token.length === 0) {
    throw new ForgeError(ERROR_CODES.CONTRACT_INVALID, `${where}: service token must be a non-empty string`, { details: { token } });
  }
  if (!TOKEN_RE.test(token)) {
    throw new ForgeError(ERROR_CODES.CONTRACT_INVALID, `${where}: service token "${token}" contains characters outside [A-Za-z0-9._:-]`, { details: { token } });
  }
}

/**
 * Create an isolated registry. Two registries share nothing.
 * @param {{ name?: string }} [options]
 */
export function createServiceRegistry(options = {}) {
  const registryName = typeof options.name === 'string' && options.name.length ? options.name : 'forge';
  /** @type {Map<string, any>} */
  const entries = new Map();
  /** @type {Map<string, any>} */
  const instances = new Map();
  let sealed = false;

  /**
   * @param {string} token
   * @param {(ctx: ResolverContext) => any} factory
   * @param {RegisterOptions} [opts]
   */
  function register(token, factory, opts = {}) {
    assertToken(token, 'register');
    if (sealed) {
      throw new ForgeError(ERROR_CODES.CONFLICT, `registry "${registryName}" is sealed; cannot register "${token}"`, { details: { token, registry: registryName } });
    }
    if (typeof factory !== 'function') {
      throw new ForgeError(ERROR_CODES.CONTRACT_INVALID, `register("${token}"): factory must be a function`, { details: { token } });
    }
    const exists = entries.has(token);
    if (exists && opts.override !== true) {
      throw new ForgeError(ERROR_CODES.CONFLICT, `service "${token}" is already registered`, { details: { token } });
    }
    if (!exists && opts.override === true) {
      throw new ForgeError(ERROR_CODES.NOT_FOUND, `override("${token}"): no such service to override`, { details: { token } });
    }
    const deps = Array.isArray(opts.deps) ? opts.deps.map(String) : [];
    for (const dep of deps) assertToken(dep, `register("${token}").deps`);
    entries.set(token, {
      token,
      factory,
      deps,
      singleton: opts.singleton !== false,
      overridden: exists,
      state: SERVICE_STATE.REGISTERED,
      resolutions: 0,
    });
    if (exists) instances.delete(token);
    return api;
  }

  /**
   * @param {string} token
   * @param {any} value
   */
  function registerValue(token, value) {
    return register(token, () => value);
  }

  /** @param {string} token */
  function has(token) {
    return typeof token === 'string' && entries.has(token);
  }

  /**
   * Resolve a service, instantiating it (and its declared deps) on first use.
   * @param {string} token
   * @param {string[]} [chain]
   * @returns {any}
   */
  function resolve(token, chain = []) {
    if (!has(token)) {
      throw new ForgeError(ERROR_CODES.NOT_FOUND, `unknown service "${token}" in registry "${registryName}"`, { details: { token, registry: registryName, chain: [...chain] } });
    }
    if (chain.includes(token)) {
      const cycle = [...chain, token];
      throw new ForgeError(ERROR_CODES.CONFLICT, `service dependency cycle: ${cycle.join(' -> ')}`, { details: { cycle, registry: registryName } });
    }
    const entry = entries.get(token);
    if (entry.singleton && instances.has(token)) return instances.get(token);
    if (entry.state === SERVICE_STATE.RESOLVING) {
      const cycle = [...chain, token];
      throw new ForgeError(ERROR_CODES.CONFLICT, `service dependency cycle: ${cycle.join(' -> ')}`, { details: { cycle, registry: registryName } });
    }
    entry.state = SERVICE_STATE.RESOLVING;
    entry.resolutions += 1;
    try {
      for (const dep of entry.deps) resolve(dep, [...chain, token]);
      const value = entry.factory({
        resolve: (dep) => resolve(dep, [...chain, token]),
        has,
        name: registryName,
      });
      if (entry.singleton) instances.set(token, value);
      entry.state = SERVICE_STATE.READY;
      return value;
    } catch (err) {
      entry.state = SERVICE_STATE.FAILED;
      throw err;
    }
  }

  function list() {
    return [...entries.values()]
      .map((e) => ({ token: e.token, deps: [...e.deps], singleton: e.singleton, state: e.state, resolutions: e.resolutions, overridden: e.overridden }))
      .sort((a, b) => a.token.localeCompare(b.token));
  }

  function describe() {
    return Object.freeze({
      name: registryName,
      sealed,
      count: entries.size,
      resolved: instances.size,
      services: Object.freeze(list().map((e) => Object.freeze(e))),
    });
  }

  function seal() {
    sealed = true;
    return api;
  }

  /** Drop cached singletons (registrations stay). For tests and run boundaries. */
  function reset() {
    instances.clear();
    for (const entry of entries.values()) entry.state = SERVICE_STATE.REGISTERED;
    return api;
  }

  const api = Object.freeze({
    name: registryName,
    register,
    registerValue,
    has,
    resolve,
    list,
    describe,
    seal,
    reset,
    isSealed: () => sealed,
    size: () => entries.size,
  });
  return api;
}
