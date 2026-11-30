import test from 'node:test';
import assert from 'node:assert/strict';
import { createForgeRuntime } from '../helpers/fixtures.js';

test('IDE modules register cleanly and detect all 7 required languages', () => {
  const rt = createForgeRuntime();
  try {
    const res = rt.run(`(() => {
      const mods = ['editor/editor-state', 'editor/diagnostics', 'editor/monaco-adapter', 'editor/ide-shell']
        .map(n => Forge.modules.get(n));
      const ws = Forge.ide.workspace;
      const langs = {
        html: ws.detectLanguage('index.html'),
        css: ws.detectLanguage('styles/app.css'),
        js: ws.detectLanguage('src/main.js'),
        ts: ws.detectLanguage('src/types.ts'),
        json: ws.detectLanguage('package.json'),
        py: ws.detectLanguage('main.py'),
        md: ws.detectLanguage('README.md'),
      };
      return { modsOk: mods.every(Boolean), langs };
    })()`);

    assert.equal(res.modsOk, true);
    assert.deepEqual(JSON.parse(JSON.stringify(res.langs)), {
      html: 'html',
      css: 'css',
      js: 'javascript',
      ts: 'typescript',
      json: 'json',
      py: 'python',
      md: 'markdown',
    });
  } finally {
    rt.destroy();
  }
});

test('IDE opens files, switches tabs, preserves cursor/viewState, tracks unsaved changes, prevents data loss, and saves', () => {
  const rt = createForgeRuntime({ confirms: [false, true] });
  try {
    const out = rt.run(`(() => {
      const ws = Forge.ide.workspace;
      const ed = Forge.ide.editor;
      ws.createFile('index.html', '<!doctype html>\\n<h1>Hi</h1>\\n<p>Body</p>');
      ws.createFile('app.js', 'const x = 1;\\nconsole.log(x);\\nconsole.log(x + 1);');

      // Open index.html and move cursor to line 3 col 4
      ws.openFile('index.html');
      ed.goToLocation('index.html', 3, 4);
      ws.setViewState('index.html', { cursorLine: 3, cursorColumn: 4 });

      // Switch to app.js and modify without saving
      ws.openFile('app.js');
      ws.updateDraft('app.js', 'const x = 42;\\nconsole.log(x);\\nconsole.log(x + 1);');
      const dirtyBefore = ws.isDirty('app.js');
      const hasUnsavedBefore = ws.hasUnsavedChanges();
      const savedBeforeClose = files['app.js'];

      // Attempt to close dirty tab -> confirm[0] is false -> MUST cancel and preserve draft!
      const closeCancelled = ws.closeTab('app.js');
      const stillOpen = ws.getOpenTabs().includes('app.js');
      const draftPreserved = ws.getContent('app.js').includes('42');

      // Switch back to index.html and verify preserved cursor position
      ws.openFile('index.html');
      const restoredVs = ws.getViewState('index.html');

      // Save app.js -> persists to files & localStorage and clears dirty flag
      const saveRes = ws.saveFile('app.js');
      const dirtyAfterSave = ws.isDirty('app.js');
      const persisted = JSON.parse(localStorage.getItem('forge.files'))['app.js'];

      // Now modify again and close with confirm[1] === true
      ws.updateDraft('app.js', 'const x = 99;');
      const closeConfirmed = ws.closeTab('app.js');

      return {
        dirtyBefore,
        hasUnsavedBefore,
        savedBeforeClose,
        closeCancelled,
        stillOpen,
        draftPreserved,
        restoredVs,
        saveRes,
        dirtyAfterSave,
        persisted,
        closeConfirmed,
        tabsAfterClose: ws.getOpenTabs(),
      };
    })()`);

    assert.equal(out.dirtyBefore, true);
    assert.equal(out.hasUnsavedBefore, true);
    assert.ok(out.savedBeforeClose.startsWith('const x = 1;'));
    assert.equal(out.closeCancelled.cancelled, true);
    assert.equal(out.stillOpen, true);
    assert.equal(out.draftPreserved, true);
    assert.equal(out.restoredVs.cursorLine, 3);
    assert.equal(out.restoredVs.cursorColumn, 4);
    assert.equal(out.saveRes.ok, true);
    assert.equal(out.dirtyAfterSave, false);
    assert.ok(out.persisted.includes('const x = 42;'));
    assert.equal(out.closeConfirmed.ok, true);
    assert.equal(out.closeConfirmed.cancelled, false);
    assert.deepEqual(Array.from(out.tabsAfterClose), ['index.html']);
  } finally {
    rt.destroy();
  }
});

test('File Explorer CRUD: create file/folder, rename file/folder, reject unsafe paths, and delete only after confirmation', () => {
  const rt = createForgeRuntime({ confirms: [false, true] });
  try {
    const out = rt.run(`(() => {
      const ws = Forge.ide.workspace;
      const unsafe1 = ws.createFile('../escape.js', 'x');
      const unsafe2 = ws.createFile('__proto__/bad.js', 'x');
      const folderOk = ws.createFolder('src/utils');
      const fileOk = ws.createFile('src/utils/math.js', 'export const add = (a, b) => a + b;');
      const treeBefore = ws.buildTree();

      // Rename file and folder
      const renFile = ws.renameEntry('src/utils/math.js', 'src/utils/calc.js');
      const renFolder = ws.renameEntry('src/utils', 'src/helpers');
      const existsRenamed = 'src/helpers/calc.js' in files;
      const oldGone = !('src/utils/math.js' in files);

      // Delete declined (confirm[0] === false) -> file preserved
      const delDeclined = ws.deleteEntry('src/helpers/calc.js');
      const stillExistsAfterDecline = 'src/helpers/calc.js' in files;

      // Delete confirmed (confirm[1] === true) -> file removed
      const delConfirmed = ws.deleteEntry('src/helpers/calc.js');
      const goneAfterConfirm = !('src/helpers/calc.js' in files);

      return {
        unsafe1,
        unsafe2,
        folderOk,
        fileOk,
        treeHasSrc: treeBefore.some(n => n.type === 'folder' && n.name === 'src'),
        renFile,
        renFolder,
        existsRenamed,
        oldGone,
        delDeclined,
        stillExistsAfterDecline,
        delConfirmed,
        goneAfterConfirm,
      };
    })()`);

    assert.equal(out.unsafe1.ok, false);
    assert.equal(out.unsafe2.ok, false);
    assert.equal(out.folderOk.ok, true);
    assert.equal(out.fileOk.ok, true);
    assert.equal(out.treeHasSrc, true);
    assert.equal(out.renFile.ok, true);
    assert.equal(out.renFolder.ok, true);
    assert.equal(out.existsRenamed, true);
    assert.equal(out.oldGone, true);
    assert.equal(out.delDeclined.cancelled, true);
    assert.equal(out.stillExistsAfterDecline, true);
    assert.equal(out.delConfirmed.ok, true);
    assert.equal(out.goneAfterConfirm, true);
  } finally {
    rt.destroy();
  }
});

test('Project Search & Replace finds file/line matches and replaces all only after user confirmation', () => {
  const rt = createForgeRuntime({ confirms: [false, true] });
  try {
    const out = rt.run(`(() => {
      const ws = Forge.ide.workspace;
      ws.createFile('a.js', 'const title = "OldName";\\nconsole.log("OldName");');
      ws.createFile('b.html', '<h1>OldName</h1>');

      const matches = ws.searchProject('OldName');
      // Declined replace-all (confirm[0] === false)
      const declined = ws.replaceAllInProject('OldName', 'NewName');
      const untouchedA = files['a.js'];

      // Confirmed replace-all (confirm[1] === true)
      const confirmed = ws.replaceAllInProject('OldName', 'NewName');
      const updatedA = files['a.js'];
      const updatedB = files['b.html'];

      return { matches, declined, untouchedA, confirmed, updatedA, updatedB };
    })()`);

    assert.equal(out.matches.length, 3);
    assert.equal(out.matches[0].file, 'a.js');
    assert.equal(out.matches[0].line, 1);
    assert.equal(out.matches[2].file, 'b.html');
    assert.equal(out.matches[2].line, 1);

    assert.equal(out.declined.cancelled, true);
    assert.ok(out.untouchedA.includes('OldName'));

    assert.equal(out.confirmed.ok, true);
    assert.equal(out.confirmed.filesChanged, 2);
    assert.equal(out.confirmed.replacements, 3);
    assert.equal(out.updatedA.includes('OldName'), false);
    assert.ok(out.updatedA.includes('NewName'));
    assert.equal(out.updatedB, '<h1>NewName</h1>');
  } finally {
    rt.destroy();
  }
});

test('Diagnostics engine aggregates real static, Monaco, and runtime errors, navigates to line, and syncs Preview securely', async () => {
  const rt = createForgeRuntime();
  try {
    const out = await rt.run(`(async () => {
      const ws = Forge.ide.workspace;
      const diag = Forge.ide.diagnostics;
      const ed = Forge.ide.editor;

      // Put an API key in vault and verify it NEVER enters preview srcdoc
      setApiKey(cfg.eps[0], 'AIzaSySecretDoNotLeakInPreview_123456');

      ws.createFile('data.json', '{\\n  "ok": true,\\n  broken\\n}');
      ws.createFile('index.html', '<link rel="stylesheet" href="missing.css">\\n<h1>Preview OK</h1>');
      ws.createFile('main.js', 'const a = 1;\\nconst b = 2;');

      diag.runStaticAnalysis();
      const staticSummary = diag.getSummary();

      // Simulate Monaco marker & preview runtime error
      diag.setMonacoMarkers('main.js', [{ startLineNumber: 2, startColumn: 7, severity: 8, message: 'Unused constant b', source: 'ts' }]);
      Forge.events.emit('preview:runtime-errors', { errors: ['ERROR ReferenceError: foo is not defined (line 2)'], source: 'preview' });
      const combined = diag.getSummary();

      // Jump to diagnostic location
      const firstErr = combined.items.find(i => i.file === 'data.json');
      const jumped = ed.goToLocation(firstErr.file, firstErr.line, firstErr.column);
      const activeAfterJump = ws.getActiveFile();

      // Render preview in IDE and test productivity undo/redo/format
      ws.openFile('main.js');
      ws.updateDraft('main.js', 'function f() {\\nreturn 1;\\n}');
      await ed.formatDocument();
      const formattedDraft = ws.getContent('main.js');
      const ta = document.querySelector('.ide-fallback-textarea');
      ta.value = 'function f() {\\n  return 2;\\n}';
      for (const fn of (ta.listeners.get('input') || [])) fn({ target: ta });
      ed.undo();
      const afterUndo = ws.getContent('main.js');
      ed.redo();
      const afterRedo = ws.getContent('main.js');
      ws.saveFile('main.js');
      await Forge.ide.refreshPreview(false);

      const frame = document.querySelector('#ide-prev-frame');
      return {
        staticErrors: staticSummary.errors,
        staticWarnings: staticSummary.warnings,
        combinedTotal: combined.total,
        hasMonacoMarker: combined.items.some(i => i.source === 'monaco:ts' && i.file === 'main.js'),
        hasRuntimeErr: combined.items.some(i => i.source === 'preview' && i.message.includes('ReferenceError')),
        jumped,
        activeAfterJump,
        formattedDraft,
        afterUndo,
        afterRedo,
        previewSandbox: frame.getAttribute('sandbox'),
        previewReferrer: frame.getAttribute('referrerpolicy'),
        previewHasHtml: frame.srcdoc.includes('<h1>Preview OK</h1>'),
        previewLeaksKey: frame.srcdoc.includes('AIzaSySecretDoNotLeakInPreview_123456'),
      };
    })()`);

    assert.ok(out.staticErrors >= 1);
    assert.ok(out.staticWarnings >= 1);
    assert.equal(out.hasMonacoMarker, true);
    assert.equal(out.hasRuntimeErr, true);
    assert.equal(out.jumped, true);
    assert.equal(out.activeAfterJump, 'data.json');
    assert.equal(out.formattedDraft, 'function f() {\n  return 1;\n}');
    assert.ok(out.afterUndo.includes('return 1;'));
    assert.ok(out.afterRedo.includes('return 2;'));
    assert.equal(out.previewSandbox, 'allow-scripts allow-modals allow-forms allow-pointer-lock');
    assert.equal(out.previewReferrer, 'no-referrer');
    assert.equal(out.previewHasHtml, true);
    assert.equal(out.previewLeaksKey, false);
  } finally {
    rt.destroy();
  }
});
