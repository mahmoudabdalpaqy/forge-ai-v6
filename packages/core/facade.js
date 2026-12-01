// @ts-check
// Forge V6 core - compatibility facade over the V5 `Forge.*` surface.
//
// Spec P1: "create a compatibility facade for the current Forge.* interfaces".
// V6 code talks to one documented boundary; V5 keeps working unchanged. The
// facade moves, renames and re-implements nothing: every method delegates to the
// live V5 function, called with its own namespace object as `this`, the same
// arguments, and the same return value (sync stays sync, promise stays promise).
//
// What the facade adds, and only this:
//   1. a frozen contract (FACADE_CONTRACT) - a missing V5 method fails install
//      closed instead of silently wrapping `undefined`;
//   2. one error shape for anything a V5 call throws (ForgeError with a code,
//      a correlation id, and the original message/cause preserved);
//   3. cooperative cancellation checked at call boundaries (AbortSignal-shaped);
//   4. a call log (injected logger + a bounded in-memory ring);
//   5. a redefinition guard - audit() reports V5 functions replaced after
//      install (spec: no undocumented wrapping/redefining of functions).
// Pure module: no DOM, no globals, no imports from V5 scripts.
import { ERROR_CODES, ForgeError, isErrorCode } from '../contracts/index.js';
import { createServiceRegistry } from './service-registry.js';
import { createOwnershipRegistry, createOwnedState } from './state-ownership.js';

/**
 * The documented V5 surface V6 may call through the facade. Every entry is
 * checked against the live runtime at install time. Changing this table is a
 * contract change: docs/API_CONTRACTS.md must be updated in the same commit.
 */
export const FACADE_CONTRACT = Object.freeze({
  errors: Object.freeze(['normalizeError', 'record', 'safeTry', 'getLog']),
  events: Object.freeze(['on', 'once', 'off', 'emit', 'listenerCount']),
  modules: Object.freeze(['register', 'get', 'list']),
  security: Object.freeze(['escapeHtml', 'isSafeHttpUrl', 'redactSecrets']),
  storage: Object.freeze(['readJson', 'writeJson', 'readText', 'writeText']),
  state: Object.freeze(['getSummary', 'getFiles', 'replaceFiles', 'setFiles', 'setHist', 'setMem', 'setBusy']),
  ai: Object.freeze(['ask', 'stream', 'listModels', 'pick', 'chainList']),
  tools: Object.freeze(['list', 'run', 'describe', 'health', 'get', 'count']),
  agent: Object.freeze(['parseCalls', 'runCalls', 'instructions', 'allowed']),
  roles: Object.freeze(['list', 'plan', 'run', 'enabled']),
  models: Object.freeze(['listAdapters', 'getAdapter', 'invoke', 'checkHealth']),
  helper: Object.freeze(['call', 'connected', 'ping', 'configure', 'approve', 'kill']),
  workflow: Object.freeze(['gateCheck', 'qadd', 'qgo', 'specStage', 'parseTasks']),
  preview: Object.freeze(['assemble', 'runJs', 'checkWeb', 'clickTest']),
});

/** Which V6 error code a failure in each namespace falls back to. */
const FALLBACK_CODE = Object.freeze({
  ai: ERROR_CODES.MODEL_FAILED,
  models: ERROR_CODES.MODEL_FAILED,
  tools: ERROR_CODES.TOOL_FAILED,
  helper: ERROR_CODES.TOOL_FAILED,
  preview: ERROR_CODES.TOOL_FAILED,
  storage: ERROR_CODES.STORAGE_FAILED,
  state: ERROR_CODES.STORAGE_FAILED,
});

const CALL_LOG_LIMIT = 200;

/**
 * Cooperative cancellation. The returned scope is not a thread cancel: it flips
 * `aborted`, and the facade refuses to start a call on an aborted scope. A V5
 * call already in flight is not interrupted (documented limitation).
 */
export function createCancellationScope() {
  let aborted = false;
  let reason = '';
  const listeners = new Set();
  const signal = {
    get aborted() { return aborted; },
    get reason() { return reason; },
    addEventListener(type, fn) { if (type === 'abort' && typeof fn === 'function') listeners.add(fn); },
    removeEventListener(type, fn) { if (type === 'abort') listeners.delete(fn); },
  };
  return Object.freeze({
    signal,
    get cancelled() { return aborted; },
    cancel(why = 'cancelled') {
      if (aborted) return false;
      aborted = true;
      reason = String(why);
      for (const fn of [...listeners]) {
        try { fn({ type: 'abort', reason }); } catch { /* a listener must not break cancellation */ }
      }
      return true;
    },
  });
}

/**
 * @param {unknown} err
 * @param {{ correlationId?: string, fallbackCode: string, nsName: string, methodName: string }} ctx
 */
function toFacadeError(err, ctx) {
  const correlationId = ctx.correlationId || undefined;
  if (err instanceof ForgeError) {
    return new ForgeError(err.code, err.message, { correlationId: err.correlationId || correlationId, details: err.details, cause: err.cause instanceof Error ? err.cause : undefined });
  }
  // Realm-safe: a V5 script may throw an Error created in another realm, where
  // `instanceof Error` is false. Duck-type instead of trusting instanceof.
  const errorLike = !!err && typeof err === 'object' && typeof (/** @type {any} */ (err).message) === 'string';
  const rawCode = errorLike ? /** @type {any} */ (err).code : undefined;
  const code = /** @type {any} */ (typeof rawCode === 'string' && isErrorCode(rawCode) ? rawCode : ctx.fallbackCode);
  return new ForgeError(code, errorLike ? /** @type {any} */ (err).message : String(err), {
    correlationId,
    details: { service: ctx.nsName, method: ctx.methodName },
    cause: errorLike ? /** @type {Error} */ (err) : undefined,
  });
}

/**
 * Build the facade without installing it. Throws E_CONTRACT_INVALID when the
 * live V5 surface does not satisfy FACADE_CONTRACT.
 * @param {any} forge the live V5 `Forge` namespace
 * @param {{ registry?: any, logger?: any, ownership?: any, stateOwners?: Record<string, string[]>, owner?: string, correlationId?: string, now?: () => number }} [options]
 */
export function createCompatibilityFacade(forge, options = {}) {
  if (!forge || typeof forge !== 'object') {
    throw new ForgeError(ERROR_CODES.CONTRACT_INVALID, 'createCompatibilityFacade: the V5 Forge namespace must be injected', {});
  }
  /** @type {string[]} */
  const missing = [];
  for (const [nsName, methods] of Object.entries(FACADE_CONTRACT)) {
    const target = forge[nsName];
    if (!target || typeof target !== 'object') { missing.push(nsName); continue; }
    for (const methodName of methods) {
      if (typeof target[methodName] !== 'function') missing.push(`${nsName}.${methodName}`);
    }
  }
  if (missing.length) {
    throw new ForgeError(ERROR_CODES.CONTRACT_INVALID, `V5 surface does not satisfy the facade contract; missing: ${missing.join(', ')}`, { details: { missing } });
  }

  const now = typeof options.now === 'function' ? options.now : () => Date.now();
  const logger = options.logger || null;
  const ownership = options.ownership || createOwnershipRegistry({ owners: options.stateOwners || {} });
  const registry = options.registry || createServiceRegistry({ name: 'forge-v6' });
  /** @type {{ path: string, fn: Function }[]} */
  const baseline = [];
  /** @type {{ correlationId: string, signal: any }[]} */
  const scopes = [{ correlationId: String(options.correlationId || ''), signal: null }];
  /** @type {any[]} */
  const callLog = [];
  let callCount = 0;

  const currentScope = () => scopes[scopes.length - 1];

  /** @param {{ service: string, method: string, outcome: string, durationMs: number, correlationId: string, error?: any }} record */
  function emit(record) {
    callCount += 1;
    callLog.push(Object.freeze(record));
    if (callLog.length > CALL_LOG_LIMIT) callLog.shift();
    if (logger) {
      const line = `${record.outcome === 'error' ? 'error' : 'debug'}`;
      const fn = typeof logger === 'function' ? logger : logger[line];
      if (typeof fn === 'function') {
        try { fn.call(logger, Object.freeze({ ...record })); } catch { /* logging must never break a call */ }
      }
    }
  }

  /**
   * @param {string} nsName
   * @param {string} methodName
   */
  function wrap(nsName, methodName) {
    const target = forge[nsName];
    const original = target[methodName];
    baseline.push({ path: `${nsName}.${methodName}`, fn: original });
    const fallbackCode = FALLBACK_CODE[nsName] || ERROR_CODES.INTERNAL;
    return function facadeMethod(...args) {
      const scope = currentScope();
      if (scope.signal && scope.signal.aborted) {
        const err = new ForgeError(ERROR_CODES.CANCELLED, `${nsName}.${methodName} not called: scope cancelled${scope.signal.reason ? ` (${scope.signal.reason})` : ''}`, {
          correlationId: scope.correlationId || undefined,
          details: { service: nsName, method: methodName },
        });
        emit({ service: nsName, method: methodName, outcome: 'cancelled', durationMs: 0, correlationId: scope.correlationId, error: err });
        throw err;
      }
      const startedAt = now();
      try {
        const value = original.apply(target, args);
        if (value && typeof value.then === 'function') {
          return value.then(
            (v) => { emit({ service: nsName, method: methodName, outcome: 'ok', durationMs: now() - startedAt, correlationId: scope.correlationId }); return v; },
            (err) => {
              const fe = toFacadeError(err, { correlationId: scope.correlationId, fallbackCode, nsName, methodName });
              emit({ service: nsName, method: methodName, outcome: 'error', durationMs: now() - startedAt, correlationId: scope.correlationId, error: fe });
              throw fe;
            },
          );
        }
        emit({ service: nsName, method: methodName, outcome: 'ok', durationMs: now() - startedAt, correlationId: scope.correlationId });
        return value;
      } catch (err) {
        const fe = toFacadeError(err, { correlationId: scope.correlationId, fallbackCode, nsName, methodName });
        emit({ service: nsName, method: methodName, outcome: 'error', durationMs: now() - startedAt, correlationId: scope.correlationId, error: fe });
        throw fe;
      }
    };
  }

  /** @type {Record<string, any>} */
  const facade = {
    contract: FACADE_CONTRACT,
    installedAt: new Date(now()).toISOString(),
  };

  for (const [nsName, methods] of Object.entries(FACADE_CONTRACT)) {
    /** @type {Record<string, Function>} */
    const group = {};
    for (const methodName of methods) group[methodName] = wrap(nsName, methodName);
    facade[nsName] = Object.freeze(group);
  }

  facade.createCancellationScope = createCancellationScope;
  facade.currentCorrelationId = () => currentScope().correlationId;
  facade.currentSignal = () => currentScope().signal;

  /**
   * Run `fn` with an ambient correlation id and/or cancellation signal. The
   * scope is popped when a returned promise settles, so async work keeps it.
   * @param {{ correlationId?: string, signal?: any }} scope
   * @param {() => any} fn
   */
  facade.withScope = function withScope(scope, fn) {
    const next = Object.freeze({ ...currentScope(), ...scope });
    scopes.push(next);
    let result;
    try {
      result = fn();
    } catch (err) {
      scopes.pop();
      throw err;
    }
    if (result && typeof result.then === 'function') {
      return result.then(
        (v) => { scopes.pop(); return v; },
        (err) => { scopes.pop(); throw err; },
      );
    }
    scopes.pop();
    return result;
  };
  facade.withCorrelation = (correlationId, fn) => facade.withScope({ correlationId: String(correlationId) }, fn);
  facade.withSignal = (signal, fn) => facade.withScope({ signal }, fn);

  /**
   * Invoke a contract path dynamically (for dispatchers that only hold a string).
   * @param {string} path e.g. "tools.run"
   * @param {any[]} [args]
   */
  facade.call = function call(path, args = []) {
    const dot = typeof path === 'string' ? path.indexOf('.') : -1;
    const nsName = dot > 0 ? path.slice(0, dot) : '';
    const methodName = dot > 0 ? path.slice(dot + 1) : '';
    const group = facade[nsName];
    if (!group || typeof group[methodName] !== 'function') {
      throw new ForgeError(ERROR_CODES.NOT_FOUND, `"${path}" is not part of the facade contract`, { details: { path } });
    }
    return group[methodName](...args);
  };

  /** Report V5 functions replaced after install (undocumented wrapping). */
  facade.audit = function audit() {
    /** @type {string[]} */
    const changed = [];
    for (const entry of baseline) {
      const dot = entry.path.indexOf('.');
      const nsName = entry.path.slice(0, dot);
      const methodName = entry.path.slice(dot + 1);
      const live = forge[nsName] ? forge[nsName][methodName] : undefined;
      if (live !== entry.fn) changed.push(entry.path);
    }
    return Object.freeze({ ok: changed.length === 0, changed: Object.freeze(changed), checked: baseline.length });
  };
  facade.assertIntact = function assertIntact() {
    const report = facade.audit();
    if (!report.ok) {
      throw new ForgeError(ERROR_CODES.CONFLICT, `V5 functions were replaced after facade install: ${report.changed.join(', ')}`, { details: { changed: report.changed } });
    }
    return true;
  };

  facade.getCallLog = () => Object.freeze(callLog.slice());
  facade.callCount = () => callCount;
  facade.ownership = ownership;

  if (typeof options.owner === 'string' && options.owner) {
    facade.ownedState = createOwnedState({ state: forge.state, ownership, owner: options.owner });
  }

  // Wire the DI registry: V6 code resolves services instead of reaching for globals.
  if (!registry.has('forge')) registry.registerValue('forge', forge);
  if (!registry.has('facade')) registry.registerValue('facade', facade);
  for (const nsName of Object.keys(FACADE_CONTRACT)) {
    if (!registry.has(nsName)) registry.registerValue(nsName, facade[nsName]);
  }
  if (!registry.has('ownership')) registry.registerValue('ownership', ownership);
  if (!registry.has('logger')) registry.registerValue('logger', logger);
  if (!registry.has('cancellation')) registry.register('cancellation', () => createCancellationScope(), { singleton: false });
  if (facade.ownedState && !registry.has('ownedState')) registry.registerValue('ownedState', facade.ownedState);
  facade.services = registry;

  facade.describe = () => Object.freeze({
    contract: FACADE_CONTRACT,
    installedAt: facade.installedAt,
    correlationId: currentScope().correlationId,
    callCount,
    audit: facade.audit(),
    registry: registry.describe(),
    ownership: ownership.snapshot(),
  });

  return Object.freeze(facade);
}

/**
 * Install the facade on the live namespace as a non-writable `forge.v6`.
 * Refuses to install twice: redefining the boundary silently is exactly what
 * P1 forbids.
 * @param {any} forge
 * @param {Parameters<typeof createCompatibilityFacade>[1]} [options]
 */
export function installCompatibilityFacade(forge, options = {}) {
  if (!forge || typeof forge !== 'object') {
    throw new ForgeError(ERROR_CODES.CONTRACT_INVALID, 'installCompatibilityFacade: the V5 Forge namespace must be injected', {});
  }
  if (Object.prototype.hasOwnProperty.call(forge, 'v6')) {
    throw new ForgeError(ERROR_CODES.CONFLICT, 'forge.v6 is already installed; the facade boundary cannot be redefined', { details: { installedAt: forge.v6 && forge.v6.installedAt } });
  }
  const facade = createCompatibilityFacade(forge, options);
  Object.defineProperty(forge, 'v6', { value: facade, enumerable: true, writable: false, configurable: true });
  return facade;
}
