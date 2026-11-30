// brain/brain-memory.js
// Per-brain isolated memory foundation partitioned into 5 scopes, with permission checks,
// explicit opt-in cross-brain sharing, retention/size limits, integrity checks, and vector extension hook.
(function (root) {
  'use strict';

  const Forge = root.Forge;
  if (!Forge) throw new Error('Forge core must be loaded before brain/brain-memory.js');

  const STORAGE_PREFIX = 'forge.brain.mem.';
  const SCOPES = Object.freeze(['identity', 'knowledge', 'workingContext', 'taskHistory', 'preferences']);
  const UNSAFE_KEYS = (Forge.security && Forge.security.UNSAFE_KEYS) || new Set(['__proto__', 'constructor', 'prototype']);

  const DEFAULT_LIMITS = {
    maxEntriesPerScope: 50,
    maxBytes: 65536,
    retentionMs: 7 * 24 * 60 * 60 * 1000,
  };

  const stores = new Map();
  const brainLimits = new Map();
  const vectorAdapters = new Map();

  function storageKey(brainId) {
    return STORAGE_PREFIX + String(brainId);
  }

  function emptyStore(brainId) {
    const scopes = {};
    for (const s of SCOPES) scopes[s] = {};
    return { brainId, version: 1, scopes, updatedAt: Date.now() };
  }

  function computeChecksum(payloadObj) {
    const str = JSON.stringify(payloadObj);
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(16).padStart(8, '0');
  }

  function sanitizeMemoryValue(val) {
    if (val === null || val === undefined) return val;
    if (typeof val === 'string') return Forge.security.redactSecrets(val);
    if (typeof val === 'number' || typeof val === 'boolean') return val;
    if (typeof val === 'function') return undefined;
    if (Array.isArray(val)) return val.map(sanitizeMemoryValue).filter(v => v !== undefined);
    if (typeof val === 'object') {
      const out = {};
      for (const k of Object.keys(val)) {
        if (UNSAFE_KEYS.has(k)) continue;
        const clean = sanitizeMemoryValue(val[k]);
        if (clean !== undefined) out[k] = clean;
      }
      return out;
    }
    return undefined;
  }

  function configureBrainMemory(brainId, profile = {}) {
    const id = String(brainId || '').trim();
    if (!id) throw new Forge.errors.ForgeError('INVALID_BRAIN_ID', 'brainId is required');
    brainLimits.set(id, {
      enabled: profile.enabled !== false,
      maxEntriesPerScope: Math.max(1, Number(profile.maxEntriesPerScope) || DEFAULT_LIMITS.maxEntriesPerScope),
      maxBytes: Math.max(1024, Number(profile.maxBytes) || DEFAULT_LIMITS.maxBytes),
      retentionMs: Math.max(1000, Number(profile.retentionMs) || DEFAULT_LIMITS.retentionMs),
      allowCrossBrainSharing: Boolean(profile.allowCrossBrainSharing),
    });
    if (!stores.has(id)) {
      stores.set(id, loadStore(id));
    }
    return Object.assign({}, brainLimits.get(id));
  }

  function getLimits(brainId) {
    return brainLimits.get(brainId) || DEFAULT_LIMITS;
  }

  function loadStore(brainId) {
    const raw = Forge.storage.readJson(storageKey(brainId), null);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !raw.scopes || typeof raw.scopes !== 'object') {
      return emptyStore(brainId);
    }
    const expected = computeChecksum({ brainId: raw.brainId, version: raw.version, scopes: raw.scopes });
    if (raw._integrity && raw._integrity !== expected) {
      Forge.errors.record(new Error(`Brain memory integrity mismatch for "${brainId}"`), 'BRAIN_MEMORY_INTEGRITY_ERROR', { brainId });
      return emptyStore(brainId);
    }
    const clean = emptyStore(brainId);
    for (const scope of SCOPES) {
      const srcScope = raw.scopes[scope];
      if (!srcScope || typeof srcScope !== 'object' || Array.isArray(srcScope)) continue;
      for (const k of Object.keys(srcScope)) {
        if (UNSAFE_KEYS.has(k)) continue;
        const entry = srcScope[k];
        if (!entry || typeof entry !== 'object') continue;
        clean.scopes[scope][k] = {
          value: sanitizeMemoryValue(entry.value),
          updatedAt: Number(entry.updatedAt) || Date.now(),
          expiresAt: entry.expiresAt ? Number(entry.expiresAt) : null,
          sharedFrom: entry.sharedFrom ? String(entry.sharedFrom) : null,
        };
      }
    }
    clean.updatedAt = Number(raw.updatedAt) || Date.now();
    return clean;
  }

  function persistStore(brainId, store) {
    const body = { brainId: store.brainId, version: store.version, scopes: store.scopes };
    const wrapped = {
      brainId: store.brainId,
      version: store.version,
      scopes: store.scopes,
      updatedAt: store.updatedAt,
      _integrity: computeChecksum(body),
    };
    return Forge.storage.writeJson(storageKey(brainId), wrapped);
  }

  function enforcePolicy(brainId, store) {
    const limits = getLimits(brainId);
    const now = Date.now();
    // 1. Evict expired entries
    for (const scope of SCOPES) {
      const map = store.scopes[scope];
      for (const k of Object.keys(map)) {
        const exp = map[k].expiresAt;
        if (exp && exp <= now) delete map[k];
      }
      // 2. Cap entries per scope (FIFO/LRU oldest updatedAt first)
      const keys = Object.keys(map);
      if (keys.length > limits.maxEntriesPerScope) {
        keys.sort((a, b) => (map[a].updatedAt || 0) - (map[b].updatedAt || 0));
        const excess = keys.length - limits.maxEntriesPerScope;
        for (let i = 0; i < excess; i++) delete map[keys[i]];
      }
    }
    // 3. Enforce maxBytes across store (evict taskHistory & workingContext oldest entries first)
    let serialized = JSON.stringify(store.scopes);
    if (serialized.length > limits.maxBytes) {
      const candidates = [];
      for (const scope of ['taskHistory', 'workingContext', 'knowledge', 'preferences', 'identity']) {
        for (const k of Object.keys(store.scopes[scope])) {
          candidates.push({ scope, key: k, updatedAt: store.scopes[scope][k].updatedAt || 0 });
        }
      }
      candidates.sort((a, b) => a.updatedAt - b.updatedAt);
      for (const c of candidates) {
        delete store.scopes[c.scope][c.key];
        serialized = JSON.stringify(store.scopes);
        if (serialized.length <= limits.maxBytes) break;
      }
    }
  }

  function assertScopeValid(scope) {
    if (!SCOPES.includes(scope)) {
      throw new Forge.errors.ForgeError('INVALID_MEMORY_SCOPE', `Invalid memory scope "${scope}". Allowed: ${SCOPES.join(', ')}`);
    }
  }

  function checkCallerIsolation(targetBrainId, opts = {}) {
    if (opts.callerBrainId && opts.callerBrainId !== targetBrainId) {
      return {
        ok: false,
        reason: `Memory isolation violation: brain "${opts.callerBrainId}" cannot directly access "${targetBrainId}" memory.`,
      };
    }
    return { ok: true };
  }

  function write(brainId, scope, key, value, opts = {}) {
    assertScopeValid(scope);
    const id = String(brainId || '').trim();
    const k = String(key || '').trim();
    if (!id || !k || UNSAFE_KEYS.has(k)) {
      return { ok: false, error: 'Invalid brainId or memory key.' };
    }
    const iso = checkCallerIsolation(id, opts);
    if (!iso.ok) {
      Forge.events.emit('brain:permission-denied', { brainId: opts.callerBrainId, target: id, permission: 'memory.write', reason: iso.reason });
      return { ok: false, error: iso.reason };
    }
    if (Forge.brain && Forge.brain.permissions) {
      const auth = Forge.brain.permissions.authorize(id, 'memory.write', {
        action: 'memory-write',
        target: `${scope}:${k}`,
      });
      if (!auth.ok) return { ok: false, error: auth.reason };
    }
    const limits = getLimits(id);
    if (!limits.enabled) return { ok: false, error: 'Memory is disabled for this brain.' };

    const store = stores.get(id) || loadStore(id);
    const cleanVal = sanitizeMemoryValue(value);
    const now = Date.now();
    const ttl = opts.ttlMs !== undefined ? Number(opts.ttlMs) : limits.retentionMs;
    store.scopes[scope][k] = {
      value: cleanVal,
      updatedAt: now,
      expiresAt: ttl > 0 ? now + ttl : null,
      sharedFrom: opts.sharedFrom ? String(opts.sharedFrom) : null,
    };
    store.updatedAt = now;
    enforcePolicy(id, store);
    stores.set(id, store);
    persistStore(id, store);
    Forge.events.emit('brain:memory-updated', { brainId: id, scope, key: k, action: 'write' });
    return { ok: true, scope, key: k };
  }

  function read(brainId, scope, key, opts = {}) {
    assertScopeValid(scope);
    const id = String(brainId || '').trim();
    const k = String(key || '').trim();
    if (!id || !k || UNSAFE_KEYS.has(k)) return { ok: false, error: 'Invalid brainId or memory key.' };

    const iso = checkCallerIsolation(id, opts);
    if (!iso.ok) {
      Forge.events.emit('brain:permission-denied', { brainId: opts.callerBrainId, target: id, permission: 'memory.read', reason: iso.reason });
      return { ok: false, error: iso.reason };
    }
    if (Forge.brain && Forge.brain.permissions) {
      const auth = Forge.brain.permissions.authorize(id, 'memory.read', {
        action: 'memory-read',
        target: `${scope}:${k}`,
      });
      if (!auth.ok) return { ok: false, error: auth.reason };
    }

    const store = stores.get(id) || loadStore(id);
    stores.set(id, store);
    const entry = store.scopes[scope][k];
    if (!entry) return { ok: true, found: false, value: undefined };
    if (entry.expiresAt && entry.expiresAt <= Date.now()) {
      delete store.scopes[scope][k];
      persistStore(id, store);
      return { ok: true, found: false, value: undefined };
    }
    return { ok: true, found: true, value: sanitizeMemoryValue(entry.value), updatedAt: entry.updatedAt };
  }

  function readScope(brainId, scope, opts = {}) {
    assertScopeValid(scope);
    const id = String(brainId || '').trim();
    const iso = checkCallerIsolation(id, opts);
    if (!iso.ok) return { ok: false, error: iso.reason };
    if (Forge.brain && Forge.brain.permissions) {
      const auth = Forge.brain.permissions.authorize(id, 'memory.read', { action: 'memory-read-scope', target: scope });
      if (!auth.ok) return { ok: false, error: auth.reason };
    }
    const store = stores.get(id) || loadStore(id);
    stores.set(id, store);
    const now = Date.now();
    const out = {};
    for (const [k, entry] of Object.entries(store.scopes[scope])) {
      if (entry.expiresAt && entry.expiresAt <= now) continue;
      out[k] = sanitizeMemoryValue(entry.value);
    }
    return { ok: true, scope, entries: out };
  }

  // Explicit opt-in cross-brain sharing requiring authorization on both sender & receiver + explicit grant
  function shareWith({ fromBrainId, toBrainId, scope, key, grant }) {
    assertScopeValid(scope);
    if (!grant || grant.approved !== true) {
      return { ok: false, error: 'Explicit sharing grant (grant.approved === true) is required.' };
    }
    const fromLimits = getLimits(fromBrainId);
    const toLimits = getLimits(toBrainId);
    if (!fromLimits.allowCrossBrainSharing && !grant.overrideProfile) {
      return { ok: false, error: `Source brain "${fromBrainId}" memoryProfile disallows cross-brain sharing.` };
    }
    if (!toLimits.allowCrossBrainSharing && !grant.overrideProfile) {
      return { ok: false, error: `Target brain "${toBrainId}" memoryProfile disallows cross-brain sharing.` };
    }
    if (Forge.brain && Forge.brain.permissions) {
      const pFromComm = Forge.brain.permissions.authorize(fromBrainId, 'brain.communicate', { target: toBrainId });
      if (!pFromComm.ok) return { ok: false, error: pFromComm.reason };
      const pRead = Forge.brain.permissions.authorize(fromBrainId, 'memory.read', { target: `${scope}:${key}` });
      if (!pRead.ok) return { ok: false, error: pRead.reason };
      const pToWrite = Forge.brain.permissions.authorize(toBrainId, 'memory.write', { target: `${scope}:shared:${fromBrainId}:${key}` });
      if (!pToWrite.ok) return { ok: false, error: pToWrite.reason };
    }
    const readRes = read(fromBrainId, scope, key);
    if (!readRes.ok || !readRes.found) {
      return { ok: false, error: readRes.error || 'Memory entry not found to share.' };
    }
    return write(toBrainId, scope, `shared.${fromBrainId}.${key}`, readRes.value, { sharedFrom: fromBrainId });
  }

  function clearBrainMemory(brainId, opts = {}) {
    const id = String(brainId || '').trim();
    const iso = checkCallerIsolation(id, opts);
    if (!iso.ok) return { ok: false, error: iso.reason };
    if (!opts.systemReset && Forge.brain && Forge.brain.permissions) {
      const auth = Forge.brain.permissions.authorize(id, 'memory.write', {
        action: 'memory-clear',
        target: id,
        destructive: true,
        confirmFn: opts.confirmFn,
      });
      if (!auth.ok) return { ok: false, cancelled: Boolean(auth.cancelled), error: auth.reason };
    }
    const empty = emptyStore(id);
    stores.set(id, empty);
    persistStore(id, empty);
    Forge.events.emit('brain:memory-updated', { brainId: id, scope: '*', key: '*', action: 'clear' });
    return { ok: true };
  }

  function getUsage(brainId) {
    const id = String(brainId || '').trim();
    const store = stores.get(id) || loadStore(id);
    const limits = getLimits(id);
    const counts = {};
    let totalEntries = 0;
    for (const s of SCOPES) {
      counts[s] = Object.keys(store.scopes[s]).length;
      totalEntries += counts[s];
    }
    const bytes = JSON.stringify(store.scopes).length;
    return {
      brainId: id,
      bytes,
      maxBytes: limits.maxBytes,
      totalEntries,
      countsByScope: counts,
      updatedAt: store.updatedAt,
    };
  }

  // Extensible future Vector DB / Semantic retrieval adapter interface (not a full Vector DB)
  function registerVectorAdapter(adapter) {
    if (!adapter || typeof adapter.id !== 'string' || typeof adapter.upsert !== 'function' || typeof adapter.query !== 'function') {
      throw new Forge.errors.ForgeError('INVALID_VECTOR_ADAPTER', 'Vector adapter requires id, upsert(), and query().');
    }
    vectorAdapters.set(adapter.id, adapter);
    return adapter.id;
  }

  Forge.brain = Forge.brain || {};
  Forge.brain.memory = {
    SCOPES,
    configureBrainMemory,
    write,
    read,
    readScope,
    shareWith,
    clearBrainMemory,
    getUsage,
    registerVectorAdapter,
    listVectorAdapters: () => [...vectorAdapters.keys()],
  };

  Forge.modules.register('brain/brain-memory', {
    layer: 'brain',
    responsibility: 'Per-brain isolated 5-scope memory with permission checks, opt-in cross-brain sharing, integrity checks, and retention limits',
    exports: ['Forge.brain.memory'],
  });
})(typeof globalThis !== 'undefined' ? globalThis : window);
