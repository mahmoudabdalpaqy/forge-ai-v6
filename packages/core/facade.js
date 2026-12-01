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
//   3. per-call correlation and cooperative cancellation: a scope is a VIEW, not
//      an ambient stack, so two overlapping async runs cannot see or cancel each
//      other (see "Scopes" below);
//   4. a call log (injected logger + a bounded in-memory ring);
//   5. a redefinition guard - audit() reports V5 functions replaced after
//      install (spec: no undocumented wrapping/redefining of functions).
//
// Scopes: `facade.withCorrelation(id, view => ...)` / `withSignal(signal, view
// => ...)` / `withScope({...}, view => ...)` hand the callback a NEW view bound
// to that scope. There is no mutable ambient scope, so:
//   - a call is attributed to the scope whose view made it, always;
//   - a cancelled scope can only block calls made through its own view;
//   - a child view inherits the parent's correlation id but never its signal.
// Pure module: no DOM, no globals, no imports from V5 scripts.
import { ERROR_CODES, ForgeError, isErrorCode } from '../contracts/index.js';
import { createServiceRegistry } from './service-registry.js';
import { createOwnershipRegistry, createOwnedState, STATE_KEYS } from './state-ownership.js';

/**
 * The documented V5 surface V6 may call through the facade. Every entry is
 * checked against the live runtime at install time. Changing this table is a
 * contract change: docs/API_CONTRACTS.md must be updated in the same commit.
 *
 * `state` is READ-ONLY here on purpose: V5 state writes go through
 * `facade.ownedState`, which enforces key ownership. Leaving the write methods
 * on this table would publish an ungated second path to the same state.
 */
export const FACADE_CONTRACT = Object.freeze({
  errors: Object.freeze(['normalizeError', 'record', 'safeTry', 'getLog']),
  events: Object.freeze(['on', 'once', 'off', 'emit', 'listenerCount']),
  modules: Object.freeze(['register', 'get', 'list']),
  security: Object.freeze(['escapeHtml', 'isSafeHttpUrl', 'redactSecrets']),
  storage: Object.freeze(['readJson', 'writeJson', 'readText', 'writeText']),
  state: Object.freeze(['getSummary', 'getFiles']),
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
 * `aborted`, and a facade view bound to it refuses to start a call. A V5 call
 * already in flight is not interrupted (documented limitation).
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
 * @param {{ registry?: any, logger?: any, ownership?: any, stateOwners?: Record<string, string[]>, stateWriters?: Record<string, string[]>, owner?: string, correlationId?: string, now?: () => number }} [options]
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
  const ownership = options.ownership || createOwnershipRegistry({ owners: options.stateOwners || {}, writers: options.stateWriters || {} });
  const registry = options.registry || createServiceRegistry({ name: 'forge-v6' });
  const installedAt = new Date(now()).toISOString();

  /**
   * Resolved once: the vetted target object and the function reference captured
   * at install. Every view calls these, so a later replacement of a V5 function
   * cannot change what the facade runs - audit() reports it instead.
   * @type {{ path: string, nsName: string, methodName: string, target: any, original: Function }[]}
   */
  const resolved = [];
  for (const [nsName, methods] of Object.entries(FACADE_CONTRACT)) {
    for (const methodName of methods) {
      resolved.push({ path: `${nsName}.${methodName}`, nsName, methodName, target: forge[nsName], original: forge[nsName][methodName] });
    }
  }

  /** @type {any[]} */
  const callLog = [];
  let callCount = 0;

  /** @param {{ service: string, method: string, outcome: string, durationMs: number, correlationId: string, error?: any }} record */
  function emit(record) {
    callCount += 1;
    callLog.push(Object.freeze(record));
    if (callLog.length > CALL_LOG_LIMIT) callLog.shift();
    if (logger) {
      const level = record.outcome === 'error' ? 'error' : 'debug';
      const fn = typeof logger === 'function' ? logger : logger[level];
      if (typeof fn === 'function') {
        try { fn.call(logger, Object.freeze({ ...record })); } catch { /* logging must never break a call */ }
      }
    }
  }

  /**
   * @param {{ path: string, nsName: string, methodName: string, target: any, original: Function }} entry
   * @param {{ correlationId: string, signal: any }} scope
   */
  function makeCall(entry, scope) {
    const fallbackCode = FALLBACK_CODE[entry.nsName] || ERROR_CODES.INTERNAL;
    return function facadeMethod(...args) {
      if (scope.signal && scope.signal.aborted) {
        const err = new ForgeError(ERROR_CODES.CANCELLED, `${entry.nsName}.${entry.methodName} not called: scope cancelled${scope.signal.reason ? ` (${scope.signal.reason})` : ''}`, {
          correlationId: scope.correlationId || undefined,
          details: { service: entry.nsName, method: entry.methodName },
        });
        emit({ service: entry.nsName, method: entry.methodName, outcome: 'cancelled', durationMs: 0, correlationId: scope.correlationId, error: err });
        throw err;
      }
      const startedAt = now();
      try {
        const value = entry.original.apply(entry.target, args);
        if (value && typeof value.then === 'function') {
          return value.then(
            (v) => { emit({ service: entry.nsName, method: entry.methodName, outcome: 'ok', durationMs: now() - startedAt, correlationId: scope.correlationId }); return v; },
            (err) => {
              const fe = toFacadeError(err, { correlationId: scope.correlationId, fallbackCode, nsName: entry.nsName, methodName: entry.methodName });
              emit({ service: entry.nsName, method: entry.methodName, outcome: 'error', durationMs: now() - startedAt, correlationId: scope.correlationId, error: fe });
              throw fe;
            },
          );
        }
        emit({ service: entry.nsName, method: entry.methodName, outcome: 'ok', durationMs: now() - startedAt, correlationId: scope.correlationId });
        return value;
      } catch (err) {
        const fe = toFacadeError(err, { correlationId: scope.correlationId, fallbackCode, nsName: entry.nsName, methodName: entry.methodName });
        emit({ service: entry.nsName, method: entry.methodName, outcome: 'error', durationMs: now() - startedAt, correlationId: scope.correlationId, error: fe });
        throw fe;
      }
    };
  }

  /** Report V5 functions replaced after install (undocumented wrapping). */
  function audit() {
    /** @type {string[]} */
    const changed = [];
    for (const entry of resolved) {
      if (entry.target[entry.methodName] !== entry.original) changed.push(entry.path);
    }
    return Object.freeze({ ok: changed.length === 0, changed: Object.freeze(changed), checked: resolved.length });
  }

  function assertIntact() {
    const report = audit();
    if (!report.ok) {
      throw new ForgeError(ERROR_CODES.CONFLICT, `V5 functions were replaced after facade install: ${report.changed.join(', ')}`, { details: { changed: report.changed } });
    }
    return true;
  }

  /**
   * Build a view bound to one scope. Views share the vetted call table, the call
   * log, the registry and the ownership table; they differ only in the scope
   * their calls are attributed to.
   * @param {{ correlationId: string, signal: any }} scope
   */
  function buildView(scope) {
    /** @type {any} */
    const view = {
      contract: FACADE_CONTRACT,
      installedAt,
      scope: Object.freeze({ correlationId: scope.correlationId, signal: scope.signal }),
    };
    for (const [nsName, methods] of Object.entries(FACADE_CONTRACT)) {
      /** @type {Record<string, Function>} */
      const group = {};
      for (const entry of resolved) {
        if (entry.nsName === nsName && methods.includes(entry.methodName)) group[entry.methodName] = makeCall(entry, scope);
      }
      view[nsName] = Object.freeze(group);
    }

    /**
     * Derive a child view. Correlation id is inherited when not given; the
     * cancellation signal is NEVER inherited - a child must pass its own.
     * @param {{ correlationId?: string, signal?: any }} next
     * @param {(view: any) => any} fn
     */
    view.withScope = function withScope(next, fn) {
      const childScope = {
        correlationId: next && next.correlationId !== undefined ? String(next.correlationId) : scope.correlationId,
        signal: next && next.signal !== undefined ? next.signal : null,
      };
      return fn(buildView(childScope));
    };
    view.withCorrelation = (correlationId, fn) => view.withScope({ correlationId: String(correlationId) }, fn);
    view.withSignal = (signal, fn) => view.withScope({ signal }, fn);
    view.currentCorrelationId = () => scope.correlationId;

    /**
     * Invoke a contract path dynamically (for dispatchers that hold only a string).
     * @param {string} path e.g. "tools.run"
     * @param {any[]} [args]
     */
    view.call = function call(path, args = []) {
      const dot = typeof path === 'string' ? path.indexOf('.') : -1;
      const nsName = dot > 0 ? path.slice(0, dot) : '';
      const methodName = dot > 0 ? path.slice(dot + 1) : '';
      const group = view[nsName];
      if (!group || typeof group[methodName] !== 'function') {
        throw new ForgeError(ERROR_CODES.NOT_FOUND, `"${path}" is not part of the facade contract`, { details: { path } });
      }
      return group[methodName](...args);
    };

    view.audit = audit;
    view.assertIntact = assertIntact;
    view.getCallLog = () => Object.freeze(callLog.slice());
    view.callCount = () => callCount;
    view.createCancellationScope = createCancellationScope;
    view.ownership = ownership;
    view.services = registry;
    view.ownedState = ownedState;
    view.ownerFor = ownerFor;
    view.describe = () => Object.freeze({
      contract: FACADE_CONTRACT,
      installedAt,
      correlationId: scope.correlationId,
      callCount,
      audit: audit(),
      registry: registry.describe(),
      ownership: ownership.snapshot(),
      ownedStateOwner: ownedState ? ownedState.owner : null,
    });
    return Object.freeze(view);
  }

  /**
   * Gated state writes. The only write path the facade exposes, and one handle
   * per declared module owner (review finding 2): a handle can write the keys
   * that module owns (or is a declared writer of) and nothing else.
   * @type {Map<string, any>}
   */
  const handles = new Map();

  /** @param {string} name */
  function ownerFor(name) {
    if (typeof name !== 'string' || name.length === 0) {
      throw new ForgeError(ERROR_CODES.CONTRACT_INVALID, 'ownerFor: owner name must be a non-empty string', {});
    }
    if (handles.has(name)) return handles.get(name);
    const declared = ownership.snapshot();
    /** @type {Set<string>} */
    const known = new Set(Object.values(declared));
    for (const key of Object.keys(declared)) for (const writer of ownership.writersOf(key)) known.add(writer);
    if (!known.has(name)) {
      throw new ForgeError(ERROR_CODES.NOT_FOUND, `unknown state owner "${name}"; declared owners: ${[...known].sort().join(', ')}`, { details: { name, owners: [...known].sort() } });
    }
    const handle = logOwnedState(createOwnedState({ state: forge.state, ownership, owner: name }));
    handles.set(name, handle);
    return handle;
  }

  /**
   * Owned-state calls are logged and normalized like facade calls, so a state
   * write is visible in the same call log as the reads around it.
   * @param {any} base
   */
  function logOwnedState(base) {
    /** @type {Record<string, any>} */
    const out = { owner: base.owner };
    for (const methodName of ['getFiles', 'getSummary', 'replaceFiles', 'setFiles', 'setHist', 'setMem', 'setBusy']) {
      out[methodName] = (...args) => {
        const startedAt = now();
        try {
          const value = base[methodName](...args);
          emit({ service: 'state', method: methodName, outcome: 'ok', durationMs: now() - startedAt, correlationId: rootCorrelation });
          return value;
        } catch (err) {
          const fe = toFacadeError(err, { correlationId: rootCorrelation, fallbackCode: ERROR_CODES.STORAGE_FAILED, nsName: 'state', methodName });
          emit({ service: 'state', method: methodName, outcome: 'error', durationMs: now() - startedAt, correlationId: rootCorrelation, error: fe });
          throw fe;
        }
      };
    }
    return Object.freeze(out);
  }

  const rootCorrelation = String(options.correlationId || '');
  const ownedState = typeof options.owner === 'string' && options.owner ? ownerFor(options.owner) : null;
  const rootScope = { correlationId: rootCorrelation, signal: null };
  const facade = buildView(rootScope);

  // Wire the DI registry: V6 code resolves services instead of reaching for globals.
  if (!registry.has('forge')) registry.registerValue('forge', forge);
  if (!registry.has('facade')) registry.registerValue('facade', facade);
  for (const nsName of Object.keys(FACADE_CONTRACT)) {
    if (!registry.has(nsName)) registry.registerValue(nsName, facade[nsName]);
  }
  if (!registry.has('ownership')) registry.registerValue('ownership', ownership);
  if (!registry.has('stateKeys')) registry.registerValue('stateKeys', STATE_KEYS);
  if (!registry.has('logger')) registry.registerValue('logger', logger);
  if (!registry.has('cancellation')) registry.register('cancellation', () => createCancellationScope(), { singleton: false });
  if (ownedState && !registry.has('ownedState')) registry.registerValue('ownedState', ownedState);
  if (!registry.has('ownerFor')) registry.registerValue('ownerFor', ownerFor);

  return facade;
}

/**
 * Install the facade on the live namespace as `forge.v6`: non-writable and
 * non-configurable, so the boundary can be neither replaced nor deleted.
 * Installing twice throws E_CONFLICT.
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
  Object.defineProperty(forge, 'v6', { value: facade, enumerable: true, writable: false, configurable: false });
  return facade;
}
