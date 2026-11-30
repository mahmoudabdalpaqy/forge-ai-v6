// brain/permission-guard.js
// Default-deny Permission Profiles, privilege escalation blocker, path confinement,
// OS execution authorization gate, destructive confirmation guard, audit log, and isolation boundary metadata.
(function (root) {
  'use strict';

  const Forge = root.Forge;
  if (!Forge) throw new Error('Forge core must be loaded before brain/permission-guard.js');

  const PERMISSIONS = Object.freeze({
    PROJECT_READ: 'project.read',
    PROJECT_WRITE: 'project.write',
    PROJECT_CREATE: 'project.create',
    PROJECT_DELETE: 'project.delete',
    FILE_READ: 'file.read',
    FILE_WRITE: 'file.write',
    FILE_CREATE: 'file.create',
    FILE_DELETE: 'file.delete',
    TERMINAL_EXECUTE: 'terminal.execute',
    PACKAGE_INSTALL: 'package.install',
    NETWORK_ACCESS: 'network.access',
    MODEL_INVOKE: 'model.invoke',
    MEMORY_READ: 'memory.read',
    MEMORY_WRITE: 'memory.write',
    BRAIN_COMMUNICATE: 'brain.communicate',
  });

  const PERMISSION_CATALOG = new Set(Object.values(PERMISSIONS));
  const SENSITIVE_DESTRUCTIVE_ACTIONS = new Set([
    PERMISSIONS.PROJECT_DELETE,
    PERMISSIONS.FILE_DELETE,
    'external.publish',
    'project.overwrite',
  ]);
  const OS_EXECUTION_PERMISSIONS = new Set([
    PERMISSIONS.TERMINAL_EXECUTE,
    PERMISSIONS.PACKAGE_INSTALL,
  ]);

  const MAX_AUDIT_LOG = 200;
  const auditLog = [];

  // Default-deny store: brainId -> { requested: Set, granted: Set, pathScopes: string[], policyMode: string }
  const profiles = new Map();
  let externalExecutionGate = null;

  function redact(val) {
    try {
      if (Forge.security && typeof Forge.security.redactSecrets === 'function') {
        return Forge.security.redactSecrets(String(val ?? ''));
      }
    } catch {}
    return String(val ?? '');
  }

  function recordAudit(entry) {
    const clean = {
      id: 'aud_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7),
      at: Date.now(),
      brainId: String(entry.brainId || ''),
      actor: String(entry.actor || 'system'),
      permission: String(entry.permission || ''),
      action: String(entry.action || 'check'),
      target: entry.target ? redact(entry.target).slice(0, 180) : '',
      decision: entry.decision === 'allow' ? 'allow' : 'deny',
      reason: entry.reason ? redact(entry.reason).slice(0, 220) : '',
    };
    auditLog.push(clean);
    if (auditLog.length > MAX_AUDIT_LOG) auditLog.shift();
    return Object.assign({}, clean);
  }

  function ensureProfile(brainId) {
    const id = String(brainId || '').trim();
    if (!id) throw new Forge.errors.ForgeError('INVALID_BRAIN_ID', 'brainId is required');
    if (!profiles.has(id)) {
      profiles.set(id, {
        requested: new Set(),
        granted: new Set(),
        pathScopes: [],
        requireConfirmation: true,
      });
    }
    return profiles.get(id);
  }

  // Register requested permissions WITHOUT granting them (Default-Deny)
  function registerRequestedProfile(brainId, permissionProfile = {}) {
    const prof = ensureProfile(brainId);
    prof.requested.clear();
    for (const p of (permissionProfile.permissions || [])) {
      if (PERMISSION_CATALOG.has(p)) prof.requested.add(p);
    }
    prof.pathScopes = Array.isArray(permissionProfile.pathScopes) ? permissionProfile.pathScopes.slice() : [];
    Forge.events.emit('brain:permission-requested', {
      brainId,
      requested: [...prof.requested],
      granted: [...prof.granted],
      defaultDeny: true,
    });
    recordAudit({
      brainId,
      actor: 'registry',
      permission: [...prof.requested].join(','),
      action: 'register-request',
      decision: 'allow',
      reason: 'Registered requested permissions with default-deny (zero implicit grants).',
    });
    return getProfileSnapshot(brainId);
  }

  // Only trusted host/user actor can grant permissions; self-escalation or cross-brain grant is ALWAYS denied
  function grantPermission(brainId, permission, opts = {}) {
    const callerBrainId = opts.callerBrainId ? String(opts.callerBrainId) : '';
    const actor = String(opts.actor || 'system');

    if (callerBrainId || actor === 'brain') {
      const reason = callerBrainId === brainId
        ? 'Privilege escalation denied: brain cannot modify its own permissions.'
        : 'Privilege escalation denied: brain cannot grant permissions to another brain.';
      const audit = recordAudit({
        brainId,
        actor: callerBrainId || 'brain',
        permission,
        action: 'grant',
        decision: 'deny',
        reason,
      });
      Forge.events.emit('brain:permission-denied', audit);
      return { ok: false, error: reason };
    }

    if (!PERMISSION_CATALOG.has(permission)) {
      const audit = recordAudit({
        brainId,
        actor,
        permission,
        action: 'grant',
        decision: 'deny',
        reason: 'Unknown permission rejected.',
      });
      Forge.events.emit('brain:permission-denied', audit);
      return { ok: false, error: 'Unknown permission: ' + permission };
    }

    const prof = ensureProfile(brainId);
    if (opts.requireRequested !== false && prof.requested.size > 0 && !prof.requested.has(permission) && !opts.override) {
      const reason = `Permission "${permission}" was not declared in brain contract permissionProfile.`;
      const audit = recordAudit({ brainId, actor, permission, action: 'grant', decision: 'deny', reason });
      Forge.events.emit('brain:permission-denied', audit);
      return { ok: false, error: reason };
    }

    prof.granted.add(permission);
    recordAudit({
      brainId,
      actor,
      permission,
      action: 'grant',
      decision: 'allow',
      reason: 'Explicit host/user permission grant.',
    });
    return { ok: true, granted: [...prof.granted] };
  }

  function grantPermissions(brainId, permissions = [], opts = {}) {
    const results = [];
    for (const p of permissions) {
      results.push(Object.assign({ permission: p }, grantPermission(brainId, p, opts)));
    }
    const allOk = results.every(r => r.ok);
    return { ok: allOk, results, granted: getGrantedPermissions(brainId) };
  }

  function revokePermission(brainId, permission, opts = {}) {
    if (opts.callerBrainId && opts.callerBrainId !== brainId) {
      const reason = 'Cross-brain permission tampering denied.';
      const audit = recordAudit({
        brainId,
        actor: opts.callerBrainId,
        permission,
        action: 'revoke',
        decision: 'deny',
        reason,
      });
      Forge.events.emit('brain:permission-denied', audit);
      return { ok: false, error: reason };
    }
    const prof = ensureProfile(brainId);
    prof.granted.delete(permission);
    recordAudit({
      brainId,
      actor: opts.actor || 'system',
      permission,
      action: 'revoke',
      decision: 'allow',
      reason: 'Permission revoked.',
    });
    return { ok: true, granted: [...prof.granted] };
  }

  function revokeAll(brainId, opts = {}) {
    if (opts.callerBrainId) {
      return { ok: false, error: 'Brain cannot invoke bulk permission override.' };
    }
    const prof = profiles.get(brainId);
    if (prof) prof.granted.clear();
    recordAudit({ brainId, actor: opts.actor || 'system', permission: '*', action: 'revoke-all', decision: 'allow', reason: 'All permissions revoked.' });
    return { ok: true };
  }

  function getGrantedPermissions(brainId) {
    const prof = profiles.get(brainId);
    return prof ? [...prof.granted] : [];
  }

  function getProfileSnapshot(brainId) {
    const prof = profiles.get(brainId);
    if (!prof) return { brainId, requested: [], granted: [], pathScopes: [], defaultDeny: true };
    return {
      brainId,
      requested: [...prof.requested],
      granted: [...prof.granted],
      pathScopes: prof.pathScopes.slice(),
      defaultDeny: true,
    };
  }

  function validateScopedPath(brainId, rawPath) {
    if (typeof rawPath !== 'string') {
      return { ok: false, reason: 'Path must be a string.' };
    }
    const raw = rawPath.trim();
    if (!raw || /[\u0000-\u001f\u007f]/.test(raw)) {
      return { ok: false, reason: 'Path contains invalid control characters or is empty.' };
    }
    // Reject absolute OS paths, Windows drive letters, UNC paths, file:// schemes, leading slashes or home escapes
    if (/^(?:[a-zA-Z]:[\\/]|\\\\|\/|~\/|file:)/i.test(raw)) {
      return { ok: false, reason: 'Path traversal / escaping project root is blocked: ' + raw };
    }
    const normalized = raw.replace(/\\/g, '/').replace(/\/{2,}/g, '/');
    const segments = normalized.split('/');
    for (const seg of segments) {
      if (!seg || seg === '.' || seg === '..' || Forge.security.UNSAFE_KEYS.has(seg)) {
        return { ok: false, reason: 'Unsafe or traversal path segment blocked: ' + seg };
      }
    }
    if (Forge.ide && Forge.ide.workspace && typeof Forge.ide.workspace.validatePath === 'function') {
      const wsChk = Forge.ide.workspace.validatePath(normalized);
      if (!wsChk.ok) return { ok: false, reason: wsChk.error };
    }
    const prof = profiles.get(brainId);
    if (prof && prof.pathScopes.length > 0) {
      const matched = prof.pathScopes.some(scope => {
        const cleanScope = String(scope).replace(/\/?\*\*?$/, '').replace(/^\/+|\/+$/g, '');
        if (!cleanScope) return true;
        return normalized === cleanScope || normalized.startsWith(cleanScope + '/');
      });
      if (!matched) {
        return { ok: false, reason: `Path "${normalized}" is outside authorized brain pathScopes.` };
      }
    }
    return { ok: true, path: normalized };
  }

  function setExternalExecutionGate(gateFn) {
    externalExecutionGate = typeof gateFn === 'function' ? gateFn : null;
  }

  function authorize(brainId, permission, context = {}) {
    const id = String(brainId || '').trim();
    const prof = profiles.get(id);

    // 1. Default-deny: must exist and have permission explicitly granted
    if (!prof || !prof.granted.has(permission)) {
      const reason = `Default-deny blocked "${permission}" for brain "${id}".`;
      const audit = recordAudit({
        brainId: id,
        actor: context.actor || id,
        permission,
        action: context.action || 'authorize',
        target: context.target || context.path || '',
        decision: 'deny',
        reason,
      });
      Forge.events.emit('brain:permission-denied', audit);
      return { ok: false, reason, audit };
    }

    // 2. Path confinement check for file/project path operations
    if (context.path !== undefined) {
      const pChk = validateScopedPath(id, context.path);
      if (!pChk.ok) {
        const audit = recordAudit({
          brainId: id,
          actor: context.actor || id,
          permission,
          action: 'path-check',
          target: context.path,
          decision: 'deny',
          reason: pChk.reason,
        });
        Forge.events.emit('brain:permission-denied', audit);
        return { ok: false, reason: pChk.reason, audit };
      }
    }

    // 3. Independent OS execution authorization layer
    if (OS_EXECUTION_PERMISSIONS.has(permission)) {
      if (!externalExecutionGate) {
        const reason = `OS execution "${permission}" blocked: no authorized independent runtime execution layer attached in browser sandbox.`;
        const audit = recordAudit({
          brainId: id,
          actor: context.actor || id,
          permission,
          action: 'os-exec-gate',
          target: context.command || '',
          decision: 'deny',
          reason,
        });
        Forge.events.emit('brain:permission-denied', audit);
        return { ok: false, reason, audit };
      }
      const gateResult = externalExecutionGate({ brainId: id, permission, context });
      if (!gateResult || !gateResult.ok) {
        const reason = (gateResult && gateResult.reason) || 'Independent execution gate denied command.';
        const audit = recordAudit({
          brainId: id,
          actor: context.actor || id,
          permission,
          action: 'os-exec-gate',
          target: context.command || '',
          decision: 'deny',
          reason,
        });
        Forge.events.emit('brain:permission-denied', audit);
        return { ok: false, reason, audit };
      }
    }

    // 4. Explicit user confirmation for destructive delete or external publish
    if (SENSITIVE_DESTRUCTIVE_ACTIONS.has(permission) || context.destructive || context.externalPublish) {
      const askConfirm = typeof context.confirmFn === 'function' ? context.confirmFn : root.confirm;
      const msg = context.confirmMessage || `Allow brain "${id}" to perform sensitive action "${permission}" on "${context.target || context.path || 'project'}"?`;
      const approved = typeof askConfirm === 'function' ? Boolean(askConfirm(msg)) : false;
      if (!approved) {
        const reason = `Sensitive action "${permission}" declined or unconfirmed by user.`;
        const audit = recordAudit({
          brainId: id,
          actor: 'user',
          permission,
          action: 'confirm',
          target: context.target || context.path || '',
          decision: 'deny',
          reason,
        });
        Forge.events.emit('brain:permission-denied', audit);
        return { ok: false, cancelled: true, reason, audit };
      }
    }

    const audit = recordAudit({
      brainId: id,
      actor: context.actor || id,
      permission,
      action: context.action || 'authorize',
      target: context.target || context.path || '',
      decision: 'allow',
      reason: 'Authorized under explicit permission profile.',
    });
    return { ok: true, audit };
  }

  // Honest isolation boundary descriptor + extensible adapter interface for Worker / Process / Container
  const isolationAdapters = new Map([
    ['soft-sandbox', {
      id: 'soft-sandbox',
      level: 'browser-in-process',
      osIsolated: false,
      description: 'Logical context & permission-facade isolation inside the browser JS runtime. Does NOT provide hardware/OS process isolation.',
      available: true,
    }],
  ]);

  function registerIsolationAdapter(adapter) {
    if (!adapter || typeof adapter.id !== 'string' || !adapter.id.trim()) {
      throw new Forge.errors.ForgeError('INVALID_ISOLATION_ADAPTER', 'Isolation adapter id is required.');
    }
    isolationAdapters.set(adapter.id.trim(), Object.assign({ available: false, osIsolated: false }, adapter));
    return isolationAdapters.get(adapter.id.trim());
  }

  function getIsolationBoundary(brainId, requestedLevel = 'soft-sandbox') {
    const adapter = isolationAdapters.get(requestedLevel) || isolationAdapters.get('soft-sandbox');
    return Object.assign({ brainId: brainId || null }, adapter);
  }

  function removeProfile(brainId) {
    profiles.delete(brainId);
  }

  Forge.brain = Forge.brain || {};
  Forge.brain.permissions = {
    PERMISSIONS,
    getCatalog: () => [...PERMISSION_CATALOG],
    registerRequestedProfile,
    grantPermission,
    grantPermissions,
    revokePermission,
    revokeAll,
    getGrantedPermissions,
    getProfileSnapshot,
    validateScopedPath,
    authorize,
    setExternalExecutionGate,
    registerIsolationAdapter,
    getIsolationBoundary,
    removeProfile,
  };
  Forge.brain.audit = {
    record: entry => recordAudit(entry || {}),
    getLog: (filter = {}) => auditLog.filter(e => {
      if (filter.brainId && e.brainId !== filter.brainId) return false;
      if (filter.decision && e.decision !== filter.decision) return false;
      if (filter.permission && e.permission !== filter.permission) return false;
      return true;
    }).map(e => Object.assign({}, e)),
    clearLog: () => { auditLog.length = 0; },
  };

  Forge.modules.register('brain/permission-guard', {
    layer: 'brain',
    responsibility: 'Default-deny Permission Profiles, privilege escalation blocker, path confinement, OS execution gate, audit log, and isolation boundary descriptor',
    exports: ['Forge.brain.permissions', 'Forge.brain.audit'],
  });
})(typeof globalThis !== 'undefined' ? globalThis : window);
