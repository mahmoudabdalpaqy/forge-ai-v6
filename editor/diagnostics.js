// editor/diagnostics.js
// Real diagnostics aggregator: static syntax/reference checks, Monaco language worker markers,
// and sandboxed preview / gate runtime errors. Zero synthetic or dummy errors.
(function (root) {
  'use strict';

  const Forge = root.Forge;

  function offsetToLineCol(text, offset) {
    const safeOffset = Math.max(0, Math.min(text.length, Number(offset) || 0));
    const prefix = text.slice(0, safeOffset);
    const lines = prefix.split('\n');
    return {
      line: lines.length,
      column: lines[lines.length - 1].length + 1,
    };
  }

  function scanBrackets(text, opts = {}) {
    const stack = [];
    const pairs = { '(': ')', '[': ']', '{': '}' };
    const closers = { ')': '(', ']': '[', '}': '{' };
    let line = 1;
    let col = 0;
    let inSingle = false;
    let inDouble = false;
    let inBacktick = false;
    let inLineComment = false;
    let inBlockComment = false;
    let blockStart = null;

    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      const next = text[i + 1];
      if (ch === '\n') {
        line++;
        col = 0;
        inLineComment = false;
        if (!opts.allowMultilineStrings) {
          inSingle = false;
          inDouble = false;
        }
        continue;
      }
      col++;

      if (inLineComment) continue;
      if (inBlockComment) {
        if (ch === '*' && next === '/') {
          inBlockComment = false;
          i++;
          col++;
        }
        continue;
      }
      if (inSingle) {
        if (ch === '\\') { i++; col++; continue; }
        if (ch === "'") inSingle = false;
        continue;
      }
      if (inDouble) {
        if (ch === '\\') { i++; col++; continue; }
        if (ch === '"') inDouble = false;
        continue;
      }
      if (inBacktick) {
        if (ch === '\\') { i++; col++; continue; }
        if (ch === '`') inBacktick = false;
        continue;
      }

      if (opts.hashComments && ch === '#') {
        inLineComment = true;
        continue;
      }
      if (opts.slashComments && ch === '/' && next === '/') {
        inLineComment = true;
        i++;
        col++;
        continue;
      }
      if (opts.blockComments && ch === '/' && next === '*') {
        inBlockComment = true;
        blockStart = { line, column: col };
        i++;
        col++;
        continue;
      }

      if (ch === "'") { inSingle = true; continue; }
      if (ch === '"') { inDouble = true; continue; }
      if (opts.backticks && ch === '`') { inBacktick = true; continue; }

      if (pairs[ch]) {
        stack.push({ ch, line, column: col });
      } else if (closers[ch]) {
        if (!stack.length || stack[stack.length - 1].ch !== closers[ch]) {
          return {
            line,
            column: col,
            message: `Unexpected closing "${ch}"`,
          };
        }
        stack.pop();
      }
    }

    if (inBlockComment && blockStart) {
      return {
        line: blockStart.line,
        column: blockStart.column,
        message: 'Unclosed block comment /* ... */',
      };
    }
    if (stack.length) {
      const top = stack[stack.length - 1];
      return {
        line: top.line,
        column: top.column,
        message: `Unclosed "${top.ch}"`,
      };
    }
    return null;
  }

  function analyzeFile(filePath, content, allFiles) {
    const items = [];
    const text = String(content ?? '');
    const lower = filePath.toLowerCase();

    if (/\.json$/i.test(lower)) {
      try {
        JSON.parse(text);
      } catch (err) {
        const msg = String(err && err.message ? err.message : err);
        let line = 1;
        let column = 1;
        const lm = msg.match(/line\s+(\d+)\s+column\s+(\d+)/i);
        const pm = msg.match(/position\s+(\d+)/i);
        if (lm) {
          line = Math.max(1, Number(lm[1]));
          column = Math.max(1, Number(lm[2]));
        } else if (pm) {
          const pos = offsetToLineCol(text, Number(pm[1]));
          line = pos.line;
          column = pos.column;
        }
        items.push({
          file: filePath,
          line,
          column,
          severity: 'error',
          message: 'JSON syntax error: ' + msg,
          source: 'static',
        });
      }
      return items;
    }

    if (/\.(js|mjs|cjs)$/i.test(lower)) {
      const isEsm = /^\s*(import|export)\s/m.test(text);
      if (!isEsm) {
        try {
          new Function(text);
        } catch (err) {
          if (typeof EvalError === 'undefined' || !(err instanceof EvalError)) {
            const bracket = scanBrackets(text, {
              slashComments: true,
              blockComments: true,
              backticks: true,
              allowMultilineStrings: false,
            });
            items.push({
              file: filePath,
              line: bracket ? bracket.line : 1,
              column: bracket ? bracket.column : 1,
              severity: 'error',
              message: 'JavaScript syntax error: ' + String(err && err.message ? err.message : err),
              source: 'static',
            });
          }
        }
      } else {
        const bracket = scanBrackets(text, {
          slashComments: true,
          blockComments: true,
          backticks: true,
          allowMultilineStrings: false,
        });
        if (bracket) {
          items.push({
            file: filePath,
            line: bracket.line,
            column: bracket.column,
            severity: 'error',
            message: 'JavaScript syntax error: ' + bracket.message,
            source: 'static',
          });
        }
      }
      return items;
    }

    if (/\.css$/i.test(lower)) {
      const bracket = scanBrackets(text, {
        blockComments: true,
        allowMultilineStrings: false,
      });
      if (bracket) {
        items.push({
          file: filePath,
          line: bracket.line,
          column: bracket.column,
          severity: 'error',
          message: 'CSS syntax error: ' + bracket.message,
          source: 'static',
        });
      }
      return items;
    }

    if (/\.py$/i.test(lower)) {
      const bracket = scanBrackets(text, {
        hashComments: true,
        allowMultilineStrings: true,
      });
      if (bracket) {
        items.push({
          file: filePath,
          line: bracket.line,
          column: bracket.column,
          severity: 'error',
          message: 'Python syntax issue: ' + bracket.message,
          source: 'static',
        });
      }
      return items;
    }

    if (/\.html?$/i.test(lower)) {
      const refRe = /<(script|link)[^>]+(?:src|href)=["']([^"'#?:]+)["'][^>]*>/gi;
      let m;
      while ((m = refRe.exec(text)) !== null) {
        const tag = m[1].toLowerCase();
        const ref = m[2].trim();
        if (!ref || /^(https?:|data:|blob:|\/\/)/i.test(ref)) continue;
        if (tag === 'link' && !/\.css$/i.test(ref)) continue;
        const cleanRef = ref.replace(/^\.\//, '').replace(/^\/+/, '');
        if (!(cleanRef in allFiles)) {
          const pos = offsetToLineCol(text, m.index);
          items.push({
            file: filePath,
            line: pos.line,
            column: pos.column,
            severity: 'warning',
            message: `Referenced local file "${ref}" was not found in the project.`,
            source: 'html-ref',
          });
        }
      }
      return items;
    }

    return items;
  }

  function parseRuntimeMessage(rawMsg, fileMap) {
    const msg = String(rawMsg || '').trim();
    if (!msg) return null;
    const files = Object.keys(fileMap || {});
    let file = files.includes('index.html')
      ? 'index.html'
      : files.includes('main.py')
        ? 'main.py'
        : (files[0] || 'index.html');
    let line = 1;
    let column = 1;

    for (const candidate of files) {
      if (msg.includes(candidate)) {
        file = candidate;
        break;
      }
    }

    const lineColMatch = msg.match(/:(\d+):(\d+)/);
    const lineMatch = msg.match(/(?:\bline\s+(\d+)|\(line\s+(\d+)\))/i);
    if (lineColMatch) {
      line = Math.max(1, Number(lineColMatch[1]));
      column = Math.max(1, Number(lineColMatch[2]));
    } else if (lineMatch) {
      line = Math.max(1, Number(lineMatch[1] || lineMatch[2]));
    }

    return {
      file,
      line,
      column,
      severity: 'error',
      message: msg.replace(/^ERROR\s*/i, '').slice(0, 260),
      source: 'runtime',
    };
  }

  function createDiagnosticsEngine() {
    const staticItems = [];
    const monacoMarkersByFile = new Map();
    const runtimeItems = [];
    let combined = [];

    function rebuild() {
      const seen = new Set();
      const all = [];
      const pushUnique = item => {
        if (!item || !item.message) return;
        const normalized = {
          id: [item.file, item.line || 1, item.column || 1, item.severity || 'error', item.source || 'ide', item.message].join('|'),
          file: String(item.file || ''),
          line: Math.max(1, Number(item.line) || 1),
          column: Math.max(1, Number(item.column) || 1),
          severity: item.severity === 'warning' ? 'warning' : item.severity === 'info' ? 'info' : 'error',
          message: Forge.security.redactSecrets(String(item.message)),
          source: String(item.source || 'ide'),
        };
        if (seen.has(normalized.id)) return;
        seen.add(normalized.id);
        all.push(normalized);
      };

      for (const s of staticItems) pushUnique(s);
      for (const list of monacoMarkersByFile.values()) {
        for (const m of list) pushUnique(m);
      }
      for (const r of runtimeItems) pushUnique(r);

      const rank = { error: 0, warning: 1, info: 2 };
      all.sort((a, b) => (rank[a.severity] - rank[b.severity]) || a.file.localeCompare(b.file) || (a.line - b.line) || (a.column - b.column));
      combined = all;
      if (Forge.state.ide) Forge.state.ide.diagnostics = combined.slice();
      Forge.events.emit('ide:diagnostics-changed', getSummary());
    }

    let lastSig = null;
    function runStaticAnalysis() {
      const ws = Forge.ide && Forge.ide.workspace;
      const fm = (typeof Forge.state.getFiles === 'function' ? Forge.state.getFiles() : Forge.state.files) || {};
      const snapshot = {};
      for (const k of Object.keys(fm)) {
        snapshot[k] = ws ? ws.getContent(k) : fm[k];
      }
      // Skip the full re-analysis when no file changed since the last run (tab taps used to redo it every time).
      let sig = '';
      for (const k of Object.keys(snapshot)) {
        const c = String(snapshot[k] == null ? '' : snapshot[k]);
        let h = 5381;
        for (let i = 0; i < c.length; i++) h = ((h << 5) + h + c.charCodeAt(i)) | 0;
        sig += k + ':' + c.length + ':' + h + '|';
      }
      if (sig === lastSig && staticItems.length >= 0 && lastSig !== null) return;
      lastSig = sig;
      staticItems.length = 0;
      for (const [filePath, content] of Object.entries(snapshot)) {
        const found = analyzeFile(filePath, content, snapshot);
        for (const d of found) staticItems.push(d);
      }
      rebuild();
      return combined.slice();
    }

    function setMonacoMarkers(filePath, markers) {
      if (!filePath) return;
      const list = (markers || []).map(m => ({
        file: filePath,
        line: m.startLineNumber || 1,
        column: m.startColumn || 1,
        severity: m.severity === 4 ? 'warning' : m.severity === 2 || m.severity === 1 ? 'info' : 'error',
        message: String(m.message || ''),
        source: m.source ? `monaco:${m.source}` : 'monaco',
      })).filter(m => m.message);
      if (list.length) monacoMarkersByFile.set(filePath, list);
      else monacoMarkersByFile.delete(filePath);
      rebuild();
    }

    function setRuntimeErrors(messages, sourceLabel = 'preview') {
      runtimeItems.length = 0;
      const fm = (typeof Forge.state.getFiles === 'function' ? Forge.state.getFiles() : Forge.state.files) || {};
      for (const m of (messages || [])) {
        const parsed = parseRuntimeMessage(m, fm);
        if (parsed) {
          parsed.source = sourceLabel;
          runtimeItems.push(parsed);
        }
      }
      rebuild();
    }

    function clearRuntimeErrors() {
      if (!runtimeItems.length) return;
      runtimeItems.length = 0;
      rebuild();
    }

    function getAll() {
      return combined.slice();
    }

    function getSummary() {
      const errors = combined.filter(d => d.severity === 'error').length;
      const warnings = combined.filter(d => d.severity === 'warning').length;
      return { items: combined.slice(), errors, warnings, total: combined.length };
    }

    // Wire real event sources
    Forge.events.on('ide:file-saved', () => runStaticAnalysis());
    Forge.events.on('ide:draft-changed', () => runStaticAnalysis());
    Forge.events.on('ide:tree-changed', () => runStaticAnalysis());
    Forge.events.on('ide:synced', () => runStaticAnalysis());
    Forge.events.on('project:cleared', () => {
      staticItems.length = 0;
      monacoMarkersByFile.clear();
      runtimeItems.length = 0;
      rebuild();
    });
    Forge.events.on('preview:runtime-errors', payload => {
      setRuntimeErrors(payload && payload.errors ? payload.errors : [], (payload && payload.source) || 'preview');
    });
    Forge.events.on('gate:held', payload => {
      if (payload && Array.isArray(payload.errors)) {
        setRuntimeErrors(payload.errors, 'gate');
      }
    });
    Forge.events.on('gate:passed', () => {
      clearRuntimeErrors();
    });
    Forge.events.on('error:recorded', entry => {
      if (entry && (entry.code === 'PYTHON_RUN_ERROR' || entry.code === 'SANDBOX_RUN_ERROR' || entry.code === 'CLICK_TEST_ERROR')) {
        const fm = (typeof Forge.state.getFiles === 'function' ? Forge.state.getFiles() : Forge.state.files) || {};
        const parsed = parseRuntimeMessage(entry.message, fm);
        if (parsed) {
          parsed.source = entry.code.toLowerCase();
          runtimeItems.push(parsed);
          rebuild();
        }
      }
    });

    return {
      analyzeFile,
      runStaticAnalysis,
      setMonacoMarkers,
      setRuntimeErrors,
      clearRuntimeErrors,
      getAll,
      getSummary,
    };
  }

  Forge.ide = Forge.ide || {};
  Forge.ide.diagnostics = createDiagnosticsEngine();

  Forge.modules.register('editor/diagnostics', {
    layer: 'ide',
    responsibility: 'Real static syntax/reference checks, Monaco marker ingestion, and preview/gate runtime diagnostics',
    exports: ['Forge.ide.diagnostics'],
  });
})(typeof globalThis !== 'undefined' ? globalThis : window);
