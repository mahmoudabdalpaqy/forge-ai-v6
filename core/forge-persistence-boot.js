// core/forge-persistence-boot.js
// The app opens its database at boot (slice 2). Until this file existed, the lock, the flush and the second-instance banner
// were mechanism with no user: the banner only appeared when a probe called showSecondInstance. This is the caller.
//
// Failure is fail-open for the shell and fail-closed for storage: if the database cannot open, the app keeps working, nothing
// claims durability, and the reason is named on the window instead of swallowed. A page whose storage broke must still be a
// page that can be used and exported.
(function () {
  'use strict';
  var g = typeof window !== 'undefined' ? window : null;
  if (!g) return;

  function state(on) {
    try {
      var R = /** @type {any} */ (g).ForgeToolRuntime;
      if (R && typeof R.showSecondInstance === 'function') R.showSecondInstance(g.document, on);
    } catch (e) { /* a shell without the node is not a reason to fail the open */ }
  }

  function storageState(db) {
    try {
      var R = /** @type {any} */ (g).ForgeToolRuntime;
      if (R && typeof R.showStorageTooSmall === 'function') R.showStorageTooSmall(g.document, !!db && db.storage === 'too-small');
    } catch (e) { /* a shell without the node is not a reason to fail the open */ }
  }

  function flushState(state) {
    try {
      var R = /** @type {any} */ (g).ForgeToolRuntime;
      if (R && typeof R.showFlushFailed === 'function') R.showFlushFailed(g.document, !!state);
    } catch (e) { /* a shell without the node is not a reason to fail the open */ }
  }

  // The import gate runs before anything reads the store: a store an import left in a state it could not undo is named, not read.
  function importGate(P) {
    // Everything here is inside the try, including reading localStorage: a blocked or sandboxed store throws on the getter, and a
    // swallow would leave the page with no banner and nothing named. The catch puts up the gate-failed banner.
    try {
      var R = /** @type {any} */ (g).ForgeToolRuntime;
      if (!P || typeof P.openImportGate !== 'function') { if (R && typeof R.showImportBlocked === 'function') R.showImportBlocked(g.document, 'gate-failed'); return null; }
      var gate = P.openImportGate(g.localStorage);
      if (R && typeof R.showImportBlocked === 'function') R.showImportBlocked(g.document, gate.blocked ? gate.kind : null);
      return gate;
    } catch (e) {
      try {
        var RT = /** @type {any} */ (g).ForgeToolRuntime;
        if (RT && typeof RT.showImportBlocked === 'function') RT.showImportBlocked(g.document, 'gate-failed');
      } catch (e2) { /* a page with no shell cannot be told; the open still fails closed for storage below */ }
      return null;
    }
  }

  // The import's entry point: the preview is drawn from the same plan the run will apply. Mounted once, after the gate, so a page
  // whose store is blocked still gets its banner and does not get a control that would read a store nobody can explain.
  function mountImport(P, gate) {
    try {
      if (!P || typeof P.mountImportEntry !== 'function') return null;
      if (gate && gate.blocked) return null;
      var R = /** @type {any} */ (g).ForgeToolRuntime;
      var t = R && typeof R.shellT === 'function'
        ? function (key, params) { return R.shellT(R.shellLang(g.localStorage), key, params); }
        : function (key) { return key; };
      var lang = R && typeof R.shellLang === 'function' ? R.shellLang(g.localStorage) : 'ar';
      return P.mountImportEntry({ doc: g.document, storage: g.localStorage, t: t, lang: lang });
    } catch (e) { return null; }
  }

  function boot() {
    var P = /** @type {any} */ (g).ForgeV6Persistence;
    if (!P || typeof P.openDatabase !== 'function') return;
    var gate = importGate(P);
    mountImport(P, gate);
    var opening;
    try { opening = P.openDatabase({ name: 'forge' }); } catch (err) { /** @type {any} */ (g).ForgePersistenceError = String((err && err.message) || err); return; }
    opening.then(function (db) {
      /** @type {any} */ (g).ForgePersistence = db;
      // The second-instance state is the tab that is open while another window holds the database: read-only, named, waiting.
      state(db.mode === 'read-only');
      storageState(db);
      // Auto-flush failures arrive here too: the listener is on the handle, not on the button that nobody presses.
      if (typeof db.onFlushFailure === 'function') db.onFlushFailure(flushState);
      if (db.whenWritable && typeof db.whenWritable.then === 'function') {
        db.whenWritable.then(function () { state(false); }, function () { /* it stays read-only, and the state stays up */ });
      }
    }, function (err) {
      /** @type {any} */ (g).ForgePersistenceError = String((err && err.message) || err);
    });
  }

  if (g.document && g.document.readyState === 'loading') g.document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
