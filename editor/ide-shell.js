// editor/ide-shell.js
// Professional IDE workbench mounted inside #t-code: File Explorer, Multi-Tab Bar,
// Monaco Editor host, Search & Replace, Diagnostics bottom panel, and Resizable Sandboxed Preview.
(function (root) {
  'use strict';

  const Forge = root.Forge;

  function mountIdeShell() {
    const tCode = Forge.dom.$('#t-code');
    if (!tCode) return null;

    const ws = Forge.ide.workspace;
    const diag = Forge.ide.diagnostics;
    const ed = Forge.ide.editor;

    let shell = Forge.dom.$('#ide-shell');
    if (shell) return Forge.ide;

    tCode.classList.add('ide-ready');

    shell = root.document.createElement('div');
    shell.id = 'ide-shell';

    // ---- Top Toolbar ----
    const toolbar = root.document.createElement('div');
    toolbar.id = 'ide-toolbar';

    const btnSidebar = makeBtn('Explorer', 'ide-btn-explorer', 'Toggle Explorer / Search sidebar');
    const btnNewFile = makeBtn('+ File', 'ide-btn-new-file', 'Create new file');
    const btnNewFolder = makeBtn('+ Folder', 'ide-btn-new-folder', 'Create new folder');
    const btnSave = makeBtn('Save', 'ide-btn-save', 'Save current file (Ctrl+S)', 'pri');
    const btnSaveAll = makeBtn('Save All', 'ide-btn-save-all', 'Save all modified files');
    const btnUndo = makeBtn('Undo', 'ide-btn-undo', 'Undo');
    const btnRedo = makeBtn('Redo', 'ide-btn-redo', 'Redo');
    const btnFormat = makeBtn('Format', 'ide-btn-format', 'Format document (Shift+Alt+F)');
    const btnFind = makeBtn('Find', 'ide-btn-find', 'Find in file (Ctrl+F)');
    const btnGoto = makeBtn('Go to Line', 'ide-btn-goto', 'Go to line (Ctrl+G)');
    const btnFold = makeBtn('Fold', 'ide-btn-fold', 'Toggle fold all');
    const btnMinimap = makeBtn('Minimap', 'ide-btn-minimap', 'Toggle minimap');
    const btnDeps = makeBtn('Check Deps', 'ide-btn-deps', 'Check package.json / requirements.txt');
    const btnZip = makeBtn('.zip', 'ide-btn-zip', 'Download project .zip');
    const btnPreview = makeBtn('Preview', 'ide-btn-preview', 'Toggle live preview split');

    const spacer = root.document.createElement('span');
    spacer.className = 'ide-spacer';

    const statusMeta = root.document.createElement('span');
    statusMeta.id = 'ide-status-meta';
    statusMeta.className = 'ide-meta';
    statusMeta.textContent = 'No file open';

    toolbar.append(
      btnSidebar,
      btnNewFile,
      btnNewFolder,
      btnSave,
      btnSaveAll,
      btnUndo,
      btnRedo,
      btnFormat,
      btnFind,
      btnGoto,
      btnFold,
      btnMinimap,
      btnDeps,
      btnZip,
      spacer,
      statusMeta,
      btnPreview
    );

    // ---- Main Workspace Grid ----
    const workspaceEl = root.document.createElement('div');
    workspaceEl.id = 'ide-workspace';

    // 1. Sidebar (Explorer + Project Search)
    const sidebar = root.document.createElement('aside');
    sidebar.id = 'ide-sidebar';

    const sideTabs = root.document.createElement('div');
    sideTabs.className = 'ide-side-tabs';
    const tabExplorer = makeBtn('Explorer', 'ide-side-tab-explorer');
    tabExplorer.classList.add('on');
    const tabSearch = makeBtn('Search', 'ide-side-tab-search');
    sideTabs.append(tabExplorer, tabSearch);

    const explorerPane = root.document.createElement('div');
    explorerPane.id = 'ide-explorer';
    explorerPane.className = 'ide-side-pane on';

    const searchPane = root.document.createElement('div');
    searchPane.id = 'ide-search';
    searchPane.className = 'ide-side-pane';

    const searchForm = root.document.createElement('div');
    searchForm.className = 'ide-search-form';
    const searchInput = root.document.createElement('input');
    searchInput.id = 'ide-search-in';
    searchInput.placeholder = 'Search in project...';
    const replaceInput = root.document.createElement('input');
    replaceInput.id = 'ide-replace-in';
    replaceInput.placeholder = 'Replace with...';

    const searchOpts = root.document.createElement('div');
    searchOpts.className = 'ide-search-opts';
    const caseChk = root.document.createElement('input');
    caseChk.type = 'checkbox';
    caseChk.id = 'ide-search-case';
    const caseLbl = root.document.createElement('label');
    caseLbl.append(caseChk, ' Aa');
    const regexChk = root.document.createElement('input');
    regexChk.type = 'checkbox';
    regexChk.id = 'ide-search-regex';
    const regexLbl = root.document.createElement('label');
    regexLbl.append(regexChk, ' .*');
    const btnRunSearch = makeBtn('Find', 'ide-btn-run-search');
    const btnReplaceOne = makeBtn('Replace File', 'ide-btn-replace-file');
    const btnReplaceAll = makeBtn('Replace All', 'ide-btn-replace-all');
    searchOpts.append(caseLbl, regexLbl, btnRunSearch, btnReplaceOne, btnReplaceAll);

    const searchCount = root.document.createElement('div');
    searchCount.id = 'ide-search-count';
    searchCount.className = 'ide-meta';
    searchCount.textContent = '';

    const searchResults = root.document.createElement('div');
    searchResults.id = 'ide-search-results';

    searchForm.append(searchInput, replaceInput, searchOpts, searchCount);
    searchPane.append(searchForm, searchResults);
    sidebar.append(sideTabs, explorerPane, searchPane);

    // Resizer Left
    const resizerLeft = root.document.createElement('div');
    resizerLeft.className = 'ide-resizer-v';
    resizerLeft.id = 'ide-resizer-left';

    // 2. Center Column (Tabs + Inline Prompt + Editor + Diagnostics)
    const center = root.document.createElement('div');
    center.id = 'ide-center';

    const tabsBar = root.document.createElement('div');
    tabsBar.id = 'ide-tabs';

    const inlinePrompt = root.document.createElement('div');
    inlinePrompt.id = 'ide-inline-prompt';
    inlinePrompt.style.display = 'none';
    const promptLbl = root.document.createElement('span');
    promptLbl.className = 'ide-meta';
    const promptInput = root.document.createElement('input');
    promptInput.id = 'ide-prompt-input';
    const promptOk = makeBtn('Confirm', 'ide-prompt-ok', '', 'pri');
    const promptCancel = makeBtn('Cancel', 'ide-prompt-cancel');
    inlinePrompt.append(promptLbl, promptInput, promptOk, promptCancel);

    const editorHost = root.document.createElement('div');
    editorHost.id = 'ide-editor-host';

    const resizerDiag = root.document.createElement('div');
    resizerDiag.className = 'ide-resizer-h';
    resizerDiag.id = 'ide-resizer-diag';

    const diagPanel = root.document.createElement('div');
    diagPanel.id = 'ide-diagnostics';

    const diagHeader = root.document.createElement('div');
    diagHeader.className = 'ide-panel-hd';
    const diagTitle = root.document.createElement('b');
    diagTitle.textContent = 'Diagnostics';
    const diagCounts = root.document.createElement('span');
    diagCounts.id = 'ide-diag-counts';
    diagCounts.className = 'ide-meta';
    diagCounts.textContent = '0 errors · 0 warnings';

    const diagFilterAll = makeBtn('All', 'ide-diag-all');
    diagFilterAll.classList.add('on');
    const diagFilterErr = makeBtn('Errors', 'ide-diag-err');
    const diagFilterWarn = makeBtn('Warnings', 'ide-diag-warn');
    const diagCheckBtn = makeBtn('Run Check', 'ide-diag-run');
    const diagToggleBtn = makeBtn('Hide', 'ide-diag-toggle');
    const diagSpacer = root.document.createElement('span');
    diagSpacer.className = 'ide-spacer';
    diagHeader.append(
      diagTitle,
      diagCounts,
      diagFilterAll,
      diagFilterErr,
      diagFilterWarn,
      diagSpacer,
      diagCheckBtn,
      diagToggleBtn
    );

    const diagList = root.document.createElement('div');
    diagList.id = 'ide-diag-list';
    diagPanel.append(diagHeader, diagList);

    center.append(tabsBar, inlinePrompt, editorHost, resizerDiag, diagPanel);

    // Resizer Right
    const resizerRight = root.document.createElement('div');
    resizerRight.className = 'ide-resizer-v';
    resizerRight.id = 'ide-resizer-right';

    // 3. Right Preview Panel
    const previewPane = root.document.createElement('aside');
    previewPane.id = 'ide-preview';
    const prevHd = root.document.createElement('div');
    prevHd.className = 'ide-panel-hd';
    const prevTitle = root.document.createElement('b');
    prevTitle.textContent = 'Preview';
    const prevReload = makeBtn('Reload', 'ide-prev-reload');
    const prevRunPy = makeBtn('Run Python', 'ide-prev-runpy');
    prevRunPy.style.display = 'none';
    const prevSpacer = root.document.createElement('span');
    prevSpacer.className = 'ide-spacer';
    prevHd.append(prevTitle, prevSpacer, prevRunPy, prevReload);

    let prevFrame = root.document.createElement('iframe');
    prevFrame.id = 'ide-prev-frame';
    prevFrame.setAttribute('sandbox', 'allow-scripts allow-modals allow-forms allow-pointer-lock');
    prevFrame.setAttribute('referrerpolicy', 'no-referrer');

    const prevPyOut = root.document.createElement('pre');
    prevPyOut.id = 'ide-pyout';
    prevPyOut.style.display = 'none';

    previewPane.append(prevHd, prevFrame, prevPyOut);

    workspaceEl.append(sidebar, resizerLeft, center, resizerRight, previewPane);
    shell.append(toolbar, workspaceEl);
    tCode.appendChild(shell);

    // Helper for buttons
    function makeBtn(label, id, title = '', cls = '') {
      const b = root.document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      if (id) b.id = id;
      if (title) b.title = title;
      if (cls) b.className = cls;
      return b;
    }

    // ---- Inline Prompt Helper (no window.prompt dependency) ----
    let pendingPromptCb = null;
    function openInlinePrompt(labelText, initialValue, cb) {
      pendingPromptCb = cb;
      promptLbl.textContent = labelText;
      promptInput.value = initialValue || '';
      inlinePrompt.style.display = 'flex';
      promptInput.focus();
      if (typeof promptInput.select === 'function') promptInput.select();
    }
    function closeInlinePrompt() {
      inlinePrompt.style.display = 'none';
      pendingPromptCb = null;
    }
    promptOk.onclick = () => {
      const val = promptInput.value.trim();
      const cb = pendingPromptCb;
      closeInlinePrompt();
      if (cb && val) cb(val);
    };
    promptCancel.onclick = closeInlinePrompt;
    promptInput.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); promptOk.click(); }
      else if (e.key === 'Escape') { e.preventDefault(); closeInlinePrompt(); }
    });

    // ---- Layout & Preferences ----
    let folded = false;
    let diagFilter = 'all';
    let lastCursor = { lineNumber: 1, column: 1 };

    function applyPrefs() {
      const p = ws.getPrefs();
      sidebar.style.width = p.explorerWidth + 'px';
      sidebar.style.display = p.explorerVisible ? 'flex' : 'none';
      resizerLeft.style.display = p.explorerVisible ? 'block' : 'none';

      previewPane.style.width = p.previewWidth + 'px';
      previewPane.style.display = p.previewVisible ? 'flex' : 'none';
      resizerRight.style.display = p.previewVisible ? 'block' : 'none';

      diagPanel.style.height = p.diagnosticsVisible ? p.diagnosticsHeight + 'px' : '32px';
      diagList.style.display = p.diagnosticsVisible ? 'block' : 'none';
      diagToggleBtn.textContent = p.diagnosticsVisible ? 'Hide' : 'Show';

      btnSidebar.classList.toggle('on', p.explorerVisible);
      btnPreview.classList.toggle('on', p.previewVisible);
      btnMinimap.classList.toggle('on', p.minimap);
      ed.setMinimap(p.minimap);
      ed.layout();
    }

    // ---- Render Explorer Tree ----
    function renderExplorer() {
      explorerPane.textContent = '';
      const tree = ws.buildTree();
      const active = ws.getActiveFile();

      if (!tree.length) {
        const empty = root.document.createElement('div');
        empty.className = 'ide-empty';
        empty.textContent = 'No files in project yet. Create a file or build with Forge.';
        explorerPane.appendChild(empty);
        return;
      }

      const list = root.document.createElement('div');
      list.className = 'ide-tree';

      function renderNodes(nodes, depth) {
        for (const node of nodes) {
          const row = root.document.createElement('div');
          row.className = 'ide-tree-row' + (node.type === 'file' && node.path === active ? ' on' : '');
          row.style.paddingLeft = (8 + depth * 14) + 'px';

          const mainBtn = root.document.createElement('button');
          mainBtn.type = 'button';
          mainBtn.className = 'ide-tree-label';
          if (node.type === 'folder') {
            mainBtn.textContent = (node.expanded ? '▾ ' : '▸ ') + node.name + '/';
            mainBtn.onclick = () => ws.toggleFolder(node.path);
          } else {
            mainBtn.textContent = node.name + (node.dirty ? ' ●' : '');
            if (node.dirty) row.classList.add('dirty');
            mainBtn.onclick = () => {
              ws.openFile(node.path);
              if (!ws.getPrefs().explorerVisible) applyPrefs();
            };
          }

          const actions = root.document.createElement('span');
          actions.className = 'ide-tree-actions';

          if (node.type === 'folder') {
            const addHere = makeBtn('+', '', 'New file inside ' + node.path);
            addHere.onclick = ev => {
              ev.stopPropagation();
              openInlinePrompt('New file path:', node.path + '/', newPath => {
                const r = ws.createFile(newPath, '');
                if (!r.ok && typeof root.alert === 'function') root.alert(r.error);
              });
            };
            actions.appendChild(addHere);
          }

          const renBtn = makeBtn('Ren', '', 'Rename ' + node.path);
          renBtn.onclick = ev => {
            ev.stopPropagation();
            openInlinePrompt('Rename to:', node.path, nextPath => {
              const r = ws.renameEntry(node.path, nextPath);
              if (!r.ok && typeof root.alert === 'function') root.alert(r.error);
            });
          };

          const delBtn = makeBtn('Del', '', 'Delete ' + node.path);
          delBtn.onclick = ev => {
            ev.stopPropagation();
            ws.deleteEntry(node.path);
          };

          actions.append(renBtn, delBtn);
          row.append(mainBtn, actions);
          list.appendChild(row);

          if (node.type === 'folder' && node.expanded && node.children.length) {
            renderNodes(node.children, depth + 1);
          }
        }
      }

      renderNodes(tree, 0);
      explorerPane.appendChild(list);
    }

    // ---- Render Tabs Bar ----
    function renderTabs() {
      tabsBar.textContent = '';
      const openTabs = ws.getOpenTabs();
      const active = ws.getActiveFile();

      if (!openTabs.length) {
        const hint = root.document.createElement('span');
        hint.className = 'ide-meta';
        hint.style.padding = '6px 10px';
        hint.textContent = 'Open a file from the Explorer or create a new one.';
        tabsBar.appendChild(hint);
        return;
      }

      for (const filePath of openTabs) {
        const dirty = ws.isDirty(filePath);
        const tab = root.document.createElement('div');
        tab.className = 'ide-tab' + (filePath === active ? ' on' : '') + (dirty ? ' dirty' : '');
        tab.setAttribute('data-path', filePath);

        const openBtn = root.document.createElement('button');
        openBtn.type = 'button';
        openBtn.className = 'ide-tab-btn';
        openBtn.title = filePath;
        const baseName = filePath.split('/').pop();
        openBtn.textContent = baseName + (dirty ? ' ●' : '');
        openBtn.onclick = () => ws.openFile(filePath);

        const closeBtn = root.document.createElement('button');
        closeBtn.type = 'button';
        closeBtn.className = 'ide-tab-close';
        closeBtn.title = 'Close ' + filePath;
        closeBtn.textContent = '×';
        closeBtn.onclick = ev => {
          ev.stopPropagation();
          ws.closeTab(filePath);
        };

        tab.append(openBtn, closeBtn);
        tabsBar.appendChild(tab);
      }
    }

    // ---- Render Status Metadata ----
    function renderStatusMeta() {
      const active = ws.getActiveFile();
      if (!active) {
        statusMeta.textContent = 'No file open';
        btnSave.disabled = true;
        btnSaveAll.disabled = !ws.hasUnsavedChanges();
        return;
      }
      const lang = ws.detectLanguage(active);
      const dirty = ws.isDirty(active);
      statusMeta.textContent = `Ln ${lastCursor.lineNumber}, Col ${lastCursor.column} · ${lang} · ${dirty ? 'Unsaved' : 'Saved'}`;
      btnSave.disabled = !dirty;
      btnSaveAll.disabled = !ws.hasUnsavedChanges();
    }

    // ---- Render Diagnostics ----
    function renderDiagnostics() {
      const summary = diag.getSummary();
      diagCounts.textContent = `${summary.errors} error${summary.errors === 1 ? '' : 's'} · ${summary.warnings} warning${summary.warnings === 1 ? '' : 's'}`;
      diagFilterAll.classList.toggle('on', diagFilter === 'all');
      diagFilterErr.classList.toggle('on', diagFilter === 'error');
      diagFilterWarn.classList.toggle('on', diagFilter === 'warning');

      diagList.textContent = '';
      const filtered = summary.items.filter(item => diagFilter === 'all' || item.severity === diagFilter);
      if (!filtered.length) {
        const clean = root.document.createElement('div');
        clean.className = 'ide-empty';
        clean.textContent = summary.total
          ? 'No diagnostics match this filter.'
          : 'No syntax or runtime issues detected.';
        diagList.appendChild(clean);
        return;
      }

      for (const item of filtered) {
        const row = root.document.createElement('button');
        row.type = 'button';
        row.className = 'ide-diag-row ' + item.severity;
        row.onclick = () => ed.goToLocation(item.file, item.line, item.column);

        const sev = root.document.createElement('span');
        sev.className = 'ide-diag-sev';
        sev.textContent = item.severity === 'error' ? 'ERROR' : item.severity === 'warning' ? 'WARN' : 'INFO';

        const msg = root.document.createElement('span');
        msg.className = 'ide-diag-msg';
        msg.textContent = item.message;

        const loc = root.document.createElement('span');
        loc.className = 'ide-diag-loc';
        loc.textContent = `${item.file}:${item.line}:${item.column} · ${item.source}`;

        row.append(sev, msg, loc);
        diagList.appendChild(row);
      }
    }

    // ---- Project Search & Replace UI ----
    function runProjectSearch() {
      const q = searchInput.value;
      searchResults.textContent = '';
      if (!q) {
        searchCount.textContent = '';
        return;
      }
      const matches = ws.searchProject(q, {
        caseSensitive: caseChk.checked,
        regex: regexChk.checked,
      });
      const fileCount = new Set(matches.map(m => m.file)).size;
      searchCount.textContent = `${matches.length} result(s) in ${fileCount} file(s)`;

      if (!matches.length) {
        const empty = root.document.createElement('div');
        empty.className = 'ide-empty';
        empty.textContent = 'No matches found.';
        searchResults.appendChild(empty);
        return;
      }

      for (const m of matches) {
        const item = root.document.createElement('button');
        item.type = 'button';
        item.className = 'ide-search-item';
        item.onclick = () => ed.goToLocation(m.file, m.line, m.column);

        const loc = root.document.createElement('div');
        loc.className = 'ide-search-loc';
        loc.textContent = `${m.file}:${m.line}:${m.column}`;

        const snip = root.document.createElement('div');
        snip.className = 'ide-search-snip';
        snip.textContent = m.preview;

        item.append(loc, snip);
        searchResults.appendChild(item);
      }
    }

    // ---- Preview Integration (Phase 1A Sandbox Security Preserved) ----
    async function refreshPreview(runChecks = false) {
      const fm = (typeof Forge.state.getFiles === 'function' ? Forge.state.getFiles() : Forge.state.files) || {};
      prevRunPy.style.display = fm['main.py'] != null ? '' : 'none';
      const html = typeof Forge.preview.assemble === 'function'
        ? Forge.preview.assemble(fm)
        : (typeof root.assemble === 'function' ? root.assemble(fm) : null);
      // Same page as already shown and no checks asked for: do not rebuild the iframe (a reload on every tap felt like lag).
      if (!runChecks && refreshPreview._last === (html == null ? '\u0000none' : html)) return;
      refreshPreview._last = html == null ? '\u0000none' : html;

      if (prevFrame.parentNode && typeof prevFrame.cloneNode === 'function' && typeof prevFrame.parentNode.replaceChild === 'function') { const nf = prevFrame.cloneNode(false); nf.removeAttribute('srcdoc'); prevFrame.parentNode.replaceChild(nf, prevFrame); prevFrame = nf; }
      prevFrame.srcdoc = html ?? '<body style="font:15px system-ui;padding:20px;color:#555">No HTML page yet. Create index.html or run Build mode.</body>';

      if (runChecks && typeof Forge.preview.checkWeb === 'function' && html != null) {
        try {
          const out = await Forge.preview.checkWeb(fm);
          const errs = Array.isArray(out) ? out.filter(x => /^ERROR/.test(x)) : [];
          Forge.events.emit('preview:runtime-errors', { errors: errs, source: 'preview' });
        } catch (err) {
          Forge.errors.record(err, 'IDE_PREVIEW_CHECK_ERROR');
        }
      }
    }

    // ---- Button Handlers ----
    btnSidebar.onclick = () => {
      ws.setPref('explorerVisible', !ws.getPrefs().explorerVisible);
      applyPrefs();
    };
    btnPreview.onclick = () => {
      const next = !ws.getPrefs().previewVisible;
      ws.setPref('previewVisible', next);
      applyPrefs();
      if (next) refreshPreview(true);
    };
    btnMinimap.onclick = () => {
      ws.setPref('minimap', !ws.getPrefs().minimap);
      applyPrefs();
    };
    btnNewFile.onclick = () => {
      openInlinePrompt('New file path:', 'src/app.js', path => {
        const r = ws.createFile(path, '');
        if (!r.ok && typeof root.alert === 'function') root.alert(r.error);
      });
    };
    btnNewFolder.onclick = () => {
      openInlinePrompt('New folder path:', 'src', folder => {
        const r = ws.createFolder(folder);
        if (!r.ok && typeof root.alert === 'function') root.alert(r.error);
      });
    };
    btnSave.onclick = () => ws.saveFile();
    btnSaveAll.onclick = () => ws.saveAll();
    btnUndo.onclick = () => ed.undo();
    btnRedo.onclick = () => ed.redo();
    btnFormat.onclick = () => ed.formatDocument();
    btnFind.onclick = () => ed.findInFile();
    btnGoto.onclick = () => {
      openInlinePrompt('Go to line:', String(lastCursor.lineNumber || 1), val => {
        const ln = parseInt(val, 10);
        if (Number.isFinite(ln) && ln > 0) ed.goToLocation(ws.getActiveFile(), ln, 1);
      });
    };
    btnFold.onclick = () => {
      folded = !folded;
      if (folded) ed.foldAll();
      else ed.unfoldAll();
      btnFold.classList.toggle('on', folded);
    };
    btnDeps.onclick = () => {
      const dc = Forge.dom.$('#depchk');
      if (dc) dc.click();
    };
    btnZip.onclick = () => {
      const dz = Forge.dom.$('#dl2') || Forge.dom.$('#dl');
      if (dz) dz.click();
    };

    tabExplorer.onclick = () => {
      tabExplorer.classList.add('on');
      tabSearch.classList.remove('on');
      explorerPane.classList.add('on');
      searchPane.classList.remove('on');
    };
    tabSearch.onclick = () => {
      tabSearch.classList.add('on');
      tabExplorer.classList.remove('on');
      searchPane.classList.add('on');
      explorerPane.classList.remove('on');
      searchInput.focus();
    };

    btnRunSearch.onclick = runProjectSearch;
    searchInput.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); runProjectSearch(); }
    });
    btnReplaceOne.onclick = () => {
      const active = ws.getActiveFile();
      if (!active || !searchInput.value) return;
      const r = ws.replaceInFile(active, searchInput.value, replaceInput.value, {
        caseSensitive: caseChk.checked,
        regex: regexChk.checked,
      });
      if (r.ok && r.count > 0) {
        ed.openFileInEditor(active, ws.getContent(active));
        runProjectSearch();
      }
    };
    btnReplaceAll.onclick = () => {
      if (!searchInput.value) return;
      const r = ws.replaceAllInProject(searchInput.value, replaceInput.value, {
        caseSensitive: caseChk.checked,
        regex: regexChk.checked,
      });
      if (r.ok && r.replacements > 0) {
        const active = ws.getActiveFile();
        if (active) ed.openFileInEditor(active, ws.getContent(active));
        runProjectSearch();
      }
    };

    diagFilterAll.onclick = () => { diagFilter = 'all'; renderDiagnostics(); };
    diagFilterErr.onclick = () => { diagFilter = 'error'; renderDiagnostics(); };
    diagFilterWarn.onclick = () => { diagFilter = 'warning'; renderDiagnostics(); };
    diagToggleBtn.onclick = () => {
      ws.setPref('diagnosticsVisible', !ws.getPrefs().diagnosticsVisible);
      applyPrefs();
    };
    diagCheckBtn.onclick = async () => {
      diag.runStaticAnalysis();
      if (ws.getPrefs().previewVisible) await refreshPreview(true);
      else if (typeof Forge.preview.runCheck === 'function') {
        const fm = (typeof Forge.state.getFiles === 'function' ? Forge.state.getFiles() : Forge.state.files) || {};
        try {
          const errs = await Forge.preview.runCheck(fm);
          if (Array.isArray(errs)) Forge.events.emit('preview:runtime-errors', { errors: errs, source: 'runCheck' });
        } catch (err) {
          Forge.errors.record(err, 'IDE_RUNCHECK_ERROR');
        }
      }
    };

    prevReload.onclick = () => refreshPreview(true);
    prevRunPy.onclick = async () => {
      const fm = (typeof Forge.state.getFiles === 'function' ? Forge.state.getFiles() : Forge.state.files) || {};
      if (fm['main.py'] == null || typeof Forge.preview.runPy !== 'function') return;
      prevPyOut.style.display = 'block';
      prevPyOut.textContent = 'Loading Python...';
      try {
        const res = await Forge.preview.runPy(fm['main.py'], fm);
        prevPyOut.textContent = res.out || '(finished, no output)';
        if (!res.ok) {
          Forge.events.emit('preview:runtime-errors', { errors: [res.out], source: 'python' });
        } else {
          Forge.events.emit('preview:runtime-errors', { errors: [], source: 'python' });
        }
      } catch (err) {
        const fe = Forge.errors.record(err, 'IDE_PYTHON_ERROR');
        prevPyOut.textContent = fe.message;
      }
    };

    // ---- Drag Resizers ----
    function setupResizer(handle, axis, getStart, onMove) {
      if (typeof handle.addEventListener !== 'function') return;
      handle.addEventListener('mousedown', startEv => {
        startEv.preventDefault();
        const origin = axis === 'x' ? startEv.clientX : startEv.clientY;
        const initial = getStart();
        const onDrag = ev => {
          const cur = axis === 'x' ? ev.clientX : ev.clientY;
          onMove(cur - origin, initial);
          ed.layout();
        };
        const onUp = () => {
          root.document.removeEventListener('mousemove', onDrag);
          root.document.removeEventListener('mouseup', onUp);
        };
        root.document.addEventListener('mousemove', onDrag);
        root.document.addEventListener('mouseup', onUp);
      });
    }
    setupResizer(resizerLeft, 'x', () => ws.getPrefs().explorerWidth, (dx, init) => {
      ws.setPref('explorerWidth', init + dx);
      applyPrefs();
    });
    setupResizer(resizerRight, 'x', () => ws.getPrefs().previewWidth, (dx, init) => {
      ws.setPref('previewWidth', init - dx);
      applyPrefs();
    });
    setupResizer(resizerDiag, 'y', () => ws.getPrefs().diagnosticsHeight, (dy, init) => {
      ws.setPref('diagnosticsHeight', init - dy);
      applyPrefs();
    });

    // ---- Reactive Event Subscriptions ----
    Forge.events.on('ide:tab-changed', p => {
      renderExplorer();
      renderTabs();
      ed.openFileInEditor(p && p.activeFile ? p.activeFile : ws.getActiveFile());
      renderStatusMeta();
    });
    Forge.events.on('ide:tab-closed', p => {
      renderExplorer();
      renderTabs();
      ed.openFileInEditor(p && p.activeFile ? p.activeFile : ws.getActiveFile());
      renderStatusMeta();
    });
    Forge.events.on('ide:tree-changed', () => {
      renderExplorer();
      renderTabs();
      const active = ws.getActiveFile();
      if (ed.getCurrentFile() !== active) {
        ed.openFileInEditor(active);
      }
      renderStatusMeta();
    });
    Forge.events.on('ide:dirty-changed', () => {
      renderExplorer();
      renderTabs();
      renderStatusMeta();
    });
    Forge.events.on('ide:file-saved', () => {
      if (ws.getPrefs().previewVisible) refreshPreview(true);
      renderStatusMeta();
    });
    Forge.events.on('ide:synced', () => {
      renderExplorer();
      renderTabs();
      const active = ws.getActiveFile();
      ed.openFileInEditor(active, active ? ws.getContent(active) : '');
      renderStatusMeta();
      if (ws.getPrefs().previewVisible) refreshPreview(false);
    });
    Forge.events.on('ide:diagnostics-changed', () => renderDiagnostics());
    Forge.events.on('ide:cursor-changed', p => {
      if (p) lastCursor = { lineNumber: p.lineNumber || 1, column: p.column || 1 };
      renderStatusMeta();
    });
    Forge.events.on('ide:command', p => {
      if (!p) return;
      if (p.command === 'gotoLine') btnGoto.click();
      else if (p.command === 'openSearch') tabSearch.click();
    });

    // Unsaved-changes page unload guard
    if (typeof root.addEventListener === 'function') {
      root.addEventListener('beforeunload', ev => {
        if (ws.hasUnsavedChanges()) {
          ev.preventDefault();
          ev.returnValue = '';
        }
      });
    }

    // Mount editor & perform initial sync
    applyPrefs();
    ed.mount(editorHost);
    ws.syncFromFiles();
    diag.runStaticAnalysis();
    renderExplorer();
    renderTabs();
    renderDiagnostics();
    renderStatusMeta();
    refreshPreview(false);

    Forge.ide.shell = {
      refreshPreview,
      runProjectSearch,
      renderExplorer,
      renderTabs,
      renderDiagnostics,
      applyPrefs,
      onActivate: () => {
        ed.layout();
        if (ws.getPrefs().previewVisible) refreshPreview(false);
      },
      syncFromFiles: preferred => ws.syncFromFiles(preferred),
    };
    Forge.ide.onActivate = Forge.ide.shell.onActivate;
    Forge.ide.syncFromFiles = Forge.ide.shell.syncFromFiles;
    Forge.ide.refreshPreview = refreshPreview;
    Forge.ide.goToLocation = ed.goToLocation;

    return Forge.ide;
  }

  mountIdeShell();

  Forge.modules.register('editor/ide-shell', {
    layer: 'ide',
    responsibility: 'Professional IDE shell UI: Explorer, Tabs, Search & Replace, Diagnostics panel, and Resizable Sandboxed Preview',
    exports: ['Forge.ide.shell', 'Forge.ide.onActivate', 'Forge.ide.syncFromFiles', 'Forge.ide.goToLocation'],
  });
})(typeof globalThis !== 'undefined' ? globalThis : window);
