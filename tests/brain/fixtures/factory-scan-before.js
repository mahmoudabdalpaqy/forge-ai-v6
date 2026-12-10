// The security scans exactly as they stood inside brain/brain-factory.js before they were moved to
// brain/factory-scan.js. Copied verbatim from that file, so the equivalence test compares the new module
// against the code it replaced rather than against a paraphrase of it.
export function install(Forge) {
  const UNSAFE_KEYS = (Forge.security && Forge.security.UNSAFE_KEYS) || new Set(['__proto__', 'constructor', 'prototype']);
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

  function scanRawJsonForUnsafeKeys(rawText) {
    const s = String(rawText || '');
    const match = s.match(/"(__proto__|constructor|prototype)"\s*:/i);
    if (match) {
      return { ok: false, key: match[1], message: `Raw JSON contains forbidden prototype pollution key "${match[1]}".` };
    }
    return { ok: true };
  }


  Forge.beforeScan = { scanForbiddenKeys, scanRawJsonForUnsafeKeys, FORBIDDEN_FACTORY_KEYS };
}
