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

  // The Steps-move launcher's readiness, created at SCRIPT PARSE time: forge-tools-ui.js mounts before this boot runs (it is the
  // earlier script) and its ensureSnapshots waits on this promise instead of opening a second adapter beside the step switch.
  // It settles with the launcher once the database handle and the key store both exist and the old adapter is open, or with null
  // when no launcher can exist on this page load: Steps then open the old store directly, exactly as before the switch existed.
  var stepsLauncherReadyResolve;
  var stepsLauncherReadySettled = false;
  /** @type {any} */ (g).ForgeStepsLauncherReady = new Promise(function (r) { stepsLauncherReadyResolve = r; });
  function settleStepsLauncher(v) { if (!stepsLauncherReadySettled) { stepsLauncherReadySettled = true; stepsLauncherReadyResolve(v); } }

  // The gate the app's own restore waits on is created in forge-storage.js; it opens here once the choice of copy is made.
  var openGate = function () { try { if (typeof /** @type {any} */ (g).ForgeOpenRestoreGate === 'function') /** @type {any} */ (g).ForgeOpenRestoreGate(); } catch (e) { /* the page's own safety timer opens it */ } };

  // The wait is bounded from the moment the boot starts, not from page load: a slow phone spends its time loading scripts before the boot
  // can even begin, and a bound that ran during that would open the gate before the choice had been tried. 2.5 s is about eight times the
  // slowest healthy boot-to-choice time measured (315 ms, store-open-380).
  // Written on the first successful save and read on the next load: it is the one cheap fact that says this browser has a
  // project worth restoring, so a first visit can skip opening the database (and loading the 960 KB engine) entirely.
  var FIRST_SAVE_KEY = 'forge.savedOnce';
  var GATE_BOUND_MS = 2500;
  var LOADING_AFTER_MS = 350;
  var gateOpen = false;
  var _open = openGate;
  openGate = function () { gateOpen = true; hideLoading(); _open(); };

  function rawFilesGone() { try { return g.localStorage.getItem('forge.files') === null; } catch (e) { return false; } }

  // One honest line while the saved copy is being checked: it is checking, not restoring, so it stays true when nothing is found.
  function showLoading() {
    try {
      if (gateOpen || !g.document || g.document.getElementById('gate-loading')) return;
      var R = /** @type {any} */ (g).ForgeToolRuntime;
      var lang = R && typeof R.shellLang === 'function' ? R.shellLang(g.localStorage) : 'ar';
      var text = R && typeof R.shellT === 'function' ? R.shellT(lang, 'shell.gate.loading') : '';
      var host = g.document.getElementById('t-chat');
      if (!host || !text) return;
      var line = g.document.createElement('div');
      line.id = 'gate-loading';
      line.setAttribute('role', 'status');
      line.textContent = text;
      host.insertBefore(line, host.firstChild);
    } catch (e) { /* a page without the line still opens */ }
  }
  function hideLoading() { try { var n = g.document && g.document.getElementById('gate-loading'); if (n && n.parentNode) n.parentNode.removeChild(n); } catch (e) { /* gone */ } }

  // Whenever the gate opens without the saved copy having been restored, the app is about to bring back its own copy. That must never
  // happen quietly: when the project is gone, the person is told the time of that copy first, and Settings records why the app's copy was
  // the one used. `late` is true when the saved copy could not be checked (store unavailable, failed, or out of time).
  function tellThenOpen(late) {
    if (gateOpen) return Promise.resolve();
    if (!rawFilesGone()) { openGate(); return Promise.resolve(); }
    // The saved copy was found and could not be opened: that is said whatever the app's own copy holds, because an empty app otherwise
    // looks like a project that is gone.
    if (/** @type {any} */ (g).ForgeSavedCopyUnreadable === true) showUnreadable();
    return readAppCopy().then(function (app) {
      if (app && app.hasFiles === true) {
        var at = typeof app.at === 'number' && isFinite(app.at) && app.at > 0 ? app.at : null;
        /** @type {any} */ (g).ForgeRestoreSource = { kind: late ? 'app-late' : 'app', at: at };
        if (/** @type {any} */ (g).ForgeSavedCopyUnreadable !== true) showRestored(at);
      }
      openGate();
    }, function () { openGate(); });
  }
  function gateTimedOut() { tellThenOpen(true); }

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
      return P.mountImportEntry({ doc: g.document, storage: g.localStorage, t: t, lang: lang, store: function () { return /** @type {any} */ (g).ForgeKeyStore || null; } });
    } catch (e) { return null; }
  }

  // The saved copy's status for Settings: re-verified after any restore, so the line says what is true now. No marker, no line.
  function copyStatus(P, store) {
    try {
      var marker = P && typeof P.readMarker === 'function' ? P.readMarker(g.localStorage) : null;
      if (!marker || typeof P.verifyStore !== 'function') { /** @type {any} */ (g).ForgeCopyStatus = null; return Promise.resolve(null); }
      var check = function () { return P.verifyStore({ storage: g.localStorage, store: store || null, marker: P.readMarker(g.localStorage) || marker }); };
      return check().then(function (v) {
        // A save a moment ago may not have reached the copy yet: the copy being behind is asked again once before it is called unverified.
        if (v && v.ok === false && v.reason === 'marker-stale') {
          return new Promise(function (r) { g.setTimeout(r, 1500); }).then(check);
        }
        return v;
      }).then(function (v) {
        var m = P.readMarker(g.localStorage) || marker;
        /** @type {any} */ (g).ForgeCopyStatus = { verified: !!(v && v.ok), at: m.at || null, reason: (v && v.reason) || null };
      }).catch(function () { /** @type {any} */ (g).ForgeCopyStatus = { verified: false, at: null }; });
    } catch (e) { return Promise.resolve(null); }
  }

  // Settings is redrawn from scratch each time it opens, so the line is a registered panel and not a node added once.
  function registerCopyPanel(P) {
    try {
      var F = /** @type {any} */ (g).Forge;
      if (!F || !F.ui || typeof F.ui.registerSettingsPanel !== 'function' || !P || typeof P.renderCopyStatus !== 'function') return;
      F.ui.registerSettingsPanel('saved-copy', 50, function (box) {
        var R = /** @type {any} */ (g).ForgeToolRuntime;
        var lang = R && typeof R.shellLang === 'function' ? R.shellLang(g.localStorage) : 'ar';
        var t = R && typeof R.shellT === 'function' ? function (k, p) { return R.shellT(lang, k, p); } : function (k) { return k; };
        // Verified when Settings opens, not once at boot: a save a moment before the page settled has not reached the copy yet, and a
        // line fixed at boot would say the copy cannot be verified when it only had not caught up.
        if (!g.document || typeof g.document.getElementById !== 'function') return;
        copyStatus(P, /** @type {any} */ (g).ForgeKeyStore || null).then(function () {
          var old = g.document.getElementById('copy-status');
          if (old && old.parentNode) old.parentNode.removeChild(old);
          var host = g.document.getElementById('setbox') || box;
          P.renderCopyStatus({ doc: g.document, box: host, t: t, lang: lang, status: /** @type {any} */ (g).ForgeCopyStatus || null, restore: /** @type {any} */ (g).ForgeRestoreSource || null });
        });
      });
    } catch (e) { /* Settings without the line still has a working project */ }
  }

  // The backups of the step history, in Settings. It draws what the model says and offers only what the model says it can honour: a
  // restore runs through the same call the tests run, as the writer, and a second window (read-only) gets the reason instead of a button.
  // NOT REGISTERED, ON PURPOSE (it was, in 7d0c558, and drew "your steps came back" over a restore that does not touch what Steps reads). This panel lists and restores the backups of a step-history fold, and nothing in the
  // product runs that fold: the Steps feature (packages/snapshots/page.js and core/forge-tools-ui.js) reads and writes only the IndexedDB
  // store `forge-snapshots`, never the key store this panel restores into. A launcher wired to this panel alone would move the history
  // into the key store, delete `forge-snapshots`, and leave his Steps list empty with no way back through this panel. Any launcher must
  // ship in the SAME commit as the switch that makes the snapshot store read the key store after a done fold. See docs/P8_SLICE7_SEAL_NOTES.md Part 5.
  var backupState = { result: null, busy: false, removeAsk: null };

  // The Steps-move launcher, created in boot once BOTH the database handle and the key store exist, whichever arrives first.
  // The old snapshot adapter is opened here as the switch's initial store; core/forge-tools-ui.js builds the snapshot store over
  // launcher.db (the switch's forwarding db), so a fold moves the very db Steps read and write. canWrite comes from the handle's
  // mode and whenWritable through writerOf - never a re-acquired lock - and the mechanism is the handle's own, so a heartbeat
  // window never moves anything. The localStorage hint 'forge.steps.switched' is written by the cutover and removed by the
  // uncutover and the reset; it is read once at creation.
  var HINT_KEY = 'forge.steps.switched';
  var stepsLauncher = null;
  function maybeStepsLauncher(P) {
    try {
      if (stepsLauncher || stepsLauncherReadySettled) return;
      var db = /** @type {any} */ (g).ForgePersistence;
      var ks = /** @type {any} */ (g).ForgeKeyStore;
      var S = /** @type {any} */ (g).ForgeSnapshots;
      if (!db || !ks) return;
      if (!S || typeof S.openSnapshotDb !== 'function' || typeof S.idbFoldSource !== 'function' || typeof S.keyStoreStepAdapter !== 'function'
        || !P || typeof P.createFoldLauncher !== 'function' || typeof P.keyStoreTarget !== 'function' || typeof P.writerOf !== 'function') { settleStepsLauncher(null); return; }
      var writer = P.writerOf({ mode: db.mode, whenWritable: db.whenWritable });
      // The target follows the key store OBJECT, so a slow store that arrives late (lateStore) replaces an unavailable one and the
      // launcher then sees it; the kv is only ever replaced unavailable -> available, never the other way.
      var targetCache = { kv: null, target: null };
      var currentTarget = function () {
        var cur = /** @type {any} */ (g).ForgeKeyStore;
        if (targetCache.kv !== cur) { targetCache.kv = cur; targetCache.target = P.keyStoreTarget(cur); }
        return targetCache.target;
      };
      var target = {
        get: function (t, k) { return currentTarget().get(t, k); },
        all: function (t) { return currentTarget().all(t); },
        transaction: function (fn) { return currentTarget().transaction(fn); },
        flush: function () { return currentTarget().flush(); },
      };
      // Every old adapter this page opens is tracked, so the fold's probe can be told honestly whether THIS page holds one open.
      // The switch closes its adapter before a fold runs, and the close is seen here.
      var oldOpenCount = 0;
      // The real adapter is FROZEN (Object.freeze in packages/snapshots/idb.js): the close is wrapped in a copy, never assigned on it.
      var track = function (a) {
        oldOpenCount += 1;
        var closed = false;
        var wrapped = Object.assign({}, a);
        wrapped.close = function () { if (!closed) { closed = true; oldOpenCount -= 1; } return a.close(); };
        return wrapped;
      };
      var openOld = function () {
        return S.openSnapshotDb().then(function (a) {
          if (!a) throw new Error('the old step store cannot be opened');
          return track(a);
        });
      };
      openOld().then(function (initial) {
        if (stepsLauncherReadySettled) { try { initial.close(); } catch (e) { /* nothing drew from it */ } return; }
        var R = /** @type {any} */ (g).ForgeToolRuntime;
        var langOf = function () { return R && typeof R.shellLang === 'function' ? R.shellLang(g.localStorage) : 'ar'; };
        var hint = false;
        try { hint = g.localStorage.getItem(HINT_KEY) === '1'; } catch (e) { /* no storage, no hint */ }
        var setHint = function () { try { g.localStorage.setItem(HINT_KEY, '1'); } catch (e) { /* the fold rows still record the move */ } return Promise.resolve(); };
        var dropHint = function () { try { g.localStorage.removeItem(HINT_KEY); } catch (e) { /* see above */ } return Promise.resolve(); };
        stepsLauncher = P.createFoldLauncher({
          source: S.idbFoldSource({ indexedDB: /** @type {any} */ (g).indexedDB, appConnectionOpen: function () { return oldOpenCount > 0; } }),
          target: target,
          hash: P.backupHash,
          initial: initial,
          reopenOld: openOld,
          buildNew: function () { return Promise.resolve(S.keyStoreStepAdapter({ target: target, hash: P.backupHash, canWrite: writer.canWrite })); },
          isSealed: function (a) { return a && typeof a.sealed === 'function' ? a.sealed() : Promise.resolve(false); },
          canWrite: writer.canWrite,
          lockMechanism: db.lockMechanism,
          lockElsewhere: db.mode === 'read-only',
          cutover: setHint,
          uncutover: dropHint,
          clearHint: dropHint,
          now: function () { return Date.now(); },
          lang: langOf,
          keyStore: function () { var cur = /** @type {any} */ (g).ForgeKeyStore; return cur && cur.available === true ? 'ok' : 'unavailable'; },
          hint: hint,
        });
        /** @type {any} */ (g).ForgeStepsLauncher = stepsLauncher;
        settleStepsLauncher(stepsLauncher);
        // A window that was read-only when another window moved the steps holds the SEALED old store. The new one is adopted inside
        // view() (adoptFinishedMove), so when the lock is granted - the other window closed or was ended - read once at the grant and
        // redraw: otherwise its first step is refused as sealed (said, but lost) until something happens to ask.
        if (db.mode !== 'read-write' && db.whenWritable && typeof db.whenWritable.then === 'function') {
          db.whenWritable.then(function () {
            try {
              return Promise.resolve(stepsLauncher.view()).then(function () {
                try { var F2 = /** @type {any} */ (g).Forge; if (F2 && F2.snapshots && typeof F2.snapshots.redraw === 'function') F2.snapshots.redraw(); } catch (e) { /* the panel draws on its next redraw */ }
              }, function () { /* a failed read leaves the refusal path to adopt and say */ });
            } catch (e) { return null; }
          }, function () { /* the lock was never granted: nothing to adopt */ });
        }
        // D8: a move the last page left half-finished is finished here, then the panel is redrawn over the launcher.
        stepsLauncher.open().then(function () {
          try { var F = /** @type {any} */ (g).Forge; if (F && F.snapshots && typeof F.snapshots.redraw === 'function') F.snapshots.redraw(); } catch (e) { /* the panel draws on its next redraw */ }
        }, function () { /* a failed open still leaves view() to say so */ });
      }, function () { settleStepsLauncher(null); });
    } catch (e) { settleStepsLauncher(null); }
  }

  function registerBackupPanel(P) {
    try {
      var F = /** @type {any} */ (g).Forge;
      if (!F || !F.ui || typeof F.ui.registerSettingsPanel !== 'function' || !P || typeof P.renderBackupPanel !== 'function' || typeof P.listBackups !== 'function') return;
      F.ui.registerSettingsPanel('step-backups', 55, function (box) {
        var R = /** @type {any} */ (g).ForgeToolRuntime;
        var lang = R && typeof R.shellLang === 'function' ? R.shellLang(g.localStorage) : 'ar';
        var t = R && typeof R.shellT === 'function' ? function (k, p) { return R.shellT(lang, k, p); } : function (k) { return k; };
        var store = /** @type {any} */ (g).ForgeKeyStore;
        if (!store || store.available !== true || !g.document) return;
        var draw = function () {
          var target = P.keyStoreTarget(store);
          var db = /** @type {any} */ (g).ForgePersistence;
          // D5: the buttons and the restore both take the handle's REAL mode; a read-only window is shown the reason, and a restore
          // that somehow runs anyway is refused by the engine itself as not-the-writer.
          var canWrite = !!db && db.mode === 'read-write';
          var lock = { mode: db ? db.mode : 'read-only' };
          return P.listBackups({ target: target, hash: P.backupHash }).then(function (view) {
            var old = g.document.getElementById('backup-panel');
            if (old && old.parentNode) old.parentNode.removeChild(old);
            var host = g.document.getElementById('setbox') || box;
            P.renderBackupPanel({
              doc: g.document, box: host, t: t, lang: lang, view: view, canWrite: canWrite, busy: backupState.busy, result: backupState.result,
              onRestore: function (id) { run(function () { return P.restoreBackup({ target: target, hash: P.backupHash, id: id, lock: lock }); }); },
              onRollback: function () { run(function () { return P.listBackups({ target: target, hash: P.backupHash }).then(function (v) { return v.rollback ? P.restoreBackup({ target: target, hash: P.backupHash, id: v.rollback.id, lock: lock }) : { state: 'refused', reason: 'not-restorable' }; }); }); },
              // Retention: one backup at a time, by hand. The first press asks, the second removes that one row and nothing else.
              removeAsk: backupState.removeAsk,
              onRemoveAsk: function (id) { backupState.removeAsk = id; draw(); },
              onRemoveCancel: function () { backupState.removeAsk = null; draw(); },
              onRemoveConfirm: function (id) { backupState.removeAsk = null; run(function () { return P.removeBackup({ target: target, hash: P.backupHash, id: id, lock: lock }); }); },
            });
          }, function () { /* a listing that cannot be read draws nothing rather than an empty list */ });
        };
        var run = function (job) {
          if (backupState.busy) return;
          backupState.busy = true; backupState.result = null;
          draw();
          job().then(function (r) { backupState.result = r; }, function (e) { backupState.result = { state: 'refused', reason: P.refusalOf ? P.refusalOf(e) : 'failed' }; }).then(function () { backupState.busy = false; draw(); });
        };
        draw();
      });
    } catch (e) { /* Settings without this block still has a working project */ }
  }

  // Bringing the project back from the durable copy, and saying so. A restore that happens without a word is how a person stops
  // trusting every save: they open the app, see their project, and never learn it is last Tuesday's.
  // The app's own copy of the project (IndexedDB 'forge-db', store 'kv', key 'project'), read only when the project is gone. It is opened
  // with the schema the app itself creates, so reading it first cannot leave the app with a database that has no store.
  function readAppCopy() {
    return new Promise(function (resolve) {
      var done = false;
      function finish(v) { if (!done) { done = true; resolve(v); } }
      g.setTimeout(function () { finish(null); }, 1500);
      try {
        var idb = /** @type {any} */ (g).indexedDB;
        if (!idb) return finish(null);
        var q = idb.open('forge-db', 1);
        q.onupgradeneeded = function () { q.result.createObjectStore('kv'); };
        q.onerror = function () { finish(null); };
        q.onsuccess = function () {
          try {
            var db = q.result;
            var r = db.transaction('kv').objectStore('kv').get('project');
            r.onsuccess = function () {
              var p = r.result;
              try { db.close(); } catch (e) { /* closed */ }
              var files = p && p.files && typeof p.files === 'object' ? Object.keys(p.files).length : 0;
              finish(files > 0 ? { hasFiles: true, at: p.at } : { hasFiles: false });
            };
            r.onerror = function () { finish(null); };
          } catch (e) { finish(null); }
        };
      } catch (e) { finish(null); }
    });
  }

  // A saved copy exists and was found, and it could not be opened (the read failed, it was not text, or it did not match what was saved).
  var UNREADABLE = /^store-(read-failed|not-text|mismatch)$/;

  // The bytes of every work key the store holds are copied under forge.unreadable.<key> (a different name when one is already there with other
  // content), and read back. True only when every key the store has was set aside and verified; the banner promises nothing otherwise.
  function setAsideUnreadable(store, named) {
    try {
      if (!store || store.available !== true || typeof store.get !== 'function' || typeof store.set !== 'function') return Promise.resolve(false);
      // Every key the marker names (that is what the saved copy IS), plus the three work keys the app mirrors.
      var keys = ['forge.files', 'forge.hist', 'forge.mem'];
      (named || []).forEach(function (k) { if (typeof k === 'string' && keys.indexOf(k) < 0 && k.indexOf('forge.unreadable.') !== 0) keys.push(k); });
      var aside = function (k) {
        return Promise.resolve(store.get(k)).then(function (text) {
          if (text === null || text === undefined) return true; // nothing there to lose
          if (typeof text !== 'string') return false;
          var name = 'forge.unreadable.' + k;
          return Promise.resolve(store.get(name)).then(function (had) {
            if (typeof had === 'string' && had !== text) name = name + '.' + Date.now();
            return store.set(name, text).then(function () { return store.get(name); }).then(function (back) { return back === text; });
          });
        }).catch(function () { return false; });
      };
      return Promise.all(keys.map(aside)).then(function (r) { return r.every(function (x) { return x === true; }); }, function () { return false; });
    } catch (e) { return Promise.resolve(false); }
  }

  function materialiseProject(P, store) {
    var markerKeys = [];
    try {
      if (!P || typeof P.materialise !== 'function') return Promise.resolve(null);
      var marker = typeof P.readMarker === 'function' ? P.readMarker(g.localStorage) : null;
      // No marker in the browser's copy is exactly what a wipe leaves: the store's own copy of it is read, and verified like any other.
      var found = marker ? Promise.resolve(marker) : Promise.resolve(store && store.available === true ? store.get(P.IMPORT_MARKER_KEY) : null).then(function (text) { return typeof P.parseMarker === 'function' ? P.parseMarker(text) : null; });
      return found.then(function (m) {
        if (!m) return null;
        try { markerKeys = Object.keys(m.checksums || {}); } catch (e) { markerKeys = []; }
        // A saved copy was found. A read that throws is the same answer to the person as one that fails: it could not be opened.
        try { return Promise.resolve(P.materialise({ storage: g.localStorage, store: store, marker: m, appCopy: readAppCopy })).catch(function () { return { materialised: false, reason: 'store-read-failed', keys: [], at: null }; }); } catch (e) { return { materialised: false, reason: 'store-read-failed', keys: [], at: null }; }
      }).then(function (result) {
        // The app's own copy was the newer one (or the saved copy could not be shown newer): the app restores from it as it always has,
        // and the person is told the time of the copy they are on.
        if (result && result.reason === 'app-copy') {
          /** @type {any} */ (g).ForgeRestoreSource = { kind: 'app', at: result.at };
          if (result.at) showRestored(result.at);
          return result;
        }
        if (result && UNREADABLE.test(String(result.reason))) {
          /** @type {any} */ (g).ForgeSavedCopyUnreadable = true;
          // Set aside BEFORE the pending mirror is flushed or the gate opens: the first save of an empty project writes forge.files, forge.hist
          // and forge.mem into the store unconditionally, and this copy may be the only trace of his work that a later version can read.
          return setAsideUnreadable(store, markerKeys).then(function (kept) { /** @type {any} */ (g).ForgeSavedCopyKept = kept; return result; });
        }
        if (!result || result.materialised !== true) return result;
        // The app read its project before the copy came back, so what is on the screen is the empty one. The page opens again once,
        // on the restored project, and says so there: the note carries the copy's time across that open.
        var prev = readNote();
        var recent = prev && typeof prev.ts === 'number' && Date.now() - prev.ts < 10000;
        writeNote({ at: result.at, ts: Date.now(), kind: result.source === 'app' ? 'app' : 'saved' });
        if (recent) { showRestored(result.at); return result; }
        try { g.location.reload(); } catch (e) { showRestored(result.at); }
        return result;
      }).catch(function () { return null; });
    } catch (e) { return Promise.resolve(null); }
  }

  var NOTE_KEY = 'forge.restore.note';
  function readNote() { try { var r = g.sessionStorage.getItem(NOTE_KEY); return r ? JSON.parse(r) : null; } catch (e) { return null; } }
  function writeNote(n) { try { g.sessionStorage.setItem(NOTE_KEY, JSON.stringify(n)); } catch (e) { /* the restore still happened; the line may not show */ } }

  function showUnreadable() {
    try {
      var R = /** @type {any} */ (g).ForgeToolRuntime;
      var lang = R && typeof R.shellLang === 'function' ? R.shellLang(g.localStorage) : 'ar';
      var box = g.document.getElementById('restored');
      if (!box || !R || typeof R.shellT !== 'function') return;
      var title = box.querySelector('span[data-i18n="shell.restored"]');
      var hint = box.querySelector('span[data-i18n="shell.restored.hint"]');
      var dir = lang === 'ar' ? 'rtl' : 'ltr';
      if (title) { title.setAttribute('dir', dir); title.textContent = R.shellT(lang, 'shell.restored.unreadable'); }
      if (hint) { hint.setAttribute('dir', dir); hint.textContent = R.shellT(lang, /** @type {any} */ (g).ForgeSavedCopyKept === true ? 'shell.restored.unreadable.hint' : 'shell.restored.unreadable.hint.notkept'); }
      box.hidden = false;
    } catch (e) { /* a page without the banner opens as before */ }
  }

  function showRestored(at) {
    try {
      var P = /** @type {any} */ (g).ForgeV6Persistence;
      var R = /** @type {any} */ (g).ForgeToolRuntime;
      var lang = R && typeof R.shellLang === 'function' ? R.shellLang(g.localStorage) : 'ar';
      var t = R && typeof R.shellT === 'function' ? function (k, p) { return R.shellT(lang, k, p); } : function (k) { return k; };
      var when = P && typeof P.copyTime === 'function' ? P.copyTime(at, lang) : '';
      var box = g.document.getElementById('restored');
      if (!box) return;
      var title = box.querySelector('span[data-i18n="shell.restored"]');
      var hint = box.querySelector('span[data-i18n="shell.restored.hint"]');
      // The text runs the way its language does inside this box (the page layout is untouched): the full stop of an Arabic sentence
      // otherwise lands at the wrong end of the line.
      var dir = lang === 'ar' ? 'rtl' : 'ltr';
      if (title) title.setAttribute('dir', dir);
      if (hint) hint.setAttribute('dir', dir);
      if (title) title.textContent = t('shell.restored');
      if (hint) hint.textContent = when ? t('shell.restored.hint', { time: when }) : '';
      box.hidden = false;
    } catch (e) { /* a page without the banner still has its project back */ }
  }

  // End of boot, with a store that is there. Two things, in this order.
  // First, a work key the store holds and raw does not is a loss, never a deletion: it is written back into raw from the store when the
  // store's copy verifies (see repairWorkKeys in core/forge-storage.js, which also states the trade-off); every key the marker names, except forge.files. Nothing is ever removed from the
  // store or dropped from the marker. A person who gets something back is told once, in one line that says what came back.
  // Second, when the store holds a marker, the browser holds none, and raw holds a project, work was saved while the store was absent and
  // was never copied (and with no browser marker nothing would refresh the store's). The store's marker is adopted and the work keys are
  // copied across once, so the copy carries what raw has. Never on a project that is gone, never on a save.
  var WORK_KEYS = ['forge.files', 'forge.hist', 'forge.mem'];
  function hookRepairNotice() {
    try {
      var S = /** @type {any} */ (g).Forge && /** @type {any} */ (g).Forge.storage;
      if (S && !S.onRepaired) S.onRepaired = function (r) { showRepaired(r); };
    } catch (e) { /* no notice, the keys are still back */ }
  }
  function showRepaired(r) {
    try {
      if (!r || !r.keys || !r.keys.length) return;
      var P = /** @type {any} */ (g).ForgeV6Persistence;
      var R = /** @type {any} */ (g).ForgeToolRuntime;
      var lang = R && typeof R.shellLang === 'function' ? R.shellLang(g.localStorage) : 'ar';
      var t = R && typeof R.shellT === 'function' ? function (k, p) { return R.shellT(lang, k, p); } : function (k) { return k; };
      var when = r.at && P && typeof P.copyTime === 'function' ? P.copyTime(r.at, lang) : '';
      var NAMES = { 'forge.hist': 'shell.repaired.forge.hist', 'forge.mem': 'shell.repaired.forge.mem', 'forge.cfg': 'shell.repaired.forge.cfg' };
      var seen = {};
      var parts = [];
      r.keys.forEach(function (k) { var id = NAMES[k] || 'shell.repaired.other'; if (!seen[id]) { seen[id] = 1; parts.push(t(id)); } });
      var what = parts.join(lang === 'ar' ? '\u060c ' : ', ');
      var box = g.document.getElementById('restored');
      if (!box) return;
      var title = box.querySelector('span:not(.hint)');
      var hint = box.querySelector('span.hint');
      // Plain text on purpose: the restore wording on these two spans is translated by key, and this is not a restore.
      // The text runs the way its language does inside this box (the page layout itself is untouched): a full stop at the end of an Arabic
      // sentence otherwise lands at the wrong end of the line.
      title && title.setAttribute('dir', lang === 'ar' ? 'rtl' : 'ltr'); hint && hint.setAttribute('dir', lang === 'ar' ? 'rtl' : 'ltr');
      if (title) { title.removeAttribute('data-i18n'); title.textContent = t('shell.repaired'); }
      if (hint) { hint.removeAttribute('data-i18n'); hint.textContent = when ? t('shell.repaired.hint', { what: what, time: when }) : t('shell.repaired.hint.notime', { what: what }); }
      box.hidden = false;
    } catch (e) { /* the keys are back; only the line is missing */ }
  }
  function repairProject(P, store) {
    try {
      var S = /** @type {any} */ (g).Forge && /** @type {any} */ (g).Forge.storage;
      if (!S || typeof S.repairWorkKeys !== 'function' || !store || store.available !== true || rawFilesGone()) return Promise.resolve([]);
      hookRepairNotice();
      var browser = typeof P.readMarker === 'function' ? P.readMarker(g.localStorage) : null;
      var marker = browser ? Promise.resolve(browser) : Promise.resolve(store.get(P.IMPORT_MARKER_KEY)).then(function (text) { return typeof text === 'string' ? P.parseMarker(text) : null; });
      return marker.then(function (m) { return m ? S.repairWorkKeys(m) : []; }).catch(function () { return []; });
    } catch (e) { return Promise.resolve([]); }
  }
  function adoptStoreMarker(P, store) {
    return repairProject(P, store).then(function () { return adoptMarkerOnly(P, store); });
  }
  function adoptMarkerOnly(P, store) {
    try {
      if (!store || store.available !== true || typeof P.readMarker !== 'function' || typeof P.parseMarker !== 'function') return Promise.resolve(false);
      if (P.readMarker(g.localStorage) || rawFilesGone()) return Promise.resolve(false);
      return Promise.resolve(store.get(P.IMPORT_MARKER_KEY)).then(function (text) {
        if (typeof text !== 'string' || !P.parseMarker(text)) return false;
        if (P.readMarker(g.localStorage) || rawFilesGone()) return false;
        g.localStorage.setItem(P.IMPORT_MARKER_KEY, text);
        var S = /** @type {any} */ (g).Forge && /** @type {any} */ (g).Forge.storage;
        if (S && typeof S.remirror === 'function') S.remirror(WORK_KEYS);
        return true;
      }).catch(function () { return false; });
    } catch (e) { return Promise.resolve(false); }
  }

  var LATE_OPEN_MS = 60000;
  function lateStore(P, first) {
    try {
      if (!first || first.reason !== 'open-timeout' || typeof P.openKeyStore !== 'function') return;
      P.openKeyStore({ indexedDB: /** @type {any} */ (g).indexedDB, openTimeoutMs: LATE_OPEN_MS }).then(function (store) {
        if (!store || store.available !== true) return null;
        /** @type {any} */ (g).ForgeKeyStore = store;
        maybeStepsLauncher(P);
        if (!rawFilesGone()) return adoptStoreMarker(P, store).then(function () { return copyStatus(P, store); });
        return materialiseProject(P, store).then(function () { return copyStatus(P, store); });
      }).catch(function () { /* the page already opened without it */ });
    } catch (e) { /* the page already opened without it */ }
  }

  function boot() {
    var P = /** @type {any} */ (g).ForgeV6Persistence;
    if (!P || typeof P.openDatabase !== 'function') { openGate(); settleStepsLauncher(null); return; }
    g.setTimeout(gateTimedOut, GATE_BOUND_MS);
    if (rawFilesGone()) g.setTimeout(showLoading, LOADING_AFTER_MS);
    var gate = importGate(P);
    mountImport(P, gate);
    // Settings gets a status line and no switch: the project is read from one place and the saved copy sits behind it.
    registerCopyPanel(P);
    // registerBackupPanel ships in the same commit as the launcher and the snapshot-store switch, as the comment above it required:
    // the snapshot store now reads through the step switch (see maybeStepsLauncher and ensureSnapshots), so a listed backup restores
    // into the store Steps actually read.
    registerBackupPanel(P);
    var note = readNote();
    // The banner is for the open that restored the project. The note stays for Settings (the source line) and for the reload guard, but
    // it marks itself shown, so a later reload in the same tab never says a restore happened when it did not.
    if (note) {
      if (note.shown !== true) { showRestored(note.at); writeNote(Object.assign({}, note, { shown: true })); }
      /** @type {any} */ (g).ForgeRestoreSource = { kind: note.kind === 'app' ? 'app' : 'saved', at: note.at };
    }
    try {
      if (typeof P.openKeyStore === 'function') {
        P.openKeyStore({ indexedDB: /** @type {any} */ (g).indexedDB }).then(function (store) {
          /** @type {any} */ (g).ForgeKeyStore = store;
          maybeStepsLauncher(P);
          // A store that was too slow to open is waited for, not given up on: when it arrives and the project is still gone, it comes back
          // with the banner and the reload, like any other restore. Never once there is content: a slow store must not overwrite typing.
          if (!store || store.available !== true) lateStore(P, store);
          var swept = typeof P.sweepStage === 'function' ? P.sweepStage(store).catch(function () { return { swept: 0, reason: 'sweep-failed' }; }) : Promise.resolve(0);
          return swept.then(function (r) {
            // Leftover import stage keys that could not be listed are not the person's to act on, and nothing is lost by them; the reason is kept
            // where a developer looking at the console finds it (never a status line, never the network).
            try { if (r && r.reason && r.reason !== 'store-unavailable' && g.console) g.console.warn('Forge: stage sweep skipped: ' + r.reason); } catch (e) { /* diagnostics only */ }
            return materialiseProject(P, store);
          }).then(function (result) {
            // Writes the app made before the store opened: caught up when nothing was restored, dropped when the project was.
            try {
              var S = /** @type {any} */ (g).Forge && /** @type {any} */ (g).Forge.storage;
              if (S) { if (result && result.materialised === true) S.dropPendingMirror(); else S.flushPendingMirror(); }
            } catch (e) { /* the next save of each key catches it up */ }
            // A restore reloads the page, and the app must not restore its own copy into the project on the way out: the gate stays
            // shut for the old page, and the new page decides again.
            if (result && result.materialised === true) { /* the page reloads; the gate stays shut for it */ }
            else if (result && result.reason === 'app-copy') openGate();
            else tellThenOpen(!store || store.available !== true || !!(result && /store|timeout/.test(String(result.reason)))).then(function () {});
            return adoptStoreMarker(P, store).then(function () { return copyStatus(P, store); });
          });
        }).catch(function () { tellThenOpen(true); copyStatus(P, null); settleStepsLauncher(null); });
      } else {
        tellThenOpen(true);
        copyStatus(P, null);
      }
    } catch (e) { tellThenOpen(true); /* no store is a normal answer, not a reason to fail the open */ }
    var opening = null;
    // The database IS the saved project, so a skipped open is a restore that does not happen. This only defers when there is
    // provably nothing to restore: no first-save marker, no files in the app's own copy, no restore note from an earlier
    // session. A localStorage that throws counts as "might have something" and opens - being slow is recoverable, losing a
    // restore is not.
    function openNow() {
      if (opening) return opening;
      try { opening = P.openDatabase({ name: 'forge' }); } catch (err) { /** @type {any} */ (g).ForgePersistenceError = String((err && err.message) || err); return null; }
      opening.then(function (db) {
        /** @type {any} */ (g).ForgePersistence = db;
        maybeStepsLauncher(P);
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
        settleStepsLauncher(null);
      });
      return opening;
    }
    function markFirstSave() { try { if (g.localStorage.getItem(FIRST_SAVE_KEY) === null) g.localStorage.setItem(FIRST_SAVE_KEY, String(Date.now())); } catch (e) { /* a marker is a shortcut, never a promise */ } }
    function savedBefore() {
      try { if (g.localStorage.getItem(FIRST_SAVE_KEY) !== null) return true; } catch (e) { return true; }
      if (!rawFilesGone()) return true;
      if (readNote()) return true;
      return false;
    }
    // The first successful save is the moment this page has something to restore: it writes the marker and opens the database
    // if this load deferred it. A page that never saves never pays for the engine.
    try { if (g.Forge && g.Forge.events && typeof g.Forge.events.on === 'function') g.Forge.events.on('project:saved', function () { markFirstSave(); openNow(); }); } catch (e) { /* no bus is no reason to fail the boot */ }
    /** @type {any} */ (g).ForgeEnsurePersistence = openNow;
    if (savedBefore()) openNow();
    else { openGate(); settleStepsLauncher(null); }
    // A bound on the wait, not on the launcher's life: if either piece never settles, Steps keep the old adapter path.
    g.setTimeout(function () { settleStepsLauncher(null); }, 60000);
  }

  if (g.document && g.document.readyState === 'loading') g.document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
