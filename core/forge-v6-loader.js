// core/forge-v6-loader.js
// Installs the V6 compatibility facade (forge.v6) on the live V5 namespace.
// Additive only: V5 keeps running exactly as before if this fails, and
// window.FORGE_V6_DISABLE=true keeps the facade out entirely (kill switch).
// The facade's state namespace is read-only; writes go through the per-module
// owned handles (forge.v6.ownerFor) reached by Forge.v6write.
(function (root) {
  'use strict';

  var Forge = root.Forge;
  if (!Forge) return;

  // One-line shim for V5 call sites: use the module's owned handle when the
  // facade is installed, otherwise call the V5 setter directly (unchanged).
  // core/forge-state.js defines it first, because it loads before the app
  // scripts that call it; this copy only covers a harness that loads the loader
  // without the store.
  if (typeof Forge.v6write !== 'function') Forge.v6write = function (owner, method, value, reason) {
    if (method === 'replaceFiles' && typeof Forge.state.replaceFiles !== 'function') method = 'setFiles';
    var v6 = Forge.v6;
    if (v6 && typeof v6.ownerFor === 'function' && typeof Forge.state[method] === 'function') {
      var handle = v6.ownerFor(owner);
      if (handle && typeof handle[method] === 'function') return handle[method](value, reason);
    }
    return Forge.state[method](value, reason);
  };

  if (root.FORGE_V6_DISABLE === true) { Forge.v6Disabled = true; return; }
  var core = root.ForgeV6Core;
  if (!core || typeof core.installCompatibilityFacade !== 'function') { Forge.v6Error = 'V6 core bundle not loaded'; return; }
  if (Object.prototype.hasOwnProperty.call(Forge, 'v6')) return; // already installed

  // One owner per V5 state key (docs/API_CONTRACTS.md section 7), plus the
  // explicit writer allowlist for keys that several V5 modules legitimately
  // write today. A module not on the list is refused.
  var owners = {
    settings: ['cfg'],
    editor: ['files'],
    history: ['hist'],
    snapshots: ['snaps'],
    memory: ['mem'],
    runs: ['run'],
    queue: ['queue'],
    checkpoints: ['checkpoints'],
    models: ['modelStats'],
    patches: ['heldPatch'],
    ui: ['ui'],
    ide: ['ide'],
  };
  var writers = {
    files: ['editor', 'patches', 'brain'],
    ui: ['ui', 'runtime'],
  };

  try {
    core.installCompatibilityFacade(Forge, {
      owner: 'editor',
      stateOwners: owners,
      stateWriters: writers,
    });
    Forge.modules.register('core/forge-v6-loader', {
      layer: 'core',
      responsibility: 'Installs the V6 compatibility facade (forge.v6), the typed state ownership table, and the Forge.v6write shim',
      exports: ['Forge.v6', 'Forge.v6write'],
    });
  } catch (err) {
    // Fail open for V5, fail closed for V6: no facade, and the reason is visible.
    Forge.v6Error = String((err && err.message) || err);
    try { Forge.errors.record(err, 'V6_FACADE_INSTALL'); } catch (e) { /* V5 stays usable */ }
  }
})(typeof globalThis !== 'undefined' ? /** @type {any} */ (globalThis) : window);
