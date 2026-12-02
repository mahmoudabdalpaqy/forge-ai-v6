// core/forge-storage.js
// Unified storage helpers, security/sanitization primitives, memory-only API key vault, and safe DOM utilities.
(function (root) {
  'use strict';

  const Forge = root.Forge;

  // The app restores its own copy of the project from IndexedDB when the browser's copy is empty, within a few milliseconds of
  // opening. The choice between that copy and the saved copy has to be made first, so the app waits on this gate. The persistence boot
  // opens it once the choice is made, and it opens by itself after 8 seconds, so a page whose persistence cannot start restores
  // exactly as it always did.
  if (!root.ForgeRestoreGate) {
    root.ForgeRestoreGate = new Promise(function (resolve) { root.ForgeOpenRestoreGate = function () { resolve(true); }; });
    root.setTimeout(function () { root.ForgeOpenRestoreGate(); }, 8000);
  }
  const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
  const _lastW = Object.create(null);

  // ---- Memory-only API Key Vault ----
  const _memKeys = new Map();
  let _epSeq = 0;

  function epKeyId(e) {
    if (!e || typeof e !== 'object') return '';
    if (!e._kid) e._kid = 'ep_' + (++_epSeq);
    return e._kid;
  }

  function getApiKey(e) {
    if (!e || typeof e !== 'object') return '';
    return _memKeys.get(epKeyId(e)) || '';
  }

  function setApiKey(e, val) {
    if (!e || typeof e !== 'object') return;
    const id = epKeyId(e);
    const v = String(val || '').trim();
    if (v) _memKeys.set(id, v);
    else _memKeys.delete(id);
    if ('key' in e) delete e.key;
    Forge.events.emit('vault:updated', { kind: e.kind, hasKey: Boolean(v) });
  }

  function clearApiKey(e) {
    if (!e || typeof e !== 'object') return;
    _memKeys.delete(epKeyId(e));
    if ('key' in e) delete e.key;
    Forge.events.emit('vault:updated', { kind: e.kind, hasKey: false });
  }

  function clearAllApiKeys() {
    _memKeys.clear();
    Forge.events.emit('vault:cleared', {});
  }

  function hasApiKey(e) {
    return Boolean(getApiKey(e));
  }

  function maskApiKey(k) {
    const s = String(k || '');
    if (!s) return '';
    if (s.length <= 8) return '••••';
    return s.slice(0, 4) + '••••' + s.slice(-4);
  }

  function redactSecrets(text) {
    let s = String(text ?? '');
    if (!s) return s;
    for (const k of _memKeys.values()) {
      if (!k || k.length < 4) continue;
      s = s.split(k).join('[REDACTED]');
      const enc = encodeURIComponent(k);
      if (enc !== k) s = s.split(enc).join('[REDACTED]');
    }
    s = s.replace(/([?&](?:key|api_key|token)=)[^&\s"'<>]+/gi, '$1[REDACTED]');
    s = s.replace(/(Bearer\s+)[A-Za-z0-9._\-]{6,}/gi, '$1[REDACTED]');
    s = s.replace(/(x-goog-api-key\s*:\s*)[^\s"'<>]+/gi, '$1[REDACTED]');
    s = s.replace(/\b(?:AIza[0-9A-Za-z\-_]{15,}|sk-(?:or-|proj-|ant-)?[0-9A-Za-z\-_]{12,}|gsk_[0-9A-Za-z\-_]{12,})\b/g, '[REDACTED]');
    return s;
  }

  // ---- Sanitization Helpers ----
  function escapeHtml(v) {
    return String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function isSafeHttpUrl(u) {
    try {
      const p = new URL(String(u || ''));
      return p.protocol === 'https:' || p.protocol === 'http:';
    } catch {
      return false;
    }
  }

  function sanitizeFilesMap(obj) {
    const out = {};
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return out;
    for (const k of Object.keys(obj)) {
      if (UNSAFE_KEYS.has(k)) continue;
      const path = String(k).trim().replace(/^\/+/, '');
      if (!path || UNSAFE_KEYS.has(path)) continue;
      if (typeof obj[k] === 'string') out[path] = obj[k];
    }
    return out;
  }

  function sanitizeHistList(arr) {
    if (!Array.isArray(arr)) return [];
    const out = [];
    for (const m of arr) {
      if (!m || typeof m !== 'object') continue;
      const role = m.role === 'user' ? 'user' : m.role === 'assistant' ? 'assistant' : '';
      if (!role || typeof m.content !== 'string') continue;
      out.push({ role, content: redactSecrets(m.content) });
    }
    return out;
  }

  function sanitizeProjectImport(j) {
    if (!j || typeof j !== 'object' || Array.isArray(j) || !j.files || typeof j.files !== 'object' || Array.isArray(j.files)) return null;
    return {
      files: sanitizeFilesMap(j.files),
      hist: sanitizeHistList(j.hist),
      mem: typeof j.mem === 'string' ? redactSecrets(j.mem) : '',
    };
  }

  function sanitizeEndpointForStorage(e) {
    if (!e || typeof e !== 'object') return null;
    const out = {};
    for (const k of Object.keys(e)) {
      if (UNSAFE_KEYS.has(k) || k === 'key' || k === '_kid') continue;
      const v = e[k];
      out[k] = typeof v === 'string' ? redactSecrets(v) : v;
    }
    return out;
  }

  function sanitizeCfgForStorage(c) {
    if (!c || typeof c !== 'object') return { eps: [] };
    const out = {};
    for (const k of Object.keys(c)) {
      if (UNSAFE_KEYS.has(k) || k === 'key' || k === 'keys') continue;
      if (k === 'eps' && Array.isArray(c.eps)) out.eps = c.eps.map(sanitizeEndpointForStorage).filter(Boolean);
      else out[k] = c[k];
    }
    if (!Array.isArray(out.eps)) out.eps = [];
    return out;
  }

  // ---- LocalStorage Wrapper ----
  // One place where a project key is written. Both writers go through it, so there is a single point a durable copy can hook, and a
  // single place where an unchanged value is skipped instead of paying for a multi-MB synchronous write.
  function writeRaw(key, str) {
    try {
      // Skipped only when raw really holds it: another tab or an outside edit may have changed the key since this page wrote it.
      if (_lastW[key] === str && root.localStorage.getItem(key) === str) return true;
      root.localStorage.setItem(key, str);
      _lastW[key] = str;
    } catch (err) {
      Forge.errors.record(err, 'STORAGE_WRITE_ERROR', { key });
      return false;
    }
    // Raw is written and the save has already succeeded. The durable copy catches up after that, off this path: it never delays a
    // save, never throws into it, and a slow or hung store costs nothing but the copy being behind.
    mirrorToStore(key, str);
    return true;
  }

  // The keys the import carries, plus the family that has no fixed name. A key outside these is not mirrored: the store is the
  // durable copy of the project, not a second copy of everything.
  const MIRRORED = ['forge.cfg', 'forge.files', 'forge.hist', 'forge.snaps', 'forge.mem', 'forge.brains.registry.checksums', 'forge.v6.planning'];
  const MIRRORED_PREFIXES = ['forge.brain.mem.'];
  const MARKER = 'forge.import.done';
  const MIRROR_TIMEOUT_MS = 1000;

  // The same checksum the import uses (packages/persistence/import-v5.js checksumOf), so a marker written by an import and a marker
  // refreshed by a save are comparing the same thing.
  function checksumOf(text) {
    let h1 = 0x811c9dc5;
    let h2 = 0x01000193;
    for (let i = 0; i < text.length; i += 1) {
      const c = text.charCodeAt(i) & 0xff;
      h1 ^= c; h1 = Math.imul(h1, 0x01000193) >>> 0;
      h2 = (h2 + c) >>> 0; h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
    }
    return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
  }

  // The length of the family prefix a key starts with, or 0 for a named key. A key that is only the prefix is not a member.
  function longestPrefixLen(key) {
    for (let i = 0; i < MIRRORED_PREFIXES.length; i += 1) if (String(key).indexOf(MIRRORED_PREFIXES[i]) === 0) return MIRRORED_PREFIXES[i].length;
    return 0;
  }
  function isMirrored(key) {
    if (MIRRORED.indexOf(key) >= 0) return true;
    for (let i = 0; i < MIRRORED_PREFIXES.length; i += 1) if (String(key).indexOf(MIRRORED_PREFIXES[i]) === 0) return true;
    return false;
  }

  function within(promise, ms, fallback) {
    let timer;
    const limit = new Promise((resolve) => { timer = root.setTimeout(() => resolve(fallback), ms); });
    return Promise.race([Promise.resolve(promise).catch(() => fallback), limit]).then((v) => { root.clearTimeout(timer); return v; }, (v) => { root.clearTimeout(timer); return v; });
  }

  // Keep the marker describing the project as it is now. Only a write that reached the store AND came back matching refreshes it, so a
  // marker that verifies always means the store holds what raw holds. The marker is read from the browser's copy, or, when that is
  // gone (a crash between an import's commit and its browser write leaves exactly that), from the store's own copy: the store marker
  // must follow the store, or every later save leaves it describing the import and the copy never verifies again. A marker that is
  // nowhere is not created here: only an import opens the door for the first time.
  // Each key has its own time. The project's time is forge.files' own, so a save of some other key moves that key's time and nothing else.
  function parseMarkerText(raw) {
    if (!raw) return null;
    let parsed;
    try { parsed = JSON.parse(raw); } catch (e) { return null; }
    if (!parsed || !Array.isArray(parsed.keys) || !parsed.checksums) return null;
    return parsed;
  }
  // A key the marker names that the store holds and raw does not is a LOSS, never a deletion: put it back into raw, from the store, whenever the store's
  // copy verifies against the marker's own checksum (so an unverified copy repairs nothing and nothing is ever removed anywhere).
  // Only while raw holds the project itself (forge.files); a project that is gone is the restore path, not this one.
  // The trade-off, stated here on purpose: a key a person genuinely wanted gone would come back. The app has no action that deletes
  // any key the marker names today, so that is theoretical. The day it gains one, that delete has to go through this same path (remove
  // the key from the store and the marker in the same step) and say so, or this repair will undo it.
  function rawHas(key) { try { return root.localStorage.getItem(key) !== null; } catch (e) { return true; } }
  function repairWorkKeys(marker) {
    const store = root.ForgeKeyStore;
    if (!store || store.available !== true || !marker || !Array.isArray(marker.keys) || !marker.checksums) return Promise.resolve([]);
    if (!rawHas('forge.files')) return Promise.resolve([]);
    // Every key the marker names, so the marker never names a key raw lacks and the copy is not called incomplete over a repairable loss.
    // forge.files is the project itself and is the one key that is not repaired here.
    const need = marker.keys.filter(function (k) { return k !== 'forge.files' && typeof marker.checksums[k] === 'string' && !rawHas(k); });
    if (!need.length) return Promise.resolve([]);
    return Promise.all(need.map(function (k) {
      return within(store.get(k), MIRROR_TIMEOUT_MS, null).then(function (v) { return typeof v === 'string' && checksumOf(v) === marker.checksums[k] ? [k, v] : null; }, function () { return null; });
    })).then(function (found) {
      const done = [];
      let at = typeof marker.at === 'number' ? marker.at : 0;
      for (let i = 0; i < found.length; i += 1) {
        const f = found[i];
        // Re-checked at the moment of writing: a key the person saved while the store was being read is theirs, and stays.
        if (!f || rawHas(f[0])) continue;
        try { root.localStorage.setItem(f[0], f[1]); done.push(f[0]); } catch (e) { Forge.errors.record(e, 'REPAIR_WRITE_ERROR', { key: f[0] }); continue; }
        const t = marker.times && marker.times[f[0]];
        if (typeof t === 'number' && t > at) at = t;
      }
      if (done.length && typeof storage.onRepaired === 'function') { try { storage.onRepaired({ keys: done, at: at || null }); } catch (e) { /* the notice is a courtesy */ } }
      return done;
    });
  }

  let markerChain = Promise.resolve();
  function refreshMarker(key, str) {
    markerChain = markerChain.then(function () { return refreshMarkerNow(key, str); }).catch(function (e) { Forge.errors.record(e, 'MARKER_MIRROR_ERROR', { key }); });
    return markerChain;
  }
  function refreshMarkerNow(key, str) {
    let raw = null;
    try { raw = root.localStorage.getItem(MARKER); } catch (e) { return null; }
    let parsed = parseMarkerText(raw);
    const store = root.ForgeKeyStore;
    const storeUp = !!(store && store.available === true);
    const fromStore = !parsed;
    const have = parsed ? Promise.resolve(parsed) : (storeUp ? within(store.get(MARKER), MIRROR_TIMEOUT_MS, null).then(parseMarkerText) : Promise.resolve(null));
    return have.then(function (p0) {
      let p = p0;
      let viaStore = fromStore;
      // The store's marker was read because the browser had none. If one has been put there while that read was out (the boot adopting
      // the store's marker), it is the newer word and this refresh builds on it, not on the old copy.
      if (viaStore) {
        let now = null;
        try { now = root.localStorage.getItem(MARKER); } catch (e) { now = null; }
        const fresh = parseMarkerText(now);
        if (fresh) { p = fresh; viaStore = false; }
      }
      if (!p) return;
      return repairWorkKeys(p).then(function () {
        // A key the carried set names exactly, or a member of a family the import already carries (a prefix plus a name), that the marker never
        // listed (the project gained it after the import) joins the marker on its next successful save, so the copy can catch up with it.
        // Never a key outside those, and never a key that is merely in raw: only a key being saved through the writer right now.
        if (p.keys.indexOf(key) < 0) { if (!isMirrored(key) || key.length <= longestPrefixLen(key)) return; p.keys.push(key); }
        const now = Date.now();
        const legacy = typeof p.at === 'number' ? p.at : 0;
        const times = p.times && typeof p.times === 'object' ? p.times : {};
        for (let i = 0; i < p.keys.length; i += 1) if (typeof times[p.keys[i]] !== 'number') times[p.keys[i]] = legacy;
        p.checksums[key] = checksumOf(str);
        times[key] = now;
        p.times = times;
        if (p.keys.indexOf('forge.files') >= 0) p.at = times['forge.files'];
        const text = JSON.stringify(p);
        try { root.localStorage.setItem(MARKER, text); } catch (e) { Forge.errors.record(e, 'MARKER_WRITE_ERROR', { key }); if (!viaStore) return; }
        // The marker's second home, so a lost browser copy can still be verified. Off the critical path like the key itself.
        if (storeUp) return within(store.set(MARKER, text), MIRROR_TIMEOUT_MS, false);
      });
    });
  }

  // Keys written before the store opened. The app writes some of its own state the moment it starts, before the store has answered;
  // without this those writes are never caught up and the copy stays behind until the next save of each key. Only the names are
  // kept: what is mirrored later is what raw holds then, never a value from the past.
  const pendingMirror = new Set();

  function mirrorToStore(key, str) {
    try {
      if (!isMirrored(key)) return;
      const store = root.ForgeKeyStore;
      if (!store) { pendingMirror.add(key); return; }
      if (store.available !== true) return;
      const written = within(store.set(key, str), MIRROR_TIMEOUT_MS, false);
      written.then(function (ok) {
        if (ok === false) return;
        return within(store.get(key), MIRROR_TIMEOUT_MS, null).then(function (back) {
          if (typeof back !== 'string' || back !== str) return;
          refreshMarker(key, str);
        });
      }).catch(function (err) { Forge.errors.record(err, 'STORE_MIRROR_ERROR', { key }); });
    } catch (err) {
      Forge.errors.record(err, 'STORE_MIRROR_ERROR', { key });
    }
  }

  const storage = {
    // The store has opened and the page has decided it is not restoring: bring the copy up to what raw holds now.
    flushPendingMirror() {
      const keys = Array.from(pendingMirror);
      pendingMirror.clear();
      for (let i = 0; i < keys.length; i += 1) {
        let now = null;
        try { now = root.localStorage.getItem(keys[i]); } catch (e) { now = null; }
        if (typeof now === 'string') mirrorToStore(keys[i], now);
      }
      return keys.length;
    },
    // A save that ran while the store was not there was never mirrored, and nothing will mirror it until the key is saved again. This puts
    // the named keys into the store from what raw holds now, once, when the boot decides it is safe to.
    // Called by the boot with the marker of the copy; see repairWorkKeys above. Resolves to the keys put back.
    repairWorkKeys(marker) { return repairWorkKeys(marker); },
        remirror(keys) {
      const done = [];
      for (let i = 0; i < keys.length; i += 1) {
        let now = null;
        try { now = root.localStorage.getItem(keys[i]); } catch (e) { now = null; }
        if (typeof now === 'string') { mirrorToStore(keys[i], now); done.push(keys[i]); }
      }
      return done;
    },
    // The store has just put the project back over what the app wrote on its own: those early writes are not work, and mirroring
    // them would overwrite the copy that was just restored from.
    dropPendingMirror() { pendingMirror.clear(); },
    readJson(key, fallback) {
      try {
        const raw = root.localStorage.getItem(key);
        if (raw == null) return fallback;
        const parsed = JSON.parse(raw);
        return parsed ?? fallback;
      } catch (err) {
        Forge.errors.record(err, 'STORAGE_READ_ERROR', { key });
        return fallback;
      }
    },
    writeJson(key, value) {
      let str;
      try { str = JSON.stringify(value); } catch (err) { Forge.errors.record(err, 'STORAGE_WRITE_ERROR', { key }); return false; }
      return writeRaw(key, str);
    },
    readText(key, fallback = '') {
      try {
        const v = root.localStorage.getItem(key);
        return v == null ? fallback : v;
      } catch (err) {
        Forge.errors.record(err, 'STORAGE_READ_ERROR', { key });
        return fallback;
      }
    },
    writeText(key, value) {
      return writeRaw(key, String(value ?? ''));
    },
  };

  // ---- Shared Safe DOM & Utility Helpers ----
  function qs(sel) {
    return root.document.querySelector(sel);
  }

  function qsa(sel) {
    return [...root.document.querySelectorAll(sel)];
  }

  function el(tag, props = {}, children = []) {
    const node = root.document.createElement(tag);
    if (props && typeof props === 'object') {
      for (const [k, v] of Object.entries(props)) {
        if (v === undefined || v === null) continue;
        if (k === 'className') node.className = String(v);
        else if (k === 'text') node.textContent = String(v);
        else if (k === 'style' && typeof v === 'string') node.style.cssText = v;
        else if (k === 'attrs' && typeof v === 'object') {
          for (const [ak, av] of Object.entries(v)) {
            if (av !== undefined && av !== null) node.setAttribute(ak, String(av));
          }
        } else if (k.startsWith('on') && typeof v === 'function') {
          node[k] = v;
        } else {
          node[k] = v;
        }
      }
    }
    const list = Array.isArray(children) ? children : [children];
    for (const child of list) {
      if (child === undefined || child === null) continue;
      if (typeof child === 'string') node.append(child);
      else node.appendChild(child);
    }
    return node;
  }

  function copyText(t) {
    try {
      if (root.navigator && root.navigator.clipboard && root.isSecureContext) {
        return root.navigator.clipboard.writeText(t);
      }
    } catch {}
    const a = root.document.createElement('textarea');
    a.value = t;
    root.document.body.appendChild(a);
    a.select();
    try {
      root.document.execCommand('copy');
    } catch {}
    a.remove();
    return Promise.resolve();
  }

  function downloadBlob(filename, content, mimeType = 'text/plain') {
    const blob = content instanceof root.Blob ? content : new root.Blob([content], { type: mimeType });
    const a = root.document.createElement('a');
    a.href = root.URL.createObjectURL(blob);
    a.download = String(filename || 'download.txt');
    a.click();
    return a.href;
  }

  Forge.security = {
    UNSAFE_KEYS,
    escapeHtml,
    isSafeHttpUrl,
    sanitizeFilesMap,
    sanitizeHistList,
    sanitizeProjectImport,
    sanitizeEndpointForStorage,
    sanitizeCfgForStorage,
    epKeyId,
    getApiKey,
    setApiKey,
    clearApiKey,
    clearAllApiKeys,
    hasApiKey,
    maskApiKey,
    redactSecrets,
  };
  Forge.storage = storage;
  Forge.dom = {
    $: qs,
    $$: qsa,
    el,
    copyText,
    downloadBlob,
  };

  Forge.modules.register('core/forge-storage', {
    layer: 'core',
    responsibility: 'Memory-only API key vault, sanitization, localStorage wrapper, safe DOM & download helpers',
    exports: ['Forge.security', 'Forge.storage', 'Forge.dom'],
  });
})(typeof globalThis !== 'undefined' ? globalThis : window);
