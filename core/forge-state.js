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

  Forge.state = state;
  Forge.ui = ui;
  Forge.ai = Forge.ai || {};
  Forge.preview = Forge.preview || {};
  Forge.workflow = Forge.workflow || {};

  Forge.modules.register('core/forge-state', {
    layer: 'core',
    responsibility: 'Centralized application state container and ordered UI panel registry',
    exports: ['Forge.state', 'Forge.ui'],
  });
})(typeof globalThis !== 'undefined' ? globalThis : window);
