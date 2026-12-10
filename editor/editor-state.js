// editor/editor-state.js
// Centralized IDE workspace state: file tree, multi-tab management, unsaved draft tracking,
// cursor/viewState persistence, file/folder CRUD, and project-wide search & replace.
(function (root) {
  'use strict';

  const Forge = root.Forge;
  const PREFS_KEY = 'forge.ide.prefs';

  const DEFAULT_PREFS = {
    previewVisible: true,
    explorerVisible: true,
    diagnosticsVisible: true,
    minimap: false,
    explorerWidth: 236,
    previewWidth: 380,
    diagnosticsHeight: 156,
  };

  function loadPrefs() {
    const saved = Forge.storage.readJson(PREFS_KEY, null);
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) {
      return Object.assign({}, DEFAULT_PREFS);
    }
    return {
      previewVisible: saved.previewVisible !== false,
      explorerVisible: saved.explorerVisible !== false,
      diagnosticsVisible: saved.diagnosticsVisible !== false,
      minimap: Boolean(saved.minimap),
      explorerWidth: clampNum(saved.explorerWidth, 160, 420, DEFAULT_PREFS.explorerWidth),
      previewWidth: clampNum(saved.previewWidth, 240, 720, DEFAULT_PREFS.previewWidth),
      diagnosticsHeight: clampNum(saved.diagnosticsHeight, 96, 360, DEFAULT_PREFS.diagnosticsHeight),
    };
  }

  function clampNum(v, min, max, fallback) {
    const n = Number(v);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, Math.round(n)));
  }

  function getFilesMap() {
    if (typeof Forge.state.getFiles === 'function') return Forge.state.getFiles();
    return Forge.state.files || {};
  }

  function commitFilesMap(nextFiles, reason) {
    const sanitized = Forge.security.sanitizeFilesMap(nextFiles);
    // V6 (P1): file writes go through the typed-ownership path when the facade
    // is installed, so a non-owner cannot change the files map. V5 behavior and
    // the fallback below are unchanged (ADR-005).
    if (Forge.v6 && Forge.v6.ownedState) {
      return Forge.v6.ownedState.replaceFiles(sanitized, reason);
    }
    if (typeof Forge.state.replaceFiles === 'function') {
      return Forge.state.replaceFiles(sanitized, reason);
    }
    Forge.state.files = sanitized;
    if (typeof root.save === 'function') root.save();
    Forge.events.emit('files:changed', { count: Object.keys(sanitized).length, reason });
    return sanitized;
  }

  function validatePath(rawPath) {
    if (typeof rawPath !== 'string') return { ok: false, error: 'Path must be text.' };
    const normalized = rawPath
      .replace(/\\/g, '/')
      .replace(/[\u0000-\u001f\u007f]/g, '')
      .trim()
      .replace(/^\/+|\/+$/g, '')
      .replace(/\/{2,}/g, '/');
    if (!normalized) return { ok: false, error: 'Path cannot be empty.' };
    const parts = normalized.split('/');
    for (const seg of parts) {
      if (!seg || seg === '.' || seg === '..') {
        return { ok: false, error: 'Invalid path segment: ' + seg };
      }
      if (Forge.security.UNSAFE_KEYS.has(seg)) {
        return { ok: false, error: 'Reserved unsafe path segment: ' + seg };
      }
    }
    if (Forge.security.UNSAFE_KEYS.has(normalized)) {
      return { ok: false, error: 'Reserved unsafe path.' };
    }
    return { ok: true, path: normalized };
  }

  function detectLanguage(filePath) {
    const name = String(filePath || '').toLowerCase();
    const ext = name.includes('.') ? name.split('.').pop() : '';
    switch (ext) {
      case 'html':
      case 'htm':
        return 'html';
      case 'css':
      case 'scss':
      case 'less':
        return 'css';
      case 'js':
      case 'mjs':
      case 'cjs':
      case 'jsx':
        return 'javascript';
      case 'ts':
      case 'tsx':
        return 'typescript';
      case 'json':
        return 'json';
      case 'py':
        return 'python';
      case 'md':
      case 'markdown':
        return 'markdown';
      case 'xml':
      case 'svg':
        return 'xml';
      case 'yml':
      case 'yaml':
        return 'yaml';
      case 'sql':
        return 'sql';
      case 'sh':
      case 'bash':
        return 'shell';
      default:
        return 'plaintext';
    }
  }

  function createIdeState() {
    const prefs = loadPrefs();
    const ideState = {
      openTabs: [],
      activeFile: null,
      drafts: new Map(),
      dirtyFiles: new Set(),
      viewStates: new Map(),
      expandedFolders: new Set(),
      virtualFolders: new Set(),
      diagnostics: [],
      prefs,
    };

    function savePrefs() {
      Forge.storage.writeJson(PREFS_KEY, ideState.prefs);
    }

    function setPref(key, value) {
      if (!(key in DEFAULT_PREFS)) return;
      if (key === 'explorerWidth') ideState.prefs.explorerWidth = clampNum(value, 160, 420, DEFAULT_PREFS.explorerWidth);
      else if (key === 'previewWidth') ideState.prefs.previewWidth = clampNum(value, 240, 720, DEFAULT_PREFS.previewWidth);
      else if (key === 'diagnosticsHeight') ideState.prefs.diagnosticsHeight = clampNum(value, 96, 360, DEFAULT_PREFS.diagnosticsHeight);
      else ideState.prefs[key] = Boolean(value);
      savePrefs();
      Forge.events.emit('ide:prefs-changed', Object.assign({}, ideState.prefs));
    }

    function isDirty(path) {
      return ideState.dirtyFiles.has(path);
    }

    function hasUnsavedChanges() {
      return ideState.dirtyFiles.size > 0;
    }

    function getDirtyFiles() {
      return [...ideState.dirtyFiles];
    }

    function getContent(path) {
      if (!path) return '';
      if (ideState.drafts.has(path)) return ideState.drafts.get(path);
      const fm = getFilesMap();
      return typeof fm[path] === 'string' ? fm[path] : '';
    }

    function expandAncestors(filePath) {
      const parts = String(filePath || '').split('/');
      let cur = '';
      for (let i = 0; i < parts.length - 1; i++) {
        cur = cur ? cur + '/' + parts[i] : parts[i];
        ideState.expandedFolders.add(cur);
      }
    }

    function openFile(path, opts = {}) {
      const check = validatePath(path);
      if (!check.ok) return { ok: false, error: check.error };
      const p = check.path;
      const fm = getFilesMap();
      if (!(p in fm) && !ideState.drafts.has(p)) {
        return { ok: false, error: 'File does not exist: ' + p };
      }
      if (!ideState.openTabs.includes(p)) {
        ideState.openTabs.push(p);
      }
      if (!ideState.drafts.has(p)) {
        ideState.drafts.set(p, fm[p] ?? '');
      }
      expandAncestors(p);
      const prev = ideState.activeFile;
      ideState.activeFile = p;
      Forge.v6write('ui', 'setActiveFile', p);
      if (opts.line || opts.column) {
        const vs = ideState.viewStates.get(p) || {};
        vs.cursorLine = Math.max(1, Number(opts.line) || 1);
        vs.cursorColumn = Math.max(1, Number(opts.column) || 1);
        ideState.viewStates.set(p, vs);
      }
      Forge.events.emit('ide:file-opened', { path: p, previous: prev, line: opts.line, column: opts.column });
      Forge.events.emit('ide:tab-changed', { activeFile: p, openTabs: ideState.openTabs.slice() });
      return { ok: true, path: p };
    }

    function closeTab(path, opts = {}) {
      const idx = ideState.openTabs.indexOf(path);
      if (idx < 0) return { ok: false, cancelled: false };
      if (!opts.force && ideState.dirtyFiles.has(path)) {
        const askConfirm = typeof opts.confirmFn === 'function' ? opts.confirmFn : root.confirm;
        const ok = typeof askConfirm === 'function'
          ? askConfirm(`"${path}" has unsaved changes. Close anyway and discard edits?`)
          : false;
        if (!ok) {
          return { ok: false, cancelled: true };
        }
      }
      ideState.openTabs.splice(idx, 1);
      ideState.dirtyFiles.delete(path);
      ideState.drafts.delete(path);
      ideState.viewStates.delete(path);

      if (ideState.activeFile === path) {
        const next = ideState.openTabs[idx] || ideState.openTabs[idx - 1] || null;
        ideState.activeFile = next;
        Forge.v6write('ui', 'setActiveFile', next);
      }
      Forge.events.emit('ide:tab-closed', { path, activeFile: ideState.activeFile, openTabs: ideState.openTabs.slice() });
      Forge.events.emit('ide:dirty-changed', { dirtyFiles: getDirtyFiles() });
      return { ok: true, cancelled: false, activeFile: ideState.activeFile };
    }

    function updateDraft(path, nextContent) {
      const fm = getFilesMap();
      if (!path || !(path in fm)) return false;
      const value = String(nextContent ?? '');
      ideState.drafts.set(path, value);
      const wasDirty = ideState.dirtyFiles.has(path);
      const nowDirty = value !== fm[path];
      if (nowDirty) ideState.dirtyFiles.add(path);
      else ideState.dirtyFiles.delete(path);
      if (wasDirty !== nowDirty) {
        Forge.events.emit('ide:dirty-changed', { path, dirty: nowDirty, dirtyFiles: getDirtyFiles() });
      }
      Forge.events.emit('ide:draft-changed', { path, dirty: nowDirty });
      return true;
    }

    function saveFile(path = ideState.activeFile) {
      if (!path) return { ok: false, error: 'No active file.' };
      const fm = Object.assign({}, getFilesMap());
      if (!(path in fm)) return { ok: false, error: 'File not found: ' + path };
      const nextContent = ideState.drafts.has(path) ? ideState.drafts.get(path) : fm[path];
      fm[path] = String(nextContent ?? '');
      ideState.dirtyFiles.delete(path);
      commitFilesMap(fm, 'ide-save');
      if (typeof root.render === 'function') {
        Forge.errors.safeTry(() => root.render(), 'IDE_PREVIEW_RENDER_ERROR');
      }
      Forge.events.emit('ide:file-saved', { path, content: fm[path] });
      Forge.events.emit('ide:dirty-changed', { path, dirty: false, dirtyFiles: getDirtyFiles() });
      return { ok: true, path };
    }

    function saveAll() {
      const dirty = getDirtyFiles();
      if (!dirty.length) return { ok: true, count: 0, saved: [] };
      const fm = Object.assign({}, getFilesMap());
      const saved = [];
      for (const p of dirty) {
        if (!(p in fm)) continue;
        fm[p] = ideState.drafts.has(p) ? String(ideState.drafts.get(p)) : fm[p];
        ideState.dirtyFiles.delete(p);
        saved.push(p);
      }
      commitFilesMap(fm, 'ide-save-all');
      if (typeof root.render === 'function') {
        Forge.errors.safeTry(() => root.render(), 'IDE_PREVIEW_RENDER_ERROR');
      }
      for (const p of saved) {
        Forge.events.emit('ide:file-saved', { path: p, content: fm[p] });
      }
      Forge.events.emit('ide:dirty-changed', { dirtyFiles: getDirtyFiles() });
      return { ok: true, count: saved.length, saved };
    }

    function discardDraft(path = ideState.activeFile) {
      const fm = getFilesMap();
      if (!path || !(path in fm)) return false;
      ideState.drafts.set(path, fm[path]);
      ideState.dirtyFiles.delete(path);
      Forge.events.emit('ide:draft-discarded', { path, content: fm[path] });
      Forge.events.emit('ide:dirty-changed', { path, dirty: false, dirtyFiles: getDirtyFiles() });
      return true;
    }

    function setViewState(path, viewState) {
      if (!path || !viewState) return;
      const cur = ideState.viewStates.get(path) || {};
      ideState.viewStates.set(path, Object.assign({}, cur, viewState));
    }

    function getViewState(path) {
      return ideState.viewStates.get(path) || { cursorLine: 1, cursorColumn: 1, scrollTop: 0, monacoViewState: null };
    }

    function createFile(rawPath, content = '') {
      const check = validatePath(rawPath);
      if (!check.ok) return { ok: false, error: check.error };
      const p = check.path;
      const fm = Object.assign({}, getFilesMap());
      if (p in fm) return { ok: false, error: 'A file already exists at ' + p };
      // Prevent creating a file with the exact name of a non-empty folder
      const prefix = p + '/';
      if (Object.keys(fm).some(k => k.startsWith(prefix))) {
        return { ok: false, error: 'A folder already exists at ' + p };
      }
      fm[p] = String(content ?? '');
      ideState.drafts.set(p, fm[p]);
      ideState.dirtyFiles.delete(p);
      expandAncestors(p);
      commitFilesMap(fm, 'ide-create-file');
      openFile(p);
      Forge.events.emit('ide:tree-changed', { action: 'create-file', path: p });
      return { ok: true, path: p };
    }

    function createFolder(rawFolder) {
      const check = validatePath(rawFolder);
      if (!check.ok) return { ok: false, error: check.error };
      const folder = check.path;
      const fm = getFilesMap();
      if (folder in fm) return { ok: false, error: 'A file already exists at ' + folder };
      ideState.virtualFolders.add(folder);
      expandAncestors(folder + '/_');
      ideState.expandedFolders.add(folder);
      Forge.events.emit('ide:tree-changed', { action: 'create-folder', path: folder });
      return { ok: true, path: folder };
    }

    function renameEntry(rawOldPath, rawNewPath) {
      const oldChk = validatePath(rawOldPath);
      const newChk = validatePath(rawNewPath);
      if (!oldChk.ok) return { ok: false, error: oldChk.error };
      if (!newChk.ok) return { ok: false, error: newChk.error };
      const oldPath = oldChk.path;
      const newPath = newChk.path;
      if (oldPath === newPath) return { ok: true, path: newPath, renamed: [] };

      const fm = Object.assign({}, getFilesMap());
      const oldPrefix = oldPath + '/';
      const isFile = oldPath in fm;
      const childKeys = Object.keys(fm).filter(k => k.startsWith(oldPrefix));
      const isVirtualFolder = ideState.virtualFolders.has(oldPath) || [...ideState.virtualFolders].some(v => v.startsWith(oldPrefix));

      if (!isFile && !childKeys.length && !isVirtualFolder) {
        return { ok: false, error: 'Target does not exist: ' + oldPath };
      }
      if (isFile) {
        if (newPath in fm || Object.keys(fm).some(k => k.startsWith(newPath + '/'))) {
          return { ok: false, error: 'Destination already exists: ' + newPath };
        }
        const content = fm[oldPath];
        delete fm[oldPath];
        fm[newPath] = content;

        if (ideState.drafts.has(oldPath)) {
          ideState.drafts.set(newPath, ideState.drafts.get(oldPath));
          ideState.drafts.delete(oldPath);
        }
        if (ideState.dirtyFiles.has(oldPath)) {
          ideState.dirtyFiles.delete(oldPath);
          ideState.dirtyFiles.add(newPath);
        }
        if (ideState.viewStates.has(oldPath)) {
          ideState.viewStates.set(newPath, ideState.viewStates.get(oldPath));
          ideState.viewStates.delete(oldPath);
        }
        const tabIdx = ideState.openTabs.indexOf(oldPath);
        if (tabIdx >= 0) ideState.openTabs[tabIdx] = newPath;
        if (ideState.activeFile === oldPath) {
          ideState.activeFile = newPath;
          Forge.v6write('ui', 'setActiveFile', newPath);
        }
        expandAncestors(newPath);
        commitFilesMap(fm, 'ide-rename-file');
        Forge.events.emit('ide:entry-renamed', { type: 'file', oldPath, newPath, pairs: [[oldPath, newPath]] });
        Forge.events.emit('ide:tree-changed', { action: 'rename', oldPath, newPath });
        return { ok: true, path: newPath, renamed: [[oldPath, newPath]] };
      }

      // Folder rename
      if (newPath in fm) return { ok: false, error: 'A file already exists at ' + newPath };
      const pairs = [];
      for (const k of childKeys) {
        const dst = newPath + '/' + k.slice(oldPrefix.length);
        if (dst in fm && !dst.startsWith(oldPrefix)) {
          return { ok: false, error: 'Destination conflict: ' + dst };
        }
        pairs.push([k, dst]);
      }
      for (const [src, dst] of pairs) {
        fm[dst] = fm[src];
        delete fm[src];
        if (ideState.drafts.has(src)) {
          ideState.drafts.set(dst, ideState.drafts.get(src));
          ideState.drafts.delete(src);
        }
        if (ideState.dirtyFiles.has(src)) {
          ideState.dirtyFiles.delete(src);
          ideState.dirtyFiles.add(dst);
        }
        if (ideState.viewStates.has(src)) {
          ideState.viewStates.set(dst, ideState.viewStates.get(src));
          ideState.viewStates.delete(src);
        }
        const tIdx = ideState.openTabs.indexOf(src);
        if (tIdx >= 0) ideState.openTabs[tIdx] = dst;
        if (ideState.activeFile === src) {
          ideState.activeFile = dst;
          Forge.v6write('ui', 'setActiveFile', dst);
        }
      }
      const nextVirtual = new Set();
      for (const vf of ideState.virtualFolders) {
        if (vf === oldPath) nextVirtual.add(newPath);
        else if (vf.startsWith(oldPrefix)) nextVirtual.add(newPath + '/' + vf.slice(oldPrefix.length));
        else nextVirtual.add(vf);
      }
      ideState.virtualFolders = nextVirtual;
      if (ideState.expandedFolders.has(oldPath)) {
        ideState.expandedFolders.delete(oldPath);
        ideState.expandedFolders.add(newPath);
      }
      expandAncestors(newPath + '/_');
      commitFilesMap(fm, 'ide-rename-folder');
      Forge.events.emit('ide:entry-renamed', { type: 'folder', oldPath, newPath, pairs });
      Forge.events.emit('ide:tree-changed', { action: 'rename-folder', oldPath, newPath });
      return { ok: true, path: newPath, renamed: pairs };
    }

    function deleteEntry(rawPath, opts = {}) {
      const check = validatePath(rawPath);
      if (!check.ok) return { ok: false, error: check.error };
      const target = check.path;
      const fm = Object.assign({}, getFilesMap());
      const prefix = target + '/';
      const isFile = target in fm;
      const childKeys = Object.keys(fm).filter(k => k.startsWith(prefix));
      const hasVirtual = ideState.virtualFolders.has(target) || [...ideState.virtualFolders].some(v => v.startsWith(prefix));
      if (!isFile && !childKeys.length && !hasVirtual) {
        return { ok: false, error: 'Entry not found: ' + target };
      }

      const askConfirm = typeof opts.confirmFn === 'function' ? opts.confirmFn : root.confirm;
      const msg = isFile
        ? `Delete file "${target}"? This removes it from the project.`
        : `Delete folder "${target}" and its ${childKeys.length} file(s)?`;
      const confirmed = opts.force ? true : (typeof askConfirm === 'function' ? askConfirm(msg) : false);
      if (!confirmed) {
        return { ok: false, cancelled: true };
      }

      const removed = [];
      if (isFile) {
        delete fm[target];
        removed.push(target);
      }
      for (const k of childKeys) {
        delete fm[k];
        removed.push(k);
      }
      for (const vf of [...ideState.virtualFolders]) {
        if (vf === target || vf.startsWith(prefix)) ideState.virtualFolders.delete(vf);
      }
      for (const r of removed) {
        ideState.dirtyFiles.delete(r);
        ideState.drafts.delete(r);
        ideState.viewStates.delete(r);
        const idx = ideState.openTabs.indexOf(r);
        if (idx >= 0) ideState.openTabs.splice(idx, 1);
      }
      if (removed.includes(ideState.activeFile)) {
        ideState.activeFile = ideState.openTabs[0] || Object.keys(fm)[0] || null;
        Forge.v6write('ui', 'setActiveFile', ideState.activeFile);
      }
      commitFilesMap(fm, 'ide-delete');
      Forge.events.emit('ide:entry-deleted', { target, removed });
      Forge.events.emit('ide:tree-changed', { action: 'delete', path: target, removed });
      Forge.events.emit('ide:dirty-changed', { dirtyFiles: getDirtyFiles() });
      return { ok: true, cancelled: false, removed };
    }

    function toggleFolder(folderPath) {
      if (ideState.expandedFolders.has(folderPath)) ideState.expandedFolders.delete(folderPath);
      else ideState.expandedFolders.add(folderPath);
      Forge.events.emit('ide:tree-changed', { action: 'toggle-folder', path: folderPath });
    }

    function buildTree() {
      const fm = getFilesMap();
      const rootNode = { type: 'folder', name: '', path: '', children: [] };
      const folderMap = new Map([['', rootNode]]);

      function ensureFolder(folderPath) {
        if (!folderPath) return rootNode;
        if (folderMap.has(folderPath)) return folderMap.get(folderPath);
        const parts = folderPath.split('/');
        let curPath = '';
        let parent = rootNode;
        for (const seg of parts) {
          curPath = curPath ? curPath + '/' + seg : seg;
          if (!folderMap.has(curPath)) {
            const node = {
              type: 'folder',
              name: seg,
              path: curPath,
              expanded: ideState.expandedFolders.has(curPath),
              children: [],
            };
            folderMap.set(curPath, node);
            parent.children.push(node);
          }
          parent = folderMap.get(curPath);
        }
        return parent;
      }

      for (const vf of ideState.virtualFolders) {
        ensureFolder(vf);
      }
      for (const filePath of Object.keys(fm)) {
        const parts = filePath.split('/');
        const name = parts.pop();
        const dirPath = parts.join('/');
        const parent = ensureFolder(dirPath);
        parent.children.push({
          type: 'file',
          name,
          path: filePath,
          dirty: ideState.dirtyFiles.has(filePath),
          language: detectLanguage(filePath),
        });
      }

      function sortNode(node) {
        node.children.sort((a, b) => {
          if (a.type !== b.type) return a.type === 'folder' ? -1 : 1;
          return a.name.localeCompare(b.name);
        });
        for (const c of node.children) {
          if (c.type === 'folder') sortNode(c);
        }
      }
      sortNode(rootNode);
      return rootNode.children;
    }

    function compileSearchRegex(query, opts = {}) {
      if (!query) return null;
      const flags = opts.caseSensitive ? 'g' : 'gi';
      if (opts.regex) {
        try {
          return new RegExp(query, flags);
        } catch (err) {
          Forge.errors.record(err, 'IDE_SEARCH_REGEX_ERROR', { query });
          return null;
        }
      }
      const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const source = opts.wholeWord ? `\\b${escaped}\\b` : escaped;
      return new RegExp(source, flags);
    }

    function searchProject(query, opts = {}) {
      const re = compileSearchRegex(query, opts);
      if (!re) return [];
      const fm = getFilesMap();
      const allPaths = Object.keys(fm).sort();
      const scopePaths = opts.filePath ? allPaths.filter(p => p === opts.filePath) : allPaths;
      const results = [];
      const maxMatches = opts.maxMatches || 300;

      for (const filePath of scopePaths) {
        const text = getContent(filePath);
        const lines = text.split('\n');
        for (let i = 0; i < lines.length; i++) {
          const lineText = lines[i];
          re.lastIndex = 0;
          let m;
          while ((m = re.exec(lineText)) !== null) {
            results.push({
              file: filePath,
              line: i + 1,
              column: m.index + 1,
              matchText: m[0],
              preview: lineText.trim().slice(0, 140),
            });
            if (results.length >= maxMatches) return results;
            if (m[0].length === 0) re.lastIndex++;
          }
        }
      }
      return results;
    }

    function replaceInFile(filePath, query, replacement, opts = {}) {
      const re = compileSearchRegex(query, opts);
      if (!re) return { ok: false, count: 0, error: 'Invalid search query.' };
      const fm = getFilesMap();
      if (!(filePath in fm)) return { ok: false, count: 0, error: 'File not found.' };
      const current = getContent(filePath);
      let count = 0;
      const next = current.replace(re, (...args) => {
        count++;
        return opts.regex ? String(replacement ?? '') : String(replacement ?? '');
      });
      if (count > 0) {
        if (opts.saveImmediately) {
          const copy = Object.assign({}, fm, { [filePath]: next });
          ideState.drafts.set(filePath, next);
          ideState.dirtyFiles.delete(filePath);
          commitFilesMap(copy, 'ide-replace');
          Forge.events.emit('ide:file-saved', { path: filePath, content: next });
        } else {
          if (!ideState.openTabs.includes(filePath)) ideState.openTabs.push(filePath);
          updateDraft(filePath, next);
        }
      }
      return { ok: true, file: filePath, count };
    }

    function replaceAllInProject(query, replacement, opts = {}) {
      const matches = searchProject(query, opts);
      if (!matches.length) return { ok: true, cancelled: false, filesChanged: 0, replacements: 0 };
      const affectedFiles = [...new Set(matches.map(m => m.file))];

      if (!opts.force) {
        const askConfirm = typeof opts.confirmFn === 'function' ? opts.confirmFn : root.confirm;
        const confirmed = typeof askConfirm === 'function'
          ? askConfirm(`Replace ${matches.length} occurrence(s) across ${affectedFiles.length} file(s)?`)
          : false;
        if (!confirmed) return { ok: false, cancelled: true, filesChanged: 0, replacements: 0 };
      }

      const re = compileSearchRegex(query, opts);
      if (!re) return { ok: false, cancelled: false, error: 'Invalid search query.', filesChanged: 0, replacements: 0 };
      const fm = Object.assign({}, getFilesMap());
      let totalReplacements = 0;
      let filesChanged = 0;

      for (const filePath of affectedFiles) {
        const current = getContent(filePath);
        let count = 0;
        const next = current.replace(re, () => {
          count++;
          return String(replacement ?? '');
        });
        if (count > 0) {
          filesChanged++;
          totalReplacements += count;
          fm[filePath] = next;
          ideState.drafts.set(filePath, next);
          ideState.dirtyFiles.delete(filePath);
        }
      }
      if (filesChanged > 0) {
        commitFilesMap(fm, 'ide-replace-all');
        if (typeof root.render === 'function') {
          Forge.errors.safeTry(() => root.render(), 'IDE_PREVIEW_RENDER_ERROR');
        }
        Forge.events.emit('ide:replace-all', { filesChanged, replacements: totalReplacements });
        Forge.events.emit('ide:dirty-changed', { dirtyFiles: getDirtyFiles() });
      }
      return { ok: true, cancelled: false, filesChanged, replacements: totalReplacements };
    }

    function syncFromFiles(preferredFile) {
      const fm = getFilesMap();
      const keys = Object.keys(fm);

      // Clean tabs for files that no longer exist unless dirty
      ideState.openTabs = ideState.openTabs.filter(p => p in fm || ideState.dirtyFiles.has(p));
      for (const p of [...ideState.drafts.keys()]) {
        if (!(p in fm) && !ideState.dirtyFiles.has(p)) {
          ideState.drafts.delete(p);
        } else if (p in fm && !ideState.dirtyFiles.has(p)) {
          ideState.drafts.set(p, fm[p]);
        }
      }

      if (preferredFile && preferredFile in fm) {
        if (!ideState.openTabs.includes(preferredFile)) ideState.openTabs.push(preferredFile);
        ideState.activeFile = preferredFile;
      } else if (ideState.activeFile && (ideState.activeFile in fm || ideState.dirtyFiles.has(ideState.activeFile))) {
        if (!ideState.openTabs.includes(ideState.activeFile)) ideState.openTabs.push(ideState.activeFile);
      } else if (ideState.openTabs.length) {
        ideState.activeFile = ideState.openTabs[0];
      } else if (keys.length) {
        const initial = fm['index.html'] != null ? 'index.html' : keys[0];
        ideState.openTabs.push(initial);
        ideState.drafts.set(initial, fm[initial]);
        ideState.activeFile = initial;
        expandAncestors(initial);
      } else {
        ideState.activeFile = null;
      }

      Forge.v6write('ui', 'setActiveFile', ideState.activeFile);
      Forge.events.emit('ide:synced', { activeFile: ideState.activeFile, openTabs: ideState.openTabs.slice() });
    }

    // Listen to project-level events so AI builds / undo / checkpoints / resets stay synchronized
    Forge.events.on('project:saved', () => syncFromFiles());
    Forge.events.on('files:changed', payload => {
      if (!payload || (payload.reason !== 'ide-save' && payload.reason !== 'ide-save-all' && payload.reason !== 'ide-replace-all')) {
        syncFromFiles();
      }
    });
    Forge.events.on('project:cleared', () => {
      ideState.openTabs = [];
      ideState.activeFile = null;
      ideState.drafts.clear();
      ideState.dirtyFiles.clear();
      ideState.viewStates.clear();
      ideState.virtualFolders.clear();
      ideState.diagnostics = [];
      Forge.v6write('ui', 'setActiveFile', null);
      Forge.events.emit('ide:synced', { activeFile: null, openTabs: [] });
    });

    return {
      raw: ideState,
      validatePath,
      detectLanguage,
      setPref,
      getPrefs: () => Object.assign({}, ideState.prefs),
      isDirty,
      hasUnsavedChanges,
      getDirtyFiles,
      getContent,
      getOpenTabs: () => ideState.openTabs.slice(),
      getActiveFile: () => ideState.activeFile,
      openFile,
      closeTab,
      updateDraft,
      saveFile,
      saveAll,
      discardDraft,
      setViewState,
      getViewState,
      createFile,
      createFolder,
      renameEntry,
      deleteEntry,
      toggleFolder,
      buildTree,
      searchProject,
      replaceInFile,
      replaceAllInProject,
      syncFromFiles,
    };
  }

  Forge.ide = Forge.ide || {};
  const workspace = createIdeState();
  Forge.ide.workspace = workspace;
  Forge.v6write('ide', 'setIde', workspace.raw);

  Forge.modules.register('editor/editor-state', {
    layer: 'ide',
    responsibility: 'IDE workspace state: tabs, unsaved drafts, viewState memory, file/folder CRUD, project search/replace',
    exports: ['Forge.ide.workspace', 'Forge.state.ide'],
  });
})(typeof globalThis !== 'undefined' ? globalThis : window);
