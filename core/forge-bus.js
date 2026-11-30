// core/forge-bus.js
// Central namespace, decoupled EventBus, structured error normalization, and module registry.
(function (root) {
  'use strict';

  const Forge = root.Forge || (root.Forge = {});
  Forge.version = '1.0.0-phase1b';

  // ---- Structured Error Handling ----
  class ForgeError extends Error {
    constructor(code, message, options = {}) {
      super(String(message || 'Unexpected Forge error'));
      this.name = 'ForgeError';
      this.code = String(code || 'FORGE_ERROR');
      this.recoverable = options.recoverable !== false;
      this.context = options.context || {};
      if (options.cause !== undefined) this.cause = options.cause;
      this.timestamp = Date.now();
    }
  }

  const MAX_ERROR_LOG = 50;
  const errorLog = [];

  function safeRedact(str) {
    try {
      if (Forge.security && typeof Forge.security.redactSecrets === 'function') {
        return Forge.security.redactSecrets(str);
      }
      if (typeof root.redactSecrets === 'function') {
        return root.redactSecrets(str);
      }
    } catch {}
    return String(str ?? '');
  }

  function normalizeError(err, fallbackCode = 'UNKNOWN_ERROR', context = {}) {
    if (err instanceof ForgeError) {
      return err;
    }
    const rawMsg = err && typeof err === 'object' && 'message' in err ? err.message : String(err ?? 'Unknown error');
    const code = (err && typeof err === 'object' && err.code) || fallbackCode;
    const fe = new ForgeError(code, safeRedact(rawMsg), {
      recoverable: !(err && err.name === 'TypeError'),
      context,
      cause: err,
    });
    if (err && typeof err === 'object') {
      if ('status' in err) fe.status = err.status;
      if ('retryAfter' in err) fe.retryAfter = err.retryAfter;
      if ('text' in err) fe.text = safeRedact(err.text);
      if ('name' in err && err.name === 'AbortError') {
        fe.name = 'AbortError';
        fe.code = 'ABORTED';
      }
    }
    return fe;
  }

  function recordError(err, code = 'RUNTIME_ERROR', context = {}) {
    const fe = normalizeError(err, code, context);
    const entry = {
      code: fe.code,
      message: safeRedact(fe.message).slice(0, 300),
      recoverable: fe.recoverable,
      context: fe.context,
      at: fe.timestamp,
    };
    errorLog.push(entry);
    if (errorLog.length > MAX_ERROR_LOG) errorLog.shift();
    events.emit('error:recorded', entry);
    return fe;
  }

  function safeTry(fn, code = 'SAFE_TRY_ERROR', context = {}) {
    try {
      return { ok: true, value: fn(), error: null };
    } catch (err) {
      const fe = recordError(err, code, context);
      return { ok: false, value: undefined, error: fe };
    }
  }

  // ---- Decoupled Event Bus ----
  const listeners = new Map();

  const events = {
    on(eventName, handler) {
      if (typeof handler !== 'function') return () => {};
      if (!listeners.has(eventName)) listeners.set(eventName, new Set());
      listeners.get(eventName).add(handler);
      return () => events.off(eventName, handler);
    },
    once(eventName, handler) {
      if (typeof handler !== 'function') return () => {};
      const wrapper = payload => {
        events.off(eventName, wrapper);
        handler(payload);
      };
      return events.on(eventName, wrapper);
    },
    off(eventName, handler) {
      const set = listeners.get(eventName);
      if (!set) return;
      set.delete(handler);
      if (set.size === 0) listeners.delete(eventName);
    },
    emit(eventName, payload) {
      const set = listeners.get(eventName);
      if (!set || set.size === 0) return 0;
      let count = 0;
      for (const fn of [...set]) {
        try {
          fn(payload);
          count++;
        } catch (err) {
          if (eventName !== 'error:recorded') {
            recordError(err, 'EVENT_LISTENER_ERROR', { eventName });
          }
        }
      }
      return count;
    },
    listenerCount(eventName) {
      const set = listeners.get(eventName);
      return set ? set.size : 0;
    },
    clear() {
      listeners.clear();
    },
  };

  // ---- Module Registry ----
  const registry = new Map();
  const modules = {
    register(name, meta = {}) {
      const key = String(name || '').trim();
      if (!key) throw new ForgeError('INVALID_MODULE', 'Module name is required');
      const entry = Object.assign({ name: key, layer: 'feature', exports: [], registeredAt: Date.now() }, meta);
      registry.set(key, entry);
      events.emit('module:registered', entry);
      return entry;
    },
    get(name) {
      return registry.get(name) || null;
    },
    list() {
      return [...registry.values()];
    },
  };

  Forge.errors = {
    ForgeError,
    normalizeError,
    record: recordError,
    safeTry,
    getLog: () => errorLog.slice(),
    clearLog: () => {
      errorLog.length = 0;
    },
  };
  Forge.events = events;
  Forge.modules = modules;

  modules.register('core/forge-bus', {
    layer: 'core',
    responsibility: 'Namespace, EventBus, ForgeError normalization, diagnostic ring buffer, module registry',
    exports: ['Forge.events', 'Forge.errors', 'Forge.modules'],
  });
})(typeof globalThis !== 'undefined' ? globalThis : window);
