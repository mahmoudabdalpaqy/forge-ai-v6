// editor/monaco-adapter.js
// Monaco Editor lifecycle adapter: offline local bundle loader (./vendor/monaco/vs),
// model caching & disposal, viewState/cursor preservation, language workers, and fallback surface.
(function (root) {
  'use strict';

  const Forge = root.Forge;

  const MONACO_VS_PATH = './vendor/monaco/vs';
  let monacoLoadPromise = null;

  function loadLocalMonaco() {
    if (root.monaco && root.monaco.editor) {
      return Promise.resolve(root.monaco);
    }
    if (monacoLoadPromise) return monacoLoadPromise;

    monacoLoadPromise = new Promise((resolve, reject) => {
      if (!root.document || !root.document.head || typeof root.document.createElement !== 'function') {
        reject(new Error('DOM unavailable for Monaco loader'));
        return;
      }

      const bootAmd = () => {
        try {
          const req = root.require;
          if (typeof req !== 'function' || typeof req.config !== 'function') {
            reject(new Error('Monaco AMD loader unavailable'));
            return;
          }
          req.config({ paths: { vs: MONACO_VS_PATH } });
          req(['vs/editor/editor.main'], monacoMod => {
            const m = root.monaco || monacoMod;
            if (!m || !m.editor) {
              reject(new Error('Monaco editor.main loaded without editor API'));
              return;
            }
            resolve(m);
          }, err => {
            reject(err instanceof Error ? err : new Error(String(err || 'Failed loading Monaco bundle')));
          });
        } catch (err) {
          reject(err);
        }
      };

      if (typeof root.require === 'function' && typeof root.require.config === 'function') {
        bootAmd();
        return;
      }

      const existing = root.document.querySelector('script[data-forge-monaco-loader="1"]');
      if (existing) {
        existing.addEventListener('load', bootAmd, { once: true });
        existing.addEventListener('error', () => reject(new Error('Failed loading local Monaco loader.js')), { once: true });
        return;
      }

      const script = root.document.createElement('script');
      script.src = MONACO_VS_PATH + '/loader.js';
      script.setAttribute('data-forge-monaco-loader', '1');
      script.onload = bootAmd;
      script.onerror = () => reject(new Error('Local Monaco loader.js not found at ' + script.src));
      root.document.head.appendChild(script);
    }).catch(err => {
      monacoLoadPromise = null;
      throw err;
    });

    return monacoLoadPromise;
  }

  function simpleIndentFormat(code, lang) {
    const text = String(code ?? '');
    if (lang === 'json') {
      try {
        return JSON.stringify(JSON.parse(text), null, 2) + '\n';
      } catch {
        return text;
      }
    }
    const lines = text.split('\n');
    let depth = 0;
    const out = [];
    for (const raw of lines) {
      const trimmed = raw.trim();
      if (!trimmed) {
        out.push('');
        continue;
      }
      if (/^[}\])]/.test(trimmed)) depth = Math.max(0, depth - 1);
      out.push('  '.repeat(depth) + trimmed);
      if (/[{\[(]$/.test(trimmed) && !/^(\/\/|#)/.test(trimmed)) depth++;
    }
    return out.join('\n');
  }

  function createMonacoAdapter() {
    let hostEl = null;
    let monaco = null;
    let editor = null;
    let mode = 'unmounted'; // 'monaco' | 'fallback' | 'unmounted'
    let currentFile = null;
    let suppressChange = false;
    let resizeObserver = null;
    let windowResizeHandler = null;
    const models = new Map();
    const disposables = [];

    // Fallback editor elements & undo history
    let fallbackRoot = null;
    let fallbackTextarea = null;
    let fallbackGutter = null;
    const fallbackHistory = new Map(); // path -> { stack: string[], idx: number }

    function workspace() {
      return Forge.ide && Forge.ide.workspace;
    }

    function diagnostics() {
      return Forge.ide && Forge.ide.diagnostics;
    }

    function updateFallbackGutter() {
      if (!fallbackGutter || !fallbackTextarea) return;
      const count = Math.max(1, String(fallbackTextarea.value || '').split('\n').length);
      const nums = [];
      for (let i = 1; i <= count; i++) nums.push(String(i));
      fallbackGutter.textContent = nums.join('\n');
    }

    function getFallbackCursor() {
      if (!fallbackTextarea) return { lineNumber: 1, column: 1 };
      const pos = Number(fallbackTextarea.selectionStart) || 0;
      const prefix = String(fallbackTextarea.value || '').slice(0, pos);
      const lines = prefix.split('\n');
      return {
        lineNumber: lines.length,
        column: lines[lines.length - 1].length + 1,
      };
    }

    function setFallbackCursor(line, col) {
      if (!fallbackTextarea) return;
      const text = String(fallbackTextarea.value || '');
      const lines = text.split('\n');
      const targetLine = Math.max(1, Math.min(lines.length, Number(line) || 1));
      let offset = 0;
      for (let i = 0; i < targetLine - 1; i++) offset += lines[i].length + 1;
      const targetCol = Math.max(1, Math.min(lines[targetLine - 1].length + 1, Number(col) || 1));
      offset += targetCol - 1;
      fallbackTextarea.selectionStart = offset;
      fallbackTextarea.selectionEnd = offset;
      fallbackTextarea.focus();
      Forge.events.emit('ide:cursor-changed', { path: currentFile, lineNumber: targetLine, column: targetCol });
    }

    function pushFallbackHistory(path, value) {
      if (!path) return;
      let h = fallbackHistory.get(path);
      if (!h) {
        h = { stack: [value], idx: 0 };
        fallbackHistory.set(path, h);
        return;
      }
      if (h.stack[h.idx] === value) return;
      h.stack = h.stack.slice(0, h.idx + 1);
      h.stack.push(value);
      if (h.stack.length > 100) {
        h.stack.shift();
      }
      h.idx = h.stack.length - 1;
    }

    function mountFallback(container) {
      if (fallbackRoot) fallbackRoot.remove();
      fallbackRoot = root.document.createElement('div');
      fallbackRoot.className = 'ide-fallback-editor';
      fallbackGutter = root.document.createElement('pre');
      fallbackGutter.className = 'ide-fallback-gutter';
      fallbackGutter.textContent = '1';
      fallbackTextarea = root.document.createElement('textarea');
      fallbackTextarea.className = 'ide-fallback-textarea';
      fallbackTextarea.setAttribute('spellcheck', 'false');
      fallbackTextarea.setAttribute('aria-label', 'Code editor');

      fallbackTextarea.addEventListener('input', () => {
        if (suppressChange || !currentFile) return;
        const val = fallbackTextarea.value;
        pushFallbackHistory(currentFile, val);
        updateFallbackGutter();
        const ws = workspace();
        if (ws) ws.updateDraft(currentFile, val);
        const cur = getFallbackCursor();
        Forge.events.emit('ide:cursor-changed', { path: currentFile, lineNumber: cur.lineNumber, column: cur.column });
      });

      const reportCursor = () => {
        if (!currentFile) return;
        const cur = getFallbackCursor();
        const ws = workspace();
        if (ws) ws.setViewState(currentFile, { cursorLine: cur.lineNumber, cursorColumn: cur.column, scrollTop: fallbackTextarea.scrollTop || 0 });
        Forge.events.emit('ide:cursor-changed', { path: currentFile, lineNumber: cur.lineNumber, column: cur.column });
      };
      fallbackTextarea.addEventListener('keyup', reportCursor);
      fallbackTextarea.addEventListener('click', reportCursor);
      fallbackTextarea.addEventListener('keydown', e => {
        if ((e.ctrlKey || e.metaKey) && String(e.key).toLowerCase() === 's') {
          e.preventDefault();
          const ws = workspace();
          if (ws) e.shiftKey ? ws.saveAll() : ws.saveFile(currentFile);
        } else if ((e.ctrlKey || e.metaKey) && String(e.key).toLowerCase() === 'g') {
          e.preventDefault();
          Forge.events.emit('ide:command', { command: 'gotoLine' });
        } else if (e.key === 'Tab') {
          e.preventDefault();
          const start = fallbackTextarea.selectionStart || 0;
          const end = fallbackTextarea.selectionEnd || 0;
          const v = fallbackTextarea.value;
          fallbackTextarea.value = v.slice(0, start) + '  ' + v.slice(end);
          fallbackTextarea.selectionStart = fallbackTextarea.selectionEnd = start + 2;
          const ws = workspace();
          if (ws && currentFile) ws.updateDraft(currentFile, fallbackTextarea.value);
          updateFallbackGutter();
        }
      });

      fallbackRoot.append(fallbackGutter, fallbackTextarea);
      container.textContent = '';
      container.appendChild(fallbackRoot);
      mode = 'fallback';
      Forge.events.emit('ide:editor-ready', { mode: 'fallback' });
    }

    function configureMonacoLanguages(m) {
      if (m.editor && typeof m.editor.defineTheme === 'function') {
        m.editor.defineTheme('forge-dark', {
          base: 'vs-dark',
          inherit: true,
          rules: [
            { token: 'comment', foreground: '6f7b91', fontStyle: 'italic' },
            { token: 'keyword', foreground: '7aa2f7' },
            { token: 'string', foreground: '9ece6a' },
            { token: 'number', foreground: 'ff9e64' },
            { token: 'type', foreground: '7dcfff' },
          ],
          colors: {
            'editor.background': '#0b0d11',
            'editor.foreground': '#e8eaf0',
            'editorLineNumber.foreground': '#566074',
            'editorLineNumber.activeForeground': '#9aa3b5',
            'editorCursor.foreground': '#6ea8ff',
            'editor.selectionBackground': '#26426e88',
            'editor.lineHighlightBackground': '#141923',
            'editorGutter.background': '#0d1016',
            'editorWidget.background': '#171a21',
            'editorWidget.border': '#2a3040',
          },
        });
      }

      if (m.languages && m.languages.typescript) {
        const tsDefaults = m.languages.typescript.typescriptDefaults;
        const jsDefaults = m.languages.typescript.javascriptDefaults;
        const compilerOpts = {
          target: m.languages.typescript.ScriptTarget.ES2022,
          allowNonTsExtensions: true,
          moduleResolution: m.languages.typescript.ModuleResolutionKind.NodeJs,
          allowJs: true,
          checkJs: false,
          noEmit: true,
        };
        tsDefaults.setCompilerOptions(compilerOpts);
        jsDefaults.setCompilerOptions(compilerOpts);
        tsDefaults.setDiagnosticsOptions({ noSemanticValidation: false, noSyntaxValidation: false });
        jsDefaults.setDiagnosticsOptions({ noSemanticValidation: true, noSyntaxValidation: false });
      }
      if (m.languages && m.languages.json && m.languages.json.jsonDefaults) {
        m.languages.json.jsonDefaults.setDiagnosticsOptions({ validate: true, allowComments: false });
      }
    }

    function getOrCreateMonacoModel(filePath, content, lang) {
      if (!monaco) return null;
      if (models.has(filePath)) {
        const existing = models.get(filePath);
        if (!existing.isDisposed()) {
          if (lang && existing.getLanguageId() !== lang) {
            monaco.editor.setModelLanguage(existing, lang);
          }
          if (existing.getValue() !== content) {
            suppressChange = true;
            existing.setValue(content);
            suppressChange = false;
          }
          return existing;
        }
        models.delete(filePath);
      }
      const uri = monaco.Uri.parse('file:///' + encodeURI(filePath));
      const oldAtUri = monaco.editor.getModel(uri);
      if (oldAtUri && !oldAtUri.isDisposed()) oldAtUri.dispose();
      const model = monaco.editor.createModel(String(content ?? ''), lang, uri);
      models.set(filePath, model);
      return model;
    }

    function mountMonaco(container, m) {
      monaco = m;
      configureMonacoLanguages(m);
      if (fallbackRoot) {
        fallbackRoot.remove();
        fallbackRoot = null;
        fallbackTextarea = null;
        fallbackGutter = null;
      }
      container.textContent = '';

      const ws = workspace();
      const prefs = ws ? ws.getPrefs() : { minimap: false };
      editor = m.editor.create(container, {
        value: '',
        language: 'plaintext',
        theme: 'forge-dark',
        automaticLayout: false,
        fontSize: 13,
        lineHeight: 20,
        fontFamily: 'ui-monospace, Menlo, Monaco, Consolas, monospace',
        tabSize: 2,
        insertSpaces: true,
        folding: true,
        minimap: { enabled: Boolean(prefs.minimap) },
        scrollBeyondLastLine: false,
        wordWrap: 'off',
        renderWhitespace: 'selection',
        bracketPairColorization: { enabled: true },
        smoothScrolling: true,
        padding: { top: 8, bottom: 8 },
      });

      disposables.push(
        editor.onDidChangeModelContent(() => {
          if (suppressChange || !currentFile) return;
          const wsRef = workspace();
          if (wsRef) wsRef.updateDraft(currentFile, editor.getValue());
        }),
        editor.onDidChangeCursorPosition(e => {
          if (!currentFile || !e || !e.position) return;
          const wsRef = workspace();
          if (wsRef) {
            wsRef.setViewState(currentFile, {
              cursorLine: e.position.lineNumber,
              cursorColumn: e.position.column,
              scrollTop: editor.getScrollTop(),
            });
          }
          Forge.events.emit('ide:cursor-changed', {
            path: currentFile,
            lineNumber: e.position.lineNumber,
            column: e.position.column,
          });
        }),
        m.editor.onDidChangeMarkers(uris => {
          const diag = diagnostics();
          if (!diag || !Array.isArray(uris)) return;
          for (const uri of uris) {
            const p = decodeURI(String(uri.path || '')).replace(/^\/+/, '');
            if (!p || !models.has(p)) continue;
            const markers = m.editor.getModelMarkers({ resource: uri });
            diag.setMonacoMarkers(p, markers);
          }
        })
      );

      // Register productivity keyboard shortcuts in Monaco
      if (m.KeyMod && m.KeyCode) {
        editor.addCommand(m.KeyMod.CtrlCmd | m.KeyCode.KeyS, () => {
          const wsRef = workspace();
          if (wsRef && currentFile) wsRef.saveFile(currentFile);
        });
        editor.addCommand(m.KeyMod.CtrlCmd | m.KeyMod.Shift | m.KeyCode.KeyS, () => {
          const wsRef = workspace();
          if (wsRef) wsRef.saveAll();
        });
        editor.addCommand(m.KeyMod.CtrlCmd | m.KeyCode.KeyG, () => goToLinePrompt());
      }

      if (typeof root.ResizeObserver === 'function') {
        resizeObserver = new root.ResizeObserver(() => layout());
        resizeObserver.observe(container);
      } else if (typeof root.addEventListener === 'function') {
        windowResizeHandler = () => layout();
        root.addEventListener('resize', windowResizeHandler);
      }

      mode = 'monaco';
      Forge.events.emit('ide:editor-ready', { mode: 'monaco' });
      if (currentFile) {
        const wsRef = workspace();
        if (wsRef) openFileInEditor(currentFile, wsRef.getContent(currentFile));
      }
    }

    async function mount(container) {
      if (!container) return { mode: 'unmounted' };
      hostEl = container;
      // Start with responsive fallback surface immediately so interactions work while Monaco initializes
      mountFallback(container);
      try {
        const m = await loadLocalMonaco();
        if (hostEl === container) {
          mountMonaco(container, m);
        }
      } catch (err) {
        Forge.errors.record(err, 'MONACO_LOAD_FALLBACK');
      }
      return { mode };
    }

    function saveCurrentViewState() {
      const ws = workspace();
      if (!ws || !currentFile) return;
      if (mode === 'monaco' && editor) {
        const pos = editor.getPosition();
        ws.setViewState(currentFile, {
          monacoViewState: editor.saveViewState(),
          cursorLine: pos ? pos.lineNumber : 1,
          cursorColumn: pos ? pos.column : 1,
          scrollTop: editor.getScrollTop(),
        });
      } else if (fallbackTextarea) {
        const cur = getFallbackCursor();
        ws.setViewState(currentFile, {
          cursorLine: cur.lineNumber,
          cursorColumn: cur.column,
          scrollTop: fallbackTextarea.scrollTop || 0,
        });
      }
    }

    function openFileInEditor(filePath, content) {
      const ws = workspace();
      if (currentFile && currentFile !== filePath) {
        saveCurrentViewState();
      }
      currentFile = filePath;
      if (!filePath) {
        if (mode === 'monaco' && editor) {
          editor.setModel(null);
        } else if (fallbackTextarea) {
          suppressChange = true;
          fallbackTextarea.value = '';
          fallbackTextarea.disabled = true;
          updateFallbackGutter();
          suppressChange = false;
        }
        return;
      }

      const text = content !== undefined ? String(content) : (ws ? ws.getContent(filePath) : '');
      const lang = ws ? ws.detectLanguage(filePath) : 'plaintext';
      const vs = ws ? ws.getViewState(filePath) : { cursorLine: 1, cursorColumn: 1, scrollTop: 0 };

      if (mode === 'monaco' && editor && monaco) {
        const model = getOrCreateMonacoModel(filePath, text, lang);
        suppressChange = true;
        editor.setModel(model);
        suppressChange = false;
        if (vs.monacoViewState) {
          editor.restoreViewState(vs.monacoViewState);
        } else if (vs.cursorLine || vs.cursorColumn) {
          const pos = { lineNumber: vs.cursorLine || 1, column: vs.cursorColumn || 1 };
          editor.setPosition(pos);
          editor.revealPositionInCenter(pos);
        }
        layout();
      } else if (fallbackTextarea) {
        fallbackTextarea.disabled = false;
        suppressChange = true;
        fallbackTextarea.value = text;
        pushFallbackHistory(filePath, text);
        updateFallbackGutter();
        fallbackTextarea.scrollTop = vs.scrollTop || 0;
        suppressChange = false;
        setFallbackCursor(vs.cursorLine || 1, vs.cursorColumn || 1);
      }

      Forge.events.emit('ide:cursor-changed', {
        path: filePath,
        lineNumber: vs.cursorLine || 1,
        column: vs.cursorColumn || 1,
      });
    }

    function goToLocation(filePath, line = 1, column = 1) {
      const ws = workspace();
      if (!ws) return false;
      if (filePath && filePath !== currentFile) {
        const r = ws.openFile(filePath, { line, column });
        if (!r.ok) return false;
      }
      if (mode === 'monaco' && editor) {
        const pos = { lineNumber: Math.max(1, Number(line) || 1), column: Math.max(1, Number(column) || 1) };
        editor.setPosition(pos);
        editor.revealPositionInCenter(pos);
        editor.focus();
      } else if (fallbackTextarea) {
        setFallbackCursor(line, column);
      }
      return true;
    }

    function goToLinePrompt() {
      if (mode === 'monaco' && editor) {
        const action = editor.getAction('editor.action.gotoLine');
        if (action) {
          action.run();
          return;
        }
      }
      if (typeof root.prompt === 'function') {
        const raw = root.prompt('Go to line number:', '1');
        if (!raw) return;
        const ln = parseInt(raw, 10);
        if (Number.isFinite(ln) && ln > 0) goToLocation(currentFile, ln, 1);
      }
    }

    function undo() {
      if (mode === 'monaco' && editor) {
        editor.focus();
        editor.trigger('forge-ide', 'undo', null);
        return true;
      }
      if (!fallbackTextarea || !currentFile) return false;
      const h = fallbackHistory.get(currentFile);
      if (!h || h.idx <= 0) return false;
      h.idx--;
      const next = h.stack[h.idx];
      suppressChange = true;
      fallbackTextarea.value = next;
      updateFallbackGutter();
      suppressChange = false;
      const ws = workspace();
      if (ws) ws.updateDraft(currentFile, next);
      return true;
    }

    function redo() {
      if (mode === 'monaco' && editor) {
        editor.focus();
        editor.trigger('forge-ide', 'redo', null);
        return true;
      }
      if (!fallbackTextarea || !currentFile) return false;
      const h = fallbackHistory.get(currentFile);
      if (!h || h.idx >= h.stack.length - 1) return false;
      h.idx++;
      const next = h.stack[h.idx];
      suppressChange = true;
      fallbackTextarea.value = next;
      updateFallbackGutter();
      suppressChange = false;
      const ws = workspace();
      if (ws) ws.updateDraft(currentFile, next);
      return true;
    }

    async function formatDocument() {
      if (!currentFile) return false;
      if (mode === 'monaco' && editor) {
        const action = editor.getAction('editor.action.formatDocument');
        if (action) {
          await action.run();
          return true;
        }
      }
      const ws = workspace();
      if (!ws) return false;
      const lang = ws.detectLanguage(currentFile);
      const formatted = simpleIndentFormat(ws.getContent(currentFile), lang);
      ws.updateDraft(currentFile, formatted);
      if (mode === 'fallback' && fallbackTextarea) {
        fallbackTextarea.value = formatted;
        pushFallbackHistory(currentFile, formatted);
        updateFallbackGutter();
      } else if (mode === 'monaco' && editor) {
        const model = editor.getModel();
        if (model) model.setValue(formatted);
      }
      return true;
    }

    function findInFile() {
      if (mode === 'monaco' && editor) {
        editor.focus();
        const action = editor.getAction('actions.find');
        if (action) {
          action.run();
          return true;
        }
      }
      Forge.events.emit('ide:command', { command: 'openSearch', scope: 'file' });
      return true;
    }

    function replaceInFileAction() {
      if (mode === 'monaco' && editor) {
        editor.focus();
        const action = editor.getAction('editor.action.startFindReplaceAction');
        if (action) {
          action.run();
          return true;
        }
      }
      Forge.events.emit('ide:command', { command: 'openSearch', scope: 'file' });
      return true;
    }

    function foldAll() {
      if (mode === 'monaco' && editor) {
        const action = editor.getAction('editor.foldAll');
        if (action) action.run();
      }
    }

    function unfoldAll() {
      if (mode === 'monaco' && editor) {
        const action = editor.getAction('editor.unfoldAll');
        if (action) action.run();
      }
    }

    function setMinimap(enabled) {
      if (mode === 'monaco' && editor) {
        editor.updateOptions({ minimap: { enabled: Boolean(enabled) } });
      }
    }

    function layout() {
      if (mode === 'monaco' && editor) {
        editor.layout();
      }
    }

    function disposeModel(filePath) {
      const m = models.get(filePath);
      if (m && !m.isDisposed()) m.dispose();
      models.delete(filePath);
      fallbackHistory.delete(filePath);
    }

    function dispose() {
      if (resizeObserver) {
        resizeObserver.disconnect();
        resizeObserver = null;
      }
      if (windowResizeHandler && typeof root.removeEventListener === 'function') {
        root.removeEventListener('resize', windowResizeHandler);
        windowResizeHandler = null;
      }
      while (disposables.length) {
        const d = disposables.pop();
        try { d && d.dispose && d.dispose(); } catch {}
      }
      for (const p of [...models.keys()]) disposeModel(p);
      if (editor) {
        try { editor.dispose(); } catch {}
        editor = null;
      }
      if (fallbackRoot) {
        fallbackRoot.remove();
        fallbackRoot = null;
      }
      fallbackTextarea = null;
      fallbackGutter = null;
      currentFile = null;
      hostEl = null;
      mode = 'unmounted';
    }

    // Keep Monaco models synced with workspace lifecycle events
    Forge.events.on('ide:tab-closed', p => {
      if (p && p.path) disposeModel(p.path);
    });
    Forge.events.on('ide:entry-renamed', p => {
      if (p && Array.isArray(p.pairs)) {
        for (const [oldPath] of p.pairs) disposeModel(oldPath);
      }
    });
    Forge.events.on('ide:entry-deleted', p => {
      if (p && Array.isArray(p.removed)) {
        for (const r of p.removed) disposeModel(r);
      }
    });
    Forge.events.on('project:cleared', () => {
      for (const k of [...models.keys()]) disposeModel(k);
      currentFile = null;
    });

    return {
      mount,
      openFileInEditor,
      goToLocation,
      goToLinePrompt,
      undo,
      redo,
      formatDocument,
      findInFile,
      replaceInFileAction,
      foldAll,
      unfoldAll,
      setMinimap,
      layout,
      disposeModel,
      dispose,
      getMode: () => mode,
      getCurrentFile: () => currentFile,
      getModelCount: () => models.size,
      isMonacoLoaded: () => Boolean(monaco && mode === 'monaco'),
      simpleIndentFormat,
    };
  }

  Forge.ide = Forge.ide || {};
  Forge.ide.editor = createMonacoAdapter();

  Forge.modules.register('editor/monaco-adapter', {
    layer: 'ide',
    responsibility: 'Offline Monaco Editor integration, model/memory lifecycle, viewState preservation, and productivity commands',
    exports: ['Forge.ide.editor'],
  });
})(typeof globalThis !== 'undefined' ? globalThis : window);
