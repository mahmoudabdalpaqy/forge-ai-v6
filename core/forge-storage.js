// core/forge-storage.js
// Unified storage helpers, security/sanitization primitives, memory-only API key vault, and safe DOM utilities.
(function (root) {
  'use strict';

  const Forge = root.Forge;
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
      if (_lastW[key] === str) return true;
      root.localStorage.setItem(key, str);
      _lastW[key] = str;
      return true;
    } catch (err) {
      Forge.errors.record(err, 'STORAGE_WRITE_ERROR', { key });
      return false;
    }
  }

  const storage = {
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
