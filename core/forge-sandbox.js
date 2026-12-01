// core/forge-sandbox.js
// Forge V6 P5 slice 3 - the sandbox ADAPTER INTERFACE and a stub (ADR-P5-06).
// The interface is the contract a future OS sandbox adapter must satisfy; the CHOICE of adapter stays deferred to
// real Windows testing (EXCEPTION-001). The stub is honest: it isolates nothing, and probe() says so. Slice 4's
// capability probe reads this registry and fails closed on risk:'run' and destructive writes when nothing isolates.
// Contract: an adapter is { name: string, probe(): Promise<report> } where report is
//   { available: boolean, isolates: { filesystem, network, process, resources } (all booleans), notes?: string }
// A malformed adapter or report is treated as UNAVAILABLE - the capability check fails closed, never trusts shape.
(function (root) {
  'use strict';
  var Forge = root.Forge;
  if (!Forge) throw new Error('Forge core must be loaded before core/forge-sandbox.js');

  var ISOLATION_KINDS = ['filesystem', 'network', 'process', 'resources'];

  var stub = {
    name: 'stub-no-os-sandbox',
    probe: async function () {
      return {
        available: false,
        isolates: { filesystem: false, network: false, process: false, resources: false },
        notes: 'No OS sandbox adapter is chosen; the choice is deferred to real Windows testing (EXCEPTION-001, ADR-P5-06). Nothing is isolated by this runtime.',
      };
    },
  };

  var current = stub;

  function validAdapter(a) {
    return a && typeof a === 'object' && typeof a.name === 'string' && a.name && typeof a.probe === 'function';
  }
  function validReport(r) {
    if (!r || typeof r !== 'object' || typeof r.available !== 'boolean' || !r.isolates || typeof r.isolates !== 'object') return false;
    return ISOLATION_KINDS.every(function (k) { return typeof r.isolates[k] === 'boolean'; });
  }
  function malformed(adapterName) {
    return { adapter: adapterName, available: false, isolates: { filesystem: false, network: false, process: false, resources: false }, notes: 'the registered adapter returned a malformed capability report; treated as unavailable (fail closed)' };
  }

  /** Register an adapter. Returns { ok } and refuses a malformed adapter without replacing the current one. */
  function register(adapter) {
    if (!validAdapter(adapter)) return { ok: false, code: 'E_SANDBOX_ADAPTER', reason: 'an adapter must be { name: string, probe(): Promise<report> }' };
    current = adapter;
    return { ok: true };
  }

  /** Probe the current adapter. Never throws: a throwing or malformed adapter probes as unavailable. */
  async function probe() {
    var a = current;
    try {
      var r = await a.probe();
      if (!validReport(r)) return malformed(a && a.name);
      return { adapter: a.name, available: r.available, isolates: r.isolates, notes: typeof r.notes === 'string' ? r.notes : '' };
    } catch (e) {
      return { adapter: a && a.name, available: false, isolates: { filesystem: false, network: false, process: false, resources: false }, notes: 'adapter probe threw: ' + String((e && e.message) || e) };
    }
  }

  var api = Object.freeze({
    register: register,
    current: function () { return current; },
    probe: probe,
    kinds: ISOLATION_KINDS.slice(),
  });
  Forge.sandbox = api;
  if (Forge.modules && Forge.modules.register) Forge.modules.register('core/forge-sandbox', { layer: 'core', responsibility: 'Sandbox adapter interface + stub; the OS adapter choice is deferred to Windows testing (ADR-P5-06)', exports: ['Forge.sandbox'] });
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
