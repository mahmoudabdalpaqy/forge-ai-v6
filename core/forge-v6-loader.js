// core/forge-v6-loader.js
// Installs the V6 compatibility facade (forge.v6) on the live V5 namespace.
// Additive only: V5 keeps running exactly as before if this fails, and
// window.FORGE_V6_DISABLE=true keeps the facade out entirely (kill switch).
// The facade's state namespace is read-only; writes go through forge.v6.ownedState.
(function (root) {
  'use strict';

  var Forge = root.Forge;
  if (!Forge) return;
  if (root.FORGE_V6_DISABLE === true) { Forge.v6Disabled = true; return; }
  var core = root.ForgeV6Core;
  if (!core || typeof core.installCompatibilityFacade !== 'function') { Forge.v6Error = 'V6 core bundle not loaded'; return; }
  if (Object.prototype.hasOwnProperty.call(Forge, 'v6')) return; // already installed

  // One owner per V5 state key (docs/API_CONTRACTS.md section 7).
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

  try {
    core.installCompatibilityFacade(Forge, {
      owner: 'editor',
      stateOwners: owners,
    });
    Forge.modules.register('core/forge-v6-loader', {
      layer: 'core',
      responsibility: 'Installs the V6 compatibility facade (forge.v6) and the typed state ownership table',
      exports: ['Forge.v6'],
    });
  } catch (err) {
    // Fail open for V5, fail closed for V6: no facade, and the reason is visible.
    Forge.v6Error = String((err && err.message) || err);
    try { Forge.errors.record(err, 'V6_FACADE_INSTALL'); } catch (e) { /* V5 stays usable */ }
  }
})(typeof globalThis !== 'undefined' ? /** @type {any} */ (globalThis) : window);
