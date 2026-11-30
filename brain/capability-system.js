// brain/capability-system.js
// Extensible Capability System distinguishing Declared vs Verified vs Available capabilities,
// verifying tool, permission, runtime, and model prerequisites dynamically.
(function (root) {
  'use strict';

  const Forge = root.Forge;
  if (!Forge) throw new Error('Forge core must be loaded before brain/capability-system.js');

  const capabilities = new Map();

  const BUILTIN_CAPABILITIES = [
    { id: 'code.generate', label: 'Code Generation', requiredPermissions: ['model.invoke'], requiredTools: [], defaultAvailable: true },
    { id: 'code.analyze', label: 'Static & Semantic Analysis', requiredPermissions: ['file.read'], requiredTools: ['ast-or-linter'], defaultAvailable: true },
    { id: 'code.review', label: 'Code Review', requiredPermissions: ['file.read', 'model.invoke'], requiredTools: [], defaultAvailable: true },
    { id: 'code.refactor', label: 'Code Refactoring', requiredPermissions: ['file.read', 'file.write'], requiredTools: [], defaultAvailable: true },
    { id: 'code.explain', label: 'Code Explanation', requiredPermissions: ['file.read', 'model.invoke'], requiredTools: [], defaultAvailable: true },
    { id: 'code.test', label: 'Automated Test Authoring & Execution', requiredPermissions: ['file.read'], requiredTools: ['test-runner'], defaultAvailable: true },
    { id: 'code.debug', label: 'Debugging & Root Cause Analysis', requiredPermissions: ['file.read'], requiredTools: ['debugger'], defaultAvailable: true },
    { id: 'architecture.design', label: 'Software Architecture Design', requiredPermissions: ['model.invoke'], requiredTools: [], defaultAvailable: true },
    { id: 'security.audit', label: 'Application Security Audit', requiredPermissions: ['file.read'], requiredTools: [], defaultAvailable: true },
    { id: 'documentation.write', label: 'Technical Documentation', requiredPermissions: ['file.read'], requiredTools: [], defaultAvailable: true },
    { id: 'database.design', label: 'Database & Schema Design', requiredPermissions: ['model.invoke'], requiredTools: [], defaultAvailable: true },
    { id: 'performance.analyze', label: 'Performance Profiling & Analysis', requiredPermissions: ['file.read'], requiredTools: [], defaultAvailable: true },
  ];

  // Runtime/tool probes registry so Phase 4+ or external bridges can advertise live tool availability
  const toolAvailability = new Map([
    ['ide-workspace', true],
    ['static-diagnostics', true],
    ['ast-or-linter', true],
  ]);

  function registerCapability(def) {
    if (!def || typeof def.id !== 'string' || !def.id.trim()) {
      throw new Forge.errors.ForgeError('INVALID_CAPABILITY', 'Capability id is required.');
    }
    const id = def.id.trim();
    const entry = {
      id,
      label: String(def.label || id),
      requiredPermissions: Array.isArray(def.requiredPermissions) ? def.requiredPermissions.slice() : [],
      requiredTools: Array.isArray(def.requiredTools) ? def.requiredTools.slice() : [],
      extensible: true,
      registeredAt: Date.now(),
    };
    capabilities.set(id, entry);
    return Object.assign({}, entry);
  }

  for (const c of BUILTIN_CAPABILITIES) registerCapability(c);

  function setToolAvailable(toolName, available) {
    const t = String(toolName || '').trim();
    if (!t) return;
    toolAvailability.set(t, Boolean(available));
  }

  function isToolAvailable(toolName) {
    return toolAvailability.get(String(toolName || '').trim()) === true;
  }

  function listTools() {
    return Object.fromEntries(toolAvailability.entries());
  }

  function inspectBrainCapabilities(brainId, version) {
    const view = Forge.brain.registry.get(brainId, version);
    if (!view) {
      return {
        brainId,
        declared: [],
        verified: [],
        available: [],
        details: [],
      };
    }

    const def = view.definition;
    const declared = def.capabilities.slice();
    const declaredTools = new Set([
      ...(def.toolRequirements?.required || []),
      ...(def.toolRequirements?.optional || []),
    ]);
    const capToolMap = def.toolRequirements?.capabilityToolMap || {};
    const granted = new Set(
      Forge.brain.permissions ? Forge.brain.permissions.getGrantedPermissions(brainId) : []
    );
    const requested = new Set(def.permissionProfile?.permissions || []);

    const lifecycleStatus = Forge.brain.manager && typeof Forge.brain.manager.getStatus === 'function'
      ? Forge.brain.manager.getStatus(brainId)
      : null;
    const runtimeOk = !lifecycleStatus || (lifecycleStatus.runtimeAvailable !== false && lifecycleStatus.state !== 'failed' && lifecycleStatus.state !== 'disposed' && lifecycleStatus.state !== 'disabled');
    const modelOk = !lifecycleStatus || lifecycleStatus.modelAvailable !== false;

    const verified = [];
    const available = [];
    const details = [];

    for (const capId of declared) {
      const capMeta = capabilities.get(capId);
      const neededTools = [
        ...(capMeta ? capMeta.requiredTools : []),
        ...(Array.isArray(capToolMap[capId]) ? capToolMap[capId] : []),
      ];
      const uniqueTools = [...new Set(neededTools)];
      const missingDeclaredTools = uniqueTools.filter(t => !declaredTools.has(t));

      const neededPerms = capMeta ? capMeta.requiredPermissions : [];
      const missingRequestedPerms = neededPerms.filter(p => !requested.has(p));

      const isVerified = Boolean(view.validated) && missingDeclaredTools.length === 0 && missingRequestedPerms.length === 0;
      if (isVerified) verified.push(capId);

      // Available requires: verified + brain not disabled + required permissions ACTUALLY GRANTED + required tools LIVE + runtime/model OK
      const missingGrantedPerms = neededPerms.filter(p => !granted.has(p));
      const unavailableTools = uniqueTools.filter(t => !isToolAvailable(t));
      const needsModel = neededPerms.includes('model.invoke');
      const isReadyLifecycle = Boolean(lifecycleStatus && (lifecycleStatus.state === 'ready' || lifecycleStatus.state === 'busy'));

      const unavailableReasons = [];
      if (!isVerified) {
        if (missingDeclaredTools.length) unavailableReasons.push('missing-contract-tools:' + missingDeclaredTools.join(','));
        if (missingRequestedPerms.length) unavailableReasons.push('missing-contract-permissions:' + missingRequestedPerms.join(','));
      }
      if (view.disabled) unavailableReasons.push('brain-disabled');
      if (!isReadyLifecycle) unavailableReasons.push('lifecycle-not-ready:' + (lifecycleStatus ? lifecycleStatus.state : 'uninitialized'));
      if (missingGrantedPerms.length) unavailableReasons.push('permissions-not-granted:' + missingGrantedPerms.join(','));
      if (unavailableTools.length) unavailableReasons.push('tools-unavailable:' + unavailableTools.join(','));
      if (!runtimeOk) unavailableReasons.push('runtime-unavailable');
      if (needsModel && !modelOk) unavailableReasons.push('model-unavailable');

      const isAvailable = isVerified && unavailableReasons.length === 0;
      if (isAvailable) available.push(capId);

      details.push({
        capabilityId: capId,
        knownInCatalog: Boolean(capMeta),
        declared: true,
        verified: isVerified,
        available: isAvailable,
        requiredTools: uniqueTools,
        requiredPermissions: neededPerms,
        unavailableReasons,
      });
    }

    return {
      brainId,
      version: view.version,
      declared,
      verified,
      available,
      details,
    };
  }

  function discover(capabilityId, filters = {}) {
    const matches = Forge.brain.registry.search(Object.assign({}, filters, { capability: capabilityId }));
    return matches.map(view => {
      const capReport = inspectBrainCapabilities(view.brainId, view.version);
      return {
        brainId: view.brainId,
        version: view.version,
        displayName: view.definition.displayName,
        brainType: view.definition.brainType,
        languages: view.definition.supportedLanguages.slice(),
        capabilityDeclared: capReport.declared.includes(capabilityId),
        capabilityVerified: capReport.verified.includes(capabilityId),
        capabilityAvailable: capReport.available.includes(capabilityId),
        detail: capReport.details.find(d => d.capabilityId === capabilityId) || null,
      };
    });
  }

  // Open-ended metadata catalog (languages, frameworks, domains, skills) — never closed, never grants permissions
  const METADATA_STORAGE_KEY = 'forge.brain.metadata';
  const METADATA_KINDS = ['languages', 'frameworks', 'domains', 'skills'];
  const metadataCatalog = {
    languages: new Map(),
    frameworks: new Map(),
    domains: new Map(),
    skills: new Map(),
  };

  function persistMetadataCatalog() {
    if (!Forge.storage || typeof Forge.storage.writeJson !== 'function') return;
    const out = {};
    for (const k of METADATA_KINDS) {
      out[k] = [...metadataCatalog[k].values()];
    }
    Forge.storage.writeJson(METADATA_STORAGE_KEY, out);
  }

  function restoreMetadataCatalog() {
    if (!Forge.storage || typeof Forge.storage.readJson !== 'function') return;
    const saved = Forge.storage.readJson(METADATA_STORAGE_KEY, null);
    if (!saved || typeof saved !== 'object') return;
    for (const k of METADATA_KINDS) {
      if (!Array.isArray(saved[k])) continue;
      for (const item of saved[k]) {
        if (item && typeof item.id === 'string' && item.id.trim()) {
          metadataCatalog[k].set(item.id.trim().toLowerCase(), Object.assign({}, item));
        }
      }
    }
  }
  restoreMetadataCatalog();

  function registerMetadata(kind, entry, opts = {}) {
    const k = String(kind || '').trim().toLowerCase();
    if (!METADATA_KINDS.includes(k)) {
      throw new Forge.errors.ForgeError('INVALID_METADATA_KIND', `Metadata kind must be one of: ${METADATA_KINDS.join(', ')}`);
    }
    const rawId = typeof entry === 'string' ? entry : entry && entry.id;
    const id = String(rawId || '').trim().toLowerCase();
    if (!id || (Forge.security && Forge.security.UNSAFE_KEYS && Forge.security.UNSAFE_KEYS.has(id))) {
      throw new Forge.errors.ForgeError('INVALID_METADATA_ID', 'Metadata id must be a valid non-empty string.');
    }
    const record = {
      id,
      label: typeof entry === 'object' && entry.label ? String(entry.label).trim() : String(rawId).trim(),
      description: typeof entry === 'object' && entry.description ? String(entry.description).trim() : '',
      extensible: true,
      registeredAt: Date.now(),
    };
    metadataCatalog[k].set(id, record);
    if (!opts.skipPersist) persistMetadataCatalog();
    Forge.events.emit('brain:metadata-registered', { kind: k, id });
    return Object.assign({}, record);
  }

  function listMetadata(kind) {
    if (kind) {
      const k = String(kind).trim().toLowerCase();
      if (!METADATA_KINDS.includes(k)) return [];
      return [...metadataCatalog[k].values()].map(v => Object.assign({}, v));
    }
    const all = {};
    for (const k of METADATA_KINDS) {
      all[k] = [...metadataCatalog[k].values()].map(v => Object.assign({}, v));
    }
    return all;
  }

  Forge.brain = Forge.brain || {};
  Forge.brain.capabilities = {
    registerCapability,
    getCapability: id => capabilities.get(id) || null,
    listCapabilities: () => [...capabilities.values()].map(c => Object.assign({}, c)),
    setToolAvailable,
    isToolAvailable,
    listTools,
    inspectBrainCapabilities,
    discover,
    registerMetadata,
    listMetadata,
    METADATA_KINDS: METADATA_KINDS.slice(),
  };

  Forge.modules.register('brain/capability-system', {
    layer: 'brain',
    responsibility: 'Extensible capability & open metadata catalog separating Declared vs Verified vs Available capability readiness',
    exports: ['Forge.brain.capabilities'],
  });
})(typeof globalThis !== 'undefined' ? globalThis : window);

