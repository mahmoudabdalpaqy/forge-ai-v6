// brain/brain-registry.js
// Dynamic Brain Registry: contract-enforced registration, multi-versioning, search by capability/language/domain/skill/runtime,
// soft-disable without delete, safe persistence & corruption recovery via Forge.storage, zero implicit trust/execution.
(function (root) {
  'use strict';

  const Forge = root.Forge;
  if (!Forge) throw new Error('Forge core must be loaded before brain/brain-registry.js');

  const STORAGE_KEY = 'forge.brains.registry';
  const UNSAFE_KEYS = (Forge.security && Forge.security.UNSAFE_KEYS) || new Set(['__proto__', 'constructor', 'prototype']);

  // brainId -> { latestVersion, pinnedVersion, disabled, disabledReason, versions: Map<version, entry> }
  const records = new Map();

  function cloneSafe(obj) {
    return Forge.brain.contract.safeCloneData(obj);
  }

  function resolveVersionKey(rec, version) {
    if (!rec) return null;
    if (version && rec.versions.has(version)) return version;
    if (version) return null;
    if (rec.pinnedVersion && rec.versions.has(rec.pinnedVersion)) return rec.pinnedVersion;
    const versions = [...rec.versions.keys()].sort(Forge.brain.contract.compareSemver);
    return versions.length ? versions[versions.length - 1] : null;
  }

  function toPublicView(rec, verEntry) {
    return {
      definition: cloneSafe(verEntry.definition),
      brainId: rec.brainId,
      version: verEntry.version,
      validated: verEntry.validated,
      disabled: rec.disabled,
      disabledReason: rec.disabledReason || null,
      registeredAt: verEntry.registeredAt,
      latestVersion: rec.latestVersion,
      pinnedVersion: rec.pinnedVersion || null,
      availableVersions: [...rec.versions.keys()].sort(Forge.brain.contract.compareSemver),
    };
  }

  function persistRegistry() {
    const serialized = {
      schemaVersion: 1,
      savedAt: Date.now(),
      brains: [],
    };
    for (const rec of records.values()) {
      serialized.brains.push({
        brainId: rec.brainId,
        disabled: Boolean(rec.disabled),
        disabledReason: rec.disabledReason || null,
        pinnedVersion: rec.pinnedVersion || null,
        versions: [...rec.versions.values()].map(v => ({
          version: v.version,
          registeredAt: v.registeredAt,
          definition: cloneSafe(v.definition),
        })),
      });
    }
    return Forge.storage.writeJson(STORAGE_KEY, serialized);
  }

  function register(definition, options = {}) {
    // Validate strictly (never executes any code or grants permissions)
    const validation = Forge.brain.contract.validateBrainContract(definition, options);
    if (!validation.valid) {
      const msg = validation.errors.map(e => `${e.field}: ${e.message}`).join('; ');
      throw new Forge.errors.ForgeError('INVALID_BRAIN_CONTRACT', 'Brain contract validation failed: ' + msg, {
        context: { errors: validation.errors },
      });
    }

    const norm = validation.normalized;
    const id = norm.brainId;
    const ver = norm.version;

    let rec = records.get(id);
    if (rec && rec.versions.has(ver)) {
      if (!options.allowOverwrite) {
        throw new Forge.errors.ForgeError(
          'DUPLICATE_BRAIN_VERSION',
          `Brain "${id}" version "${ver}" is already registered.`,
          { context: { brainId: id, version: ver } }
        );
      }
      if (Forge.brain.manager && typeof Forge.brain.manager.getStatus === 'function') {
        try {
          const st = Forge.brain.manager.getStatus(id);
          if (st && st.activeTasks > 0) {
            throw new Forge.errors.ForgeError(
              'BRAIN_VERSION_IN_USE',
              `Cannot overwrite "${id}" version "${ver}" while ${st.activeTasks} task(s) are running.`
            );
          }
        } catch (err) {
          if (err && err.code === 'BRAIN_VERSION_IN_USE') throw err;
        }
      }
    }

    if (!rec) {
      rec = {
        brainId: id,
        latestVersion: ver,
        pinnedVersion: options.pinVersion ? ver : null,
        disabled: Boolean(options.disabled),
        disabledReason: options.disabled ? (options.disabledReason || 'registered-disabled') : null,
        versions: new Map(),
      };
      records.set(id, rec);
    }

    const verEntry = {
      version: ver,
      definition: norm,
      validated: true,
      validationWarnings: validation.warnings.slice(),
      registeredAt: Number(options.registeredAt) || Date.now(),
    };
    rec.versions.set(ver, verEntry);

    const sorted = [...rec.versions.keys()].sort(Forge.brain.contract.compareSemver);
    rec.latestVersion = sorted[sorted.length - 1];
    if (options.pinVersion) rec.pinnedVersion = ver;

    // Default-deny permission registration & isolated memory setup (zero implicit grants)
    if (Forge.brain.permissions) {
      Forge.brain.permissions.registerRequestedProfile(id, norm.permissionProfile);
    }
    if (Forge.brain.memory) {
      Forge.brain.memory.configureBrainMemory(id, norm.memoryProfile);
    }

    if (!options.skipPersist) persistRegistry();

    Forge.events.emit('brain:validated', { brainId: id, version: ver, valid: true, warnings: verEntry.validationWarnings });
    Forge.events.emit('brain:registered', { brainId: id, version: ver, brainType: norm.brainType, capabilities: norm.capabilities.slice() });

    return toPublicView(rec, verEntry);
  }

  function unregister(brainId, version) {
    const id = String(brainId || '').trim();
    const rec = records.get(id);
    if (!rec) return { ok: false, error: 'Brain not found: ' + id };

    if (version) {
      if (!rec.versions.has(version)) return { ok: false, error: `Version "${version}" not found for "${id}".` };
      rec.versions.delete(version);
      if (rec.pinnedVersion === version) rec.pinnedVersion = null;
      if (rec.versions.size === 0) {
        records.delete(id);
        if (Forge.brain.permissions) Forge.brain.permissions.removeProfile(id);
      } else {
        const sorted = [...rec.versions.keys()].sort(Forge.brain.contract.compareSemver);
        rec.latestVersion = sorted[sorted.length - 1];
      }
    } else {
      records.delete(id);
      if (Forge.brain.permissions) Forge.brain.permissions.removeProfile(id);
    }

    persistRegistry();
    return { ok: true, brainId: id, version: version || '*' };
  }

  function get(brainId, version) {
    const rec = records.get(String(brainId || '').trim());
    if (!rec) return null;
    const vKey = resolveVersionKey(rec, version);
    if (!vKey) return null;
    return toPublicView(rec, rec.versions.get(vKey));
  }

  function getVersions(brainId) {
    const rec = records.get(String(brainId || '').trim());
    if (!rec) return [];
    return [...rec.versions.keys()].sort(Forge.brain.contract.compareSemver);
  }

  function list(filter = {}) {
    const out = [];
    const includeDisabled = filter.includeDisabled !== false;
    for (const rec of records.values()) {
      if (!includeDisabled && rec.disabled) continue;
      const vKey = resolveVersionKey(rec, filter.version);
      if (!vKey) continue;
      const view = toPublicView(rec, rec.versions.get(vKey));
      if (filter.brainType && view.definition.brainType !== String(filter.brainType).toLowerCase()) continue;
      if (filter.category && view.definition.category !== filter.category) continue;
      out.push(view);
    }
    return out;
  }

  function matchTerm(listArr, query) {
    const q = String(query || '').trim().toLowerCase();
    if (!q || !Array.isArray(listArr)) return false;
    return listArr.some(item => String(item).toLowerCase() === q);
  }

  function search(criteria = {}) {
    const includeDisabled = Boolean(criteria.includeDisabled);
    return list({ includeDisabled, brainType: criteria.brainType, category: criteria.category }).filter(item => {
      const d = item.definition;
      if (criteria.capability && !matchTerm(d.capabilities, criteria.capability)) return false;
      if (criteria.language && !matchTerm(d.supportedLanguages, criteria.language)) return false;
      if (criteria.domain && !matchTerm(d.domains, criteria.domain)) return false;
      if (criteria.skill && !matchTerm(d.skills, criteria.skill)) return false;
      if (criteria.runtime) {
        const targetMatch = String(d.runtimeRequirements?.target || '').toLowerCase() === String(criteria.runtime).toLowerCase();
        const listMatch = matchTerm(d.runtimeRequirements?.runtimes || [], criteria.runtime);
        if (!targetMatch && !listMatch) return false;
      }
      return true;
    });
  }

  function disableDefinition(brainId, reason = 'disabled-by-admin') {
    const rec = records.get(String(brainId || '').trim());
    if (!rec) return { ok: false, error: 'Brain not found: ' + brainId };
    rec.disabled = true;
    rec.disabledReason = String(reason || 'disabled');
    persistRegistry();
    Forge.events.emit('brain:disabled', { brainId: rec.brainId, reason: rec.disabledReason });
    return { ok: true, brainId: rec.brainId, disabled: true };
  }

  function enableDefinition(brainId) {
    const rec = records.get(String(brainId || '').trim());
    if (!rec) return { ok: false, error: 'Brain not found: ' + brainId };
    rec.disabled = false;
    rec.disabledReason = null;
    persistRegistry();
    return { ok: true, brainId: rec.brainId, disabled: false };
  }

  function pinVersion(brainId, version) {
    const rec = records.get(String(brainId || '').trim());
    if (!rec) return { ok: false, error: 'Brain not found: ' + brainId };
    if (version === null || version === '' || version === 'latest') {
      rec.pinnedVersion = null;
      persistRegistry();
      Forge.events.emit('brain:version-pinned', { brainId: rec.brainId, pinnedVersion: null, activeVersion: rec.latestVersion });
      return { ok: true, brainId: rec.brainId, pinnedVersion: null, activeVersion: rec.latestVersion };
    }
    const ver = String(version).trim();
    if (!rec.versions.has(ver)) {
      return { ok: false, error: `Version "${ver}" is not registered for "${rec.brainId}".` };
    }
    rec.pinnedVersion = ver;
    persistRegistry();
    Forge.events.emit('brain:version-pinned', { brainId: rec.brainId, pinnedVersion: ver, activeVersion: ver });
    return { ok: true, brainId: rec.brainId, pinnedVersion: ver, activeVersion: ver };
  }

  function restoreFromStorage() {
    records.clear();
    const raw = Forge.storage.readJson(STORAGE_KEY, null);
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.brains)) {
      return { loaded: 0, skipped: 0 };
    }
    let loaded = 0;
    let skipped = 0;
    for (const item of raw.brains) {
      if (!item || typeof item !== 'object' || UNSAFE_KEYS.has(item.brainId) || !Array.isArray(item.versions)) {
        skipped++;
        continue;
      }
      for (const verObj of item.versions) {
        if (!verObj || typeof verObj !== 'object' || !verObj.definition) {
          skipped++;
          continue;
        }
        try {
          register(verObj.definition, {
            skipPersist: true,
            disabled: Boolean(item.disabled),
            disabledReason: item.disabledReason,
            registeredAt: verObj.registeredAt,
          });
          loaded++;
        } catch (err) {
          skipped++;
          Forge.errors.record(err, 'BRAIN_REGISTRY_RESTORE_SKIPPED', { brainId: item.brainId });
        }
      }
      if (item.pinnedVersion && records.has(item.brainId)) {
        const rec = records.get(item.brainId);
        if (rec.versions.has(item.pinnedVersion)) rec.pinnedVersion = item.pinnedVersion;
      }
    }
    return { loaded, skipped };
  }

  function clearRegistry(opts = {}) {
    for (const id of records.keys()) {
      if (Forge.brain.permissions) Forge.brain.permissions.removeProfile(id);
    }
    records.clear();
    if (!opts.skipPersist) persistRegistry();
  }

  // Hydrate persisted valid definitions cleanly on module initialization
  restoreFromStorage();

  Forge.brain = Forge.brain || {};
  Forge.brain.registry = {
    register,
    unregister,
    get,
    getBrain: get,
    list,
    listBrains: list,
    getVersions,
    getBrainVersions: getVersions,
    search,
    findByCapability: cap => search({ capability: cap }),
    findByLanguage: lang => search({ language: lang }),
    findByDomain: dom => search({ domain: dom }),
    findBySkill: skill => search({ skill }),
    findByRuntime: rt => search({ runtime: rt }),
    disableDefinition,
    enableDefinition,
    pinVersion,
    restoreFromStorage,
    clearRegistry,
  };

  Forge.modules.register('brain/brain-registry', {
    layer: 'brain',
    responsibility: 'Dynamic multi-version Brain Registry with search, persistence validation, corruption recovery, and zero implicit execution/trust',
    exports: ['Forge.brain.registry'],
  });
})(typeof globalThis !== 'undefined' ? globalThis : window);
