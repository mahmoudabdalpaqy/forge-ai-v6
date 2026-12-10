// brain/factory-scan.js
// The two pure scans the Dynamic Brain Factory runs over anything it did not author: a brain definition, a
// template, a model's JSON output, a version patch, an imported file. They are here, apart from the seven-stage
// pipeline, because they are the part of the factory that has to be right for every input it touches, and a
// reader checking them should not have to hold 1,700 lines of creation flow in their head.
(function (root) {
  'use strict';

  const Forge = root.Forge;
  if (!Forge || !Forge.brain) {
    throw new Error('Forge brain foundation must be loaded before brain/factory-scan.js');
  }

  const UNSAFE_KEYS = (Forge.security && Forge.security.UNSAFE_KEYS) || new Set(['__proto__', 'constructor', 'prototype']);

  // Forbidden keys representing executable payloads or security/audit bypasses
  const FORBIDDEN_FACTORY_KEYS = new Set([
    'eval',
    'script',
    'rawCode',
    'codeBody',
    'execFn',
    'handler',
    'fn',
    'functionBody',
    'allowAutoGrant',
    'autoGrant',
    'autoApprove',
    'bypassAudit',
    'disableAudit',
    'skipAudit',
    'grantAllPermissions',
    'allowSecretsAccess',
    'bypassPermissions',
  ]);

  /** Walks a value and collects every unsafe or forbidden key, with the path that reaches it. */
  function scanForbiddenKeys(value, pathPrefix = 'root', findings = []) {
    if (typeof value === 'function') {
      findings.push({ field: pathPrefix, code: 'EXECUTABLE_CODE_FORBIDDEN', message: 'Executable functions are strictly forbidden.' });
      return findings;
    }
    if (!value || typeof value !== 'object') return findings;
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i++) scanForbiddenKeys(value[i], `${pathPrefix}[${i}]`, findings);
      return findings;
    }
    for (const key of Object.getOwnPropertyNames(value)) {
      if (UNSAFE_KEYS.has(key)) {
        findings.push({ field: `${pathPrefix}.${key}`, code: 'PROTOTYPE_POLLUTION_KEY', message: `Unsafe prototype key "${key}" rejected.` });
        continue;
      }
      if (FORBIDDEN_FACTORY_KEYS.has(key)) {
        findings.push({ field: `${pathPrefix}.${key}`, code: 'FORBIDDEN_EXECUTABLE_OR_BYPASS_KEY', message: `Forbidden key "${key}" rejected by security policy.` });
        continue;
      }
      scanForbiddenKeys(value[key], `${pathPrefix}.${key}`, findings);
    }
    return findings;
  }

  /** Catches the same prototype keys in raw text, before anything has been parsed into an object. */
  function scanRawJsonForUnsafeKeys(rawText) {
    const s = String(rawText || '');
    const match = s.match(/"(__proto__|constructor|prototype)"\s*:/i);
    if (match) {
      return { ok: false, key: match[1], message: `Raw JSON contains forbidden prototype pollution key "${match[1]}".` };
    }
    return { ok: true };
  }

  Forge.brain.factoryScan = {
    scanForbiddenKeys,
    scanRawJsonForUnsafeKeys,
    FORBIDDEN_FACTORY_KEYS,
  };

  Forge.modules.register('brain/factory-scan', {
    layer: 'brain',
    responsibility: 'Pure scans the brain factory runs over untrusted input: forbidden executable/prototype keys in a value, and prototype keys in raw JSON text',
    exports: ['Forge.brain.factoryScan'],
  });
})(typeof globalThis !== 'undefined' ? globalThis : window);
