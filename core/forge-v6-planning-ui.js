// core/forge-v6-planning-ui.js
// Mounts the V6 P3 planning panel (spec -> plan -> durable run) into the app's Plan tab.
// Additive only: it renders into its own tab, writes only its own storage key (forge.v6.planning), and never
// touches V5 markup or V5 state. If the bundle is missing or mounting throws, V5 keeps running unchanged and the
// reason stays visible on Forge.v6PlanningError. window.FORGE_V6_DISABLE=true keeps the panel out entirely.
(function (root) {
  'use strict';

  var Forge = root.Forge;
  if (!Forge) return;

  // Kill switch: keep the panel out AND take its own nav button and section away, so nobody can open an empty tab.
  if (root.FORGE_V6_DISABLE === true) {
    Forge.v6PlanningDisabled = true;
    try {
      var navBtn = root.document && root.document.querySelector ? root.document.querySelector('#nav button[data-t="plan"]') : null;
      if (navBtn && navBtn.parentNode) navBtn.parentNode.removeChild(navBtn);
      var section = root.document && root.document.querySelector ? root.document.querySelector('#t-plan') : null;
      if (section && section.parentNode) section.parentNode.removeChild(section);
    } catch (e) { /* the panel stays out either way */ }
    return;
  }

  var mod = root.ForgeV6Planning;
  if (!mod || typeof mod.mountPlanningPanel !== 'function') { Forge.v6PlanningError = 'V6 planning bundle not loaded'; return; }

  try {
    var mounted = mod.mountPlanningPanel({ window: root, document: root.document, Forge: Forge });
    if (!mounted) { Forge.v6PlanningError = 'no plan host in this page'; return; }
    Forge.v6Planning = mounted;
    Forge.modules.register('core/forge-v6-planning-ui', {
      layer: 'ui',
      responsibility: 'Renders the V6 P3 planning panel (project spec, task drafts, plan, durable run) in the Plan tab',
      exports: ['Forge.v6Planning'],
    });
  } catch (err) {
    // Fail open for V5, fail closed for the panel: no panel, and the reason is visible.
    Forge.v6PlanningError = String((err && err.message) || err);
    try { Forge.errors.record(err, 'V6_PLANNING_UI'); } catch (e) { /* V5 stays usable */ }
  }
})(typeof globalThis !== 'undefined' ? /** @type {any} */ (globalThis) : window);
