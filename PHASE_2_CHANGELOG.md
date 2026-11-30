# Forge AI — Phase 2 Changelog

## Added
- Installed `monaco-editor` (`0.58.0`, MIT) locally for offline-capable code editing, syntax highlighting, and language worker diagnostics (`HTML`, `CSS`, `JavaScript`, `TypeScript`, `JSON`, `Python`, `Markdown`).
- Created `editor/editor-state.js` (`Forge.ide.workspace`):
  - Multi-tab management (`openFile`, `closeTab` with unsaved-edit confirmation).
  - Unsaved draft tracking (`updateDraft`, `saveFile`, `saveAll`, `discardDraft`).
  - Cursor & scroll `viewState` persistence per file across tab switches.
  - Real file/folder tree builder (`buildTree`) and CRUD (`createFile`, `createFolder`, `renameEntry`, `deleteEntry` with user confirmation and path-traversal / unsafe-key validation).
  - Project-wide Search & Replace (`searchProject`, `replaceInFile`, `replaceAllInProject` with user confirmation).
- Created `editor/diagnostics.js` (`Forge.ide.diagnostics`):
  - Real static checks for `.json`, `.js`/`.mjs`, `.css`, `.py`, and `.html` local asset references.
  - Monaco worker marker ingestion (`setMonacoMarkers`).
  - Live preview / gate runtime error ingestion (`preview:runtime-errors`, `gate:held`, `error:recorded`).
- Created `editor/monaco-adapter.js` (`Forge.ide.editor`):
  - Local AMD loader (`./vendor/monaco/vs/loader.js`), `forge-dark` theme, model lifecycle & disposal on close/rename/delete, `ResizeObserver` layout handling, productivity commands (`Undo`, `Redo`, `Format Document`, `Find`, `Go to Line`, `Code Folding`, `Minimap`), keyboard shortcuts (`Ctrl/Cmd+S`, `Ctrl/Cmd+Shift+S`, `Ctrl/Cmd+G`), and clean fallback editor surface.
- Created `editor/ide-shell.js` (`Forge.ide.shell`):
  - Resizable 3-column + bottom Diagnostics workbench inside `#t-code` with Explorer/Search sidebar, multi-tab bar, inline prompt bar, Monaco host, Diagnostics panel with click-to-jump navigation, and toggleable Sandboxed Preview panel that refreshes on save.
  - Responsive layout rules for screens `<= 900px`.
  - `beforeunload` guard when unsaved IDE drafts exist.
- Created `tests/editor/ide.test.js` with 5 automated test suites covering IDE modules, languages, tabs/cursor/unsaved/save, Explorer CRUD, Project Search & Replace, Diagnostics navigation, and Sandboxed Preview isolation.
- Created documentation: `EDITOR_ARCHITECTURE.md`, `PHASE_2_REPORT.md`, `PHASE_2_CHANGELOG.md`.

## Changed
- `vite.config.ts`: Added dev middleware serving `/vendor/monaco/vs/*` from `node_modules/monaco-editor/min/vs/*` and production build copy of `editor/` and `vendor/monaco/vs/`.
- `index.html`: Loaded `editor/editor-state.js`, `editor/diagnostics.js`, `editor/monaco-adapter.js`, and `editor/ide-shell.js` after `app13.js`.
- `app.js`: Added `Forge.state.getFiles` / `Forge.state.replaceFiles`, activated `Forge.ide.onActivate()` on `code` tab switch, and synced `Forge.ide.syncFromFiles()` in `showCode()` while keeping `#files` / `#src` XSS-safe updates intact.
- `style.css`: Added dark IDE styling matching Forge's existing theme (`#0f1115`, `#171a21`, `#6ea8ff`).
- `tests/helpers/fixtures.js`: Added `editor/*.js` to `FORGE_SCRIPTS` and `classList.add`/`remove` + textarea cursor fields on `MockElement`.
- `scripts/check-syntax.mjs` & `package.json`: Added `editor/*.js` and `tests/editor/ide.test.js` (`test:editor` + `npm test`).
