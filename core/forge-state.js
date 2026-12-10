// core/forge-state.js
// Centralized application state store and UI panel/hook registries.
(function (root) {
  'use strict';

  const Forge = root.Forge;

  const state = {
    cfg: null,
    files: {},
    hist: [],
    snaps: [],
    mem: '',
    run: null,
    queue: { steps: [] },
    checkpoints: [],
    modelStats: {},
    heldPatch: null,
    ui: {
      activeTab: 'chat',
      activeFile: null,
      busy: false,
    },
    setFiles(nextFiles, reason = 'update') {
      state.files = Forge.security.sanitizeFilesMap(nextFiles);
      Forge.events.emit('files:changed', { count: Object.keys(state.files).length, reason });
      return state.files;
    },
    setHist(nextHist, reason = 'update') {
      state.hist = Forge.security.sanitizeHistList(nextHist);
      Forge.events.emit('hist:changed', { count: state.hist.length, reason });
      return state.hist;
    },
    setMem(nextMem) {
      state.mem = Forge.security.redactSecrets(String(nextMem || ''));
      Forge.events.emit('mem:changed', { length: state.mem.length });
      return state.mem;
    },
    setBusy(flag) {
      state.ui.busy = Boolean(flag);
      Forge.events.emit('ui:busy', { busy: state.ui.busy });
      return state.ui.busy;
    },
    setQueue(nextQueue, reason = 'update') {
      const q = nextQueue && Array.isArray(nextQueue.steps) ? nextQueue : { steps: [] };
      state.queue = q;
      Forge.events.emit('queue:changed', { total: q.steps.length, done: q.steps.filter(s => s.state === 'done').length, reason });
      return state.queue;
    },
    setCheckpoints(nextCheckpoints, reason = 'update') {
      state.checkpoints = Array.isArray(nextCheckpoints) ? nextCheckpoints.slice() : [];
      Forge.events.emit('checkpoints:changed', { count: state.checkpoints.length, reason });
      return state.checkpoints;
    },
    setActiveFile(path, reason = 'update') {
      state.ui.activeFile = path == null ? null : String(path);
      Forge.events.emit('ui:active-file', { activeFile: state.ui.activeFile, reason });
      return state.ui.activeFile;
    },
    setIde(nextIde, reason = 'update') {
      state.ide = nextIde || null;
      Forge.events.emit('ide:store', { present: Boolean(state.ide), reason });
      return state.ide;
    },
    setDiagnostics(nextDiagnostics, reason = 'update') {
      if (!state.ide) return null; // the IDE store installs it; until then there is nothing to attach to
      state.ide.diagnostics = Array.isArray(nextDiagnostics) ? nextDiagnostics.slice() : [];
      Forge.events.emit('ide:store-diagnostics', { count: state.ide.diagnostics.length, reason });
      return state.ide.diagnostics;
    },
    getSummary() {
      return {
        fileCount: Object.keys(state.files).length,
        histCount: state.hist.length,
        snapCount: state.snaps.length,
        checkpointCount: state.checkpoints.length,
        queueCount: state.queue && Array.isArray(state.queue.steps) ? state.queue.steps.length : 0,
        activeTab: state.ui.activeTab,
        busy: state.ui.busy,
      };
    },
  };

  // Ordered Settings panel registry (replaces fragile settings() monkey-patching)
  const settingsPanels = [];
  const ui = {
    registerSettingsPanel(id, order, renderFn) {
      if (typeof renderFn !== 'function') return;
      const idx = settingsPanels.findIndex(p => p.id === id);
      const entry = { id: String(id), order: Number(order) || 100, render: renderFn };
      if (idx >= 0) settingsPanels[idx] = entry;
      else settingsPanels.push(entry);
      settingsPanels.sort((a, b) => a.order - b.order);
    },
    getSettingsPanels() {
      return settingsPanels.slice();
    },
    renderSettingsPanels(container) {
      for (const panel of settingsPanels) {
        Forge.errors.safeTry(() => panel.render(container), 'SETTINGS_PANEL_ERROR', { panelId: panel.id });
      }
    },
  };

  // The write shim lives with the store, not with the facade: core/forge-v6-loader.js
  // is the last script the page loads, and the seed writes in app4/app7/app9 and
  // editor/editor-state.js run long before it. With no facade the shim calls the store
  // setter directly (the V5 path, unchanged); once forge.v6 is installed the same call
  // goes through the module's owned handle and its ownership check.
  if (typeof Forge.v6write !== 'function') {
    Forge.v6write = function (owner, method, value, reason) {
      if (method === 'replaceFiles' && typeof state.replaceFiles !== 'function') method = 'setFiles';
      const v6 = Forge.v6;
      if (v6 && typeof v6.ownerFor === 'function' && typeof state[method] === 'function') {
        const handle = v6.ownerFor(owner);
        if (handle && typeof handle[method] === 'function') return handle[method](value, reason);
      }
      return state[method](value, reason);
    };
  }

  Forge.state = state;
  Forge.ui = ui;
  Forge.ai = Forge.ai || {};
  Forge.preview = Forge.preview || {};
  Forge.workflow = Forge.workflow || {};

  Forge.modules.register('core/forge-state', {
    layer: 'core',
    responsibility: 'Centralized application state container and ordered UI panel registry',
    exports: ['Forge.state', 'Forge.ui', 'Forge.v6write'],
  });
})(typeof globalThis !== 'undefined' ? globalThis : window);
