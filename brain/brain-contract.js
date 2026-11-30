// brain/brain-contract.js
// Extensible Brain Contract schema, open type/capability registries, and strict validator.
(function (root) {
  'use strict';

  const Forge = root.Forge;
  if (!Forge) throw new Error('Forge core must be loaded before brain/brain-contract.js');

  const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;
  const ID_RE = /^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/i;

  const UNSAFE_KEYS = (Forge.security && Forge.security.UNSAFE_KEYS) || new Set(['__proto__', 'constructor', 'prototype']);

  // Open-ended brain type registry (no fixed limit on categories/languages/domains)
  const brainTypes = new Map([
    ['language', { id: 'language', label: 'Programming Language Specialist', extensible: true }],
    ['domain', { id: 'domain', label: 'Domain / Architecture / QA / Security Specialist', extensible: true }],
    ['engineering', { id: 'engineering', label: 'Cross-cutting Software Engineering Brain', extensible: true }],
    ['custom', { id: 'custom', label: 'Custom User/Plugin Brain', extensible: true }],
  ]);

  const KNOWN_RUNTIME_TARGETS = new Set([
    'browser-sandbox',
    'web-worker',
    'wasm',
    'local-process',
    'container',
    'external-runtime',
    'none',
  ]);

  const KNOWN_ISOLATION_LEVELS = new Set([
    'soft-sandbox',
    'worker',
    'process',
    'container',
  ]);

  const DEFAULT_KNOWN_PERMISSIONS = new Set([
    'project.read',
    'project.write',
    'project.create',
    'project.delete',
    'file.read',
    'file.write',
    'file.create',
    'file.delete',
    'terminal.execute',
    'package.install',
    'network.access',
    'model.invoke',
    'memory.read',
    'memory.write',
    'brain.communicate',
  ]);

  const CAPABILITY_TOOL_REQUIREMENTS = {
    'code.test': ['test-runner'],
    'code.debug': ['debugger'],
    'terminal.run': ['terminal'],
  };

  function getKnownPermissionsSet() {
    if (Forge.brain && Forge.brain.permissions && typeof Forge.brain.permissions.getCatalog === 'function') {
      return new Set(Forge.brain.permissions.getCatalog());
    }
    return DEFAULT_KNOWN_PERMISSIONS;
  }

  function registerBrainType(typeId, meta = {}) {
    const id = String(typeId || '').trim().toLowerCase();
    if (!id || !ID_RE.test(id) || UNSAFE_KEYS.has(id)) {
      throw new Forge.errors.ForgeError('INVALID_BRAIN_TYPE', 'Invalid brainType identifier: ' + typeId);
    }
    const entry = {
      id,
      label: String(meta.label || id),
      description: String(meta.description || ''),
      extensible: true,
      registeredAt: Date.now(),
    };
    brainTypes.set(id, entry);
    return Object.assign({}, entry);
  }

  function listBrainTypes() {
    return [...brainTypes.values()].map(v => Object.assign({}, v));
  }

  function isValidSemver(version) {
    return typeof version === 'string' && SEMVER_RE.test(version.trim());
  }

  function compareSemver(a, b) {
    const pa = String(a || '').split('-')[0].split('.').map(Number);
    const pb = String(b || '').split('-')[0].split('.').map(Number);
    for (let i = 0; i < 3; i++) {
      const da = pa[i] || 0;
      const db = pb[i] || 0;
      if (da !== db) return da > db ? 1 : -1;
    }
    return 0;
  }

  function scanObjectSafety(value, pathPrefix = 'root', findings = []) {
    if (typeof value === 'function') {
      findings.push({
        field: pathPrefix,
        code: 'EXECUTABLE_CODE_FORBIDDEN',
        message: 'Executable functions are forbidden inside brain contract definitions.',
      });
      return findings;
    }
    if (!value || typeof value !== 'object') return findings;
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i++) {
        scanObjectSafety(value[i], `${pathPrefix}[${i}]`, findings);
      }
      return findings;
    }
    for (const key of Object.getOwnPropertyNames(value)) {
      if (UNSAFE_KEYS.has(key)) {
        findings.push({
          field: `${pathPrefix}.${key}`,
          code: 'UNSAFE_KEY_FORBIDDEN',
          message: `Forbidden prototype/unsafe key "${key}" detected in contract.`,
        });
        continue;
      }
      scanObjectSafety(value[key], `${pathPrefix}.${key}`, findings);
    }
    return findings;
  }

  function safeCloneData(value) {
    if (value === null || value === undefined) return value;
    if (typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.map(item => safeCloneData(item));
    const out = {};
    for (const key of Object.keys(value)) {
      if (UNSAFE_KEYS.has(key)) continue;
      if (typeof value[key] === 'function' || typeof value[key] === 'undefined') continue;
      out[key] = safeCloneData(value[key]);
    }
    return out;
  }

  function isStringArray(arr) {
    return Array.isArray(arr) && arr.every(item => typeof item === 'string' && item.trim().length > 0);
  }

  function validateSchemaDescriptor(schema, fieldName, errors) {
    if (!schema || typeof schema !== 'object' || Array.isArray(schema)) {
      errors.push({
        field: fieldName,
        code: 'INVALID_SCHEMA',
        message: `${fieldName} must be a non-null schema object.`,
      });
      return;
    }
    if (typeof schema.type !== 'string' || !schema.type.trim()) {
      errors.push({
        field: `${fieldName}.type`,
        code: 'MISSING_SCHEMA_TYPE',
        message: `${fieldName}.type must be a non-empty type string (e.g. "object").`,
      });
    }
    if (schema.required !== undefined && !isStringArray(schema.required)) {
      errors.push({
        field: `${fieldName}.required`,
        code: 'INVALID_SCHEMA_REQUIRED',
        message: `${fieldName}.required must be an array of non-empty field names.`,
      });
    }
    if (schema.properties !== undefined && (!schema.properties || typeof schema.properties !== 'object' || Array.isArray(schema.properties))) {
      errors.push({
        field: `${fieldName}.properties`,
        code: 'INVALID_SCHEMA_PROPERTIES',
        message: `${fieldName}.properties must be an object map.`,
      });
    }
  }

  function validateBrainContract(def, options = {}) {
    const errors = [];
    const warnings = [];

    if (!def || typeof def !== 'object' || Array.isArray(def)) {
      errors.push({ field: 'contract', code: 'INVALID_CONTRACT_OBJECT', message: 'Brain definition must be a plain object.' });
      return { valid: false, errors, warnings, normalized: null };
    }

    // 1. Security scan: reject functions or __proto__/constructor/prototype pollution
    scanObjectSafety(def, 'contract', errors);

    // 2. Identity & versioning
    if (typeof def.brainId !== 'string' || !ID_RE.test(def.brainId.trim()) || def.brainId.length > 128 || UNSAFE_KEYS.has(def.brainId.trim())) {
      errors.push({ field: 'brainId', code: 'INVALID_BRAIN_ID', message: 'brainId must be an alphanumeric identifier (e.g. "lang.python" or "domain-security").' });
    }
    if (typeof def.name !== 'string' || !def.name.trim()) {
      errors.push({ field: 'name', code: 'MISSING_NAME', message: 'name must be a non-empty string.' });
    }
    if (typeof def.displayName !== 'string' || !def.displayName.trim()) {
      errors.push({ field: 'displayName', code: 'MISSING_DISPLAY_NAME', message: 'displayName must be a non-empty string.' });
    }
    if (typeof def.description !== 'string' || !def.description.trim()) {
      errors.push({ field: 'description', code: 'MISSING_DESCRIPTION', message: 'description must be a non-empty string.' });
    }
    if (!isValidSemver(def.version)) {
      errors.push({ field: 'version', code: 'INVALID_SEMVER', message: 'version must follow SemVer format (e.g. "1.0.0").' });
    }

    // 3. Open type & category
    const bType = typeof def.brainType === 'string' ? def.brainType.trim().toLowerCase() : '';
    if (!bType) {
      errors.push({ field: 'brainType', code: 'MISSING_BRAIN_TYPE', message: 'brainType is required.' });
    } else if (!brainTypes.has(bType) && !options.allowUnregisteredType) {
      errors.push({ field: 'brainType', code: 'UNKNOWN_BRAIN_TYPE', message: `Unregistered brainType "${def.brainType}". Register custom types via Forge.brain.contract.registerBrainType().` });
    }
    if (typeof def.category !== 'string' || !def.category.trim()) {
      errors.push({ field: 'category', code: 'MISSING_CATEGORY', message: 'category must be a non-empty string.' });
    }

    // 4. Open-ended arrays (languages, frameworks, domains, skills, capabilities, taskTypes)
    for (const arrField of ['supportedLanguages', 'frameworks', 'domains', 'skills', 'taskTypes']) {
      if (def[arrField] !== undefined && !isStringArray(def[arrField])) {
        errors.push({ field: arrField, code: 'INVALID_STRING_ARRAY', message: `${arrField} must be an array of non-empty strings.` });
      }
    }
    if (!isStringArray(def.capabilities) || def.capabilities.length === 0) {
      errors.push({ field: 'capabilities', code: 'MISSING_CAPABILITIES', message: 'capabilities must be a non-empty array of capability identifiers.' });
    }

    // 5. Model requirements (local-first aware)
    if (!def.modelRequirements || typeof def.modelRequirements !== 'object' || Array.isArray(def.modelRequirements)) {
      errors.push({ field: 'modelRequirements', code: 'MISSING_MODEL_REQUIREMENTS', message: 'modelRequirements must be an object.' });
    } else {
      const mr = def.modelRequirements;
      if (mr.minContextTokens !== undefined && (!Number.isFinite(Number(mr.minContextTokens)) || Number(mr.minContextTokens) < 0)) {
        errors.push({ field: 'modelRequirements.minContextTokens', code: 'INVALID_CONTEXT_LIMIT', message: 'minContextTokens must be a non-negative number.' });
      }
      if (mr.fallbackPolicy && !['none', 'local-only', 'cloud-with-consent'].includes(mr.fallbackPolicy)) {
        errors.push({ field: 'modelRequirements.fallbackPolicy', code: 'INVALID_FALLBACK_POLICY', message: 'fallbackPolicy must be "none", "local-only", or "cloud-with-consent".' });
      }
      if (mr.requiredCapabilities !== undefined && !isStringArray(mr.requiredCapabilities)) {
        errors.push({ field: 'modelRequirements.requiredCapabilities', code: 'INVALID_STRING_ARRAY', message: 'modelRequirements.requiredCapabilities must be a string array.' });
      }
    }

    // 6. Tool requirements & capability-tool alignment
    const declaredTools = new Set();
    if (!def.toolRequirements || typeof def.toolRequirements !== 'object' || Array.isArray(def.toolRequirements)) {
      errors.push({ field: 'toolRequirements', code: 'MISSING_TOOL_REQUIREMENTS', message: 'toolRequirements must be an object with required/optional tool lists.' });
    } else {
      if (def.toolRequirements.required !== undefined && !isStringArray(def.toolRequirements.required)) {
        errors.push({ field: 'toolRequirements.required', code: 'INVALID_TOOL_LIST', message: 'toolRequirements.required must be a string array.' });
      } else {
        for (const t of (def.toolRequirements.required || [])) declaredTools.add(t);
      }
      if (def.toolRequirements.optional !== undefined && !isStringArray(def.toolRequirements.optional)) {
        errors.push({ field: 'toolRequirements.optional', code: 'INVALID_TOOL_LIST', message: 'toolRequirements.optional must be a string array.' });
      } else {
        for (const t of (def.toolRequirements.optional || [])) declaredTools.add(t);
      }

      if (def.toolRequirements.capabilityToolMap && typeof def.toolRequirements.capabilityToolMap === 'object' && !Array.isArray(def.toolRequirements.capabilityToolMap)) {
        for (const [cap, reqTools] of Object.entries(def.toolRequirements.capabilityToolMap)) {
          if (!isStringArray(reqTools)) {
            errors.push({ field: `toolRequirements.capabilityToolMap.${cap}`, code: 'INVALID_TOOL_LIST', message: 'capabilityToolMap values must be string arrays.' });
            continue;
          }
          for (const t of reqTools) {
            if (!declaredTools.has(t)) {
              errors.push({
                field: 'toolRequirements',
                code: 'CAPABILITY_TOOL_MISMATCH',
                message: `Capability "${cap}" requires tool "${t}", which is missing from toolRequirements.required/optional.`,
              });
            }
          }
        }
      }
    }

    if (Array.isArray(def.capabilities) && def.toolRequirements && typeof def.toolRequirements === 'object') {
      for (const cap of def.capabilities) {
        const baselineTools = CAPABILITY_TOOL_REQUIREMENTS[cap];
        if (baselineTools) {
          for (const needed of baselineTools) {
            if (!declaredTools.has(needed)) {
              errors.push({
                field: 'toolRequirements',
                code: 'CAPABILITY_TOOL_MISMATCH',
                message: `Capability "${cap}" requires tool "${needed}" in toolRequirements.`,
              });
            }
          }
        }
      }
    }

    // 7. Runtime requirements
    if (!def.runtimeRequirements || typeof def.runtimeRequirements !== 'object' || Array.isArray(def.runtimeRequirements)) {
      errors.push({ field: 'runtimeRequirements', code: 'MISSING_RUNTIME_REQUIREMENTS', message: 'runtimeRequirements must be an object.' });
    } else {
      const rr = def.runtimeRequirements;
      if (typeof rr.target !== 'string' || !rr.target.trim()) {
        errors.push({ field: 'runtimeRequirements.target', code: 'MISSING_RUNTIME_TARGET', message: 'runtimeRequirements.target is required.' });
      } else if (!KNOWN_RUNTIME_TARGETS.has(rr.target) && !options.allowCustomRuntimeTarget) {
        errors.push({ field: 'runtimeRequirements.target', code: 'UNKNOWN_RUNTIME_TARGET', message: `Unsupported runtime target "${rr.target}".` });
      }
      if (rr.isolationLevel !== undefined && !KNOWN_ISOLATION_LEVELS.has(rr.isolationLevel)) {
        errors.push({ field: 'runtimeRequirements.isolationLevel', code: 'INVALID_ISOLATION_LEVEL', message: `Invalid isolationLevel "${rr.isolationLevel}".` });
      }
      if (rr.runtimes !== undefined && !isStringArray(rr.runtimes)) {
        errors.push({ field: 'runtimeRequirements.runtimes', code: 'INVALID_RUNTIMES_LIST', message: 'runtimeRequirements.runtimes must be a string array.' });
      }
    }

    // 8. Permission profile validation (reject unknown or unauthorized permissions)
    const knownPerms = getKnownPermissionsSet();
    if (!def.permissionProfile || typeof def.permissionProfile !== 'object' || Array.isArray(def.permissionProfile)) {
      errors.push({ field: 'permissionProfile', code: 'MISSING_PERMISSION_PROFILE', message: 'permissionProfile must be an object.' });
    } else {
      const pp = def.permissionProfile;
      if (!Array.isArray(pp.permissions)) {
        errors.push({ field: 'permissionProfile.permissions', code: 'INVALID_PERMISSIONS_LIST', message: 'permissionProfile.permissions must be an array.' });
      } else {
        for (const perm of pp.permissions) {
          if (typeof perm !== 'string' || !knownPerms.has(perm)) {
            errors.push({
              field: 'permissionProfile.permissions',
              code: 'UNKNOWN_OR_UNAUTHORIZED_PERMISSION',
              message: `Unknown or unauthorized permission "${String(perm)}" rejected by Brain Contract Validator.`,
            });
          }
        }
      }
      if (pp.pathScopes !== undefined && !isStringArray(pp.pathScopes)) {
        errors.push({ field: 'permissionProfile.pathScopes', code: 'INVALID_PATH_SCOPES', message: 'permissionProfile.pathScopes must be a string array.' });
      }
    }

    // 9. Memory profile
    if (def.memoryProfile !== undefined) {
      if (!def.memoryProfile || typeof def.memoryProfile !== 'object' || Array.isArray(def.memoryProfile)) {
        errors.push({ field: 'memoryProfile', code: 'INVALID_MEMORY_PROFILE', message: 'memoryProfile must be an object.' });
      } else if (def.memoryProfile.maxBytes !== undefined && (!Number.isFinite(Number(def.memoryProfile.maxBytes)) || Number(def.memoryProfile.maxBytes) <= 0)) {
        errors.push({ field: 'memoryProfile.maxBytes', code: 'INVALID_MEMORY_LIMIT', message: 'memoryProfile.maxBytes must be a positive number.' });
      }
    }

    // 10. Input & Output schemas
    validateSchemaDescriptor(def.inputSchema, 'inputSchema', errors);
    validateSchemaDescriptor(def.outputSchema, 'outputSchema', errors);

    // 11. Advisory checks (non-fatal warnings)
    if (Array.isArray(def.permissionProfile?.permissions) && def.permissionProfile.permissions.includes('terminal.execute')) {
      warnings.push({
        field: 'permissionProfile.permissions',
        code: 'PRIVILEGED_TERMINAL_REQUEST',
        message: 'Brain requests terminal.execute which remains blocked in browser-sandbox unless an authorized external runtime gate grants it.',
      });
    }

    const valid = errors.length === 0;
    return {
      valid,
      errors,
      warnings,
      normalized: valid ? normalizeBrainDefinition(def) : null,
    };
  }

  function normalizeBrainDefinition(def) {
    const clean = safeCloneData(def);
    return {
      brainId: String(clean.brainId).trim(),
      name: String(clean.name).trim(),
      displayName: String(clean.displayName).trim(),
      description: String(clean.description).trim(),
      version: String(clean.version).trim(),
      brainType: String(clean.brainType).trim().toLowerCase(),
      category: String(clean.category).trim(),
      supportedLanguages: Array.isArray(clean.supportedLanguages) ? [...new Set(clean.supportedLanguages.map(s => s.trim()))] : [],
      frameworks: Array.isArray(clean.frameworks) ? [...new Set(clean.frameworks.map(s => s.trim()))] : [],
      domains: Array.isArray(clean.domains) ? [...new Set(clean.domains.map(s => s.trim()))] : [],
      skills: Array.isArray(clean.skills) ? [...new Set(clean.skills.map(s => s.trim()))] : [],
      capabilities: [...new Set(clean.capabilities.map(s => s.trim()))],
      modelRequirements: Object.assign({
        preferLocal: true,
        allowCloud: false,
        minContextTokens: 4096,
        requiredCapabilities: ['chat'],
        preferredProviders: ['ollama', 'lmstudio'],
        fallbackPolicy: 'local-only',
      }, clean.modelRequirements || {}),
      toolRequirements: {
        required: Array.isArray(clean.toolRequirements?.required) ? [...new Set(clean.toolRequirements.required)] : [],
        optional: Array.isArray(clean.toolRequirements?.optional) ? [...new Set(clean.toolRequirements.optional)] : [],
        capabilityToolMap: safeCloneData(clean.toolRequirements?.capabilityToolMap || {}),
      },
      runtimeRequirements: Object.assign({
        isolationLevel: 'soft-sandbox',
        runtimes: [],
      }, clean.runtimeRequirements || {}),
      permissionProfile: Object.assign({
        permissions: [],
        pathScopes: [],
        requireConfirmationFor: ['project.delete', 'file.delete', 'external.publish'],
        crossBrainShare: false,
      }, clean.permissionProfile || {}),
      memoryProfile: Object.assign({
        enabled: true,
        scopes: ['identity', 'knowledge', 'workingContext', 'taskHistory', 'preferences'],
        maxEntriesPerScope: 50,
        maxBytes: 65536,
        retentionMs: 7 * 24 * 60 * 60 * 1000,
        allowCrossBrainSharing: false,
      }, clean.memoryProfile || {}),
      inputSchema: safeCloneData(clean.inputSchema),
      outputSchema: safeCloneData(clean.outputSchema),
      taskTypes: Array.isArray(clean.taskTypes) ? [...new Set(clean.taskTypes.map(s => s.trim()))] : [],
      qualityRequirements: safeCloneData(clean.qualityRequirements || {}),
      securityRequirements: safeCloneData(clean.securityRequirements || { defaultDeny: true, redactSecrets: true }),
      lifecycleConfiguration: Object.assign({
        initTimeoutMs: 5000,
        healthCheckIntervalMs: 30000,
        maxConcurrentTasks: 2,
        autoRecover: false,
      }, clean.lifecycleConfiguration || {}),
      metadata: safeCloneData(clean.metadata || {}),
    };
  }

  Forge.brain = Forge.brain || {};
  Forge.brain.contract = {
    isValidSemver,
    compareSemver,
    registerBrainType,
    listBrainTypes,
    validateBrainContract,
    normalizeBrainDefinition,
    safeCloneData,
    KNOWN_RUNTIME_TARGETS: [...KNOWN_RUNTIME_TARGETS],
    KNOWN_ISOLATION_LEVELS: [...KNOWN_ISOLATION_LEVELS],
  };

  Forge.modules.register('brain/brain-contract', {
    layer: 'brain',
    responsibility: 'Extensible Brain Contract schema, open type registry, and strict security/schema validator',
    exports: ['Forge.brain.contract'],
  });
})(typeof globalThis !== 'undefined' ? globalThis : window);
