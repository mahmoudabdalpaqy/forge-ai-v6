# Forge AI — Editor Architecture (Phase 2)

## 1. Overview

Phase 2 upgrades the `#t-code` ("Files") view into a modular, browser-native **Professional IDE Workbench** built directly on top of the Phase 1B `Forge` core (`Forge.events`, `Forge.errors`, `Forge.modules`, `Forge.storage`, `Forge.state`, `Forge.security`, `Forge.preview`).

Zero duplicate state or parallel event systems were introduced. All AI builds, checkpoints, undo snapshots, and project imports continue to share the single authoritative `files` / `Forge.state.files` project store.

---

## 2. Module Breakdown (`/editor/`)

| Module | Registered Name | Responsibility |
|---|---|---|
| `editor/editor-state.js` | `editor/editor-state` | Multi-tab list, active file, unsaved draft buffer (`drafts` + `dirtyFiles`), per-file `viewStates` (cursor & scroll), virtual/real folder tree builder, safe path validation, File/Folder CRUD, and project-wide Search & Replace. |
| `editor/diagnostics.js` | `editor/diagnostics` | Real diagnostics aggregator merging static file checks (`JSON`, `JS`, `CSS`, `Python`, `HTML` relative references), Monaco language worker markers, and live sandboxed preview / gate runtime errors. |
| `editor/monaco-adapter.js` | `editor/monaco-adapter` | Local offline loader for `monaco-editor` (`./vendor/monaco/vs/loader.js`), `ITextModel` cache & disposal on tab close/rename/delete, `forge-dark` theme, language configuration, cursor/viewState persistence, productivity shortcuts, and fallback surface. |
| `editor/ide-shell.js` | `editor/ide-shell` | Workbench DOM inside `#t-code`: toolbar, resizable Explorer/Search sidebar, multi-tab strip with unsaved indicators, inline prompt bar, Monaco host, resizable Diagnostics panel, and resizable Sandboxed Preview split. |

---

## 3. Monaco Offline Delivery & Vite Integration

- **`monaco-editor`** (MIT License) is installed as a project dependency.
- **No CDN dependency**: `vite.config.ts` serves `/vendor/monaco/vs/*` directly from `node_modules/monaco-editor/min/vs/*` during `vite dev` (with strict path-boundary checks) and copies `node_modules/monaco-editor/min/vs` into `dist/vendor/monaco/vs` along with `editor/` during `vite build`.
- All language workers (`editor.worker`, `ts.worker`, `json.worker`, `css.worker`, `html.worker`) resolve locally from `./vendor/monaco/vs/assets/`, enabling full offline operation once built.

---

## 4. Data Flow & Security Preserved

1. **Draft Isolation & Unsaved Protection**:
   - Editing in Monaco updates `workspace.drafts` and sets `dirtyFiles` without mutating saved `files[path]` or overwriting live preview until the user explicitly saves (`Save`, `Save All`, or `Ctrl/Cmd+S`).
   - Closing a dirty tab or navigating away (`beforeunload`) warns the user before discarding unsaved edits.
2. **Preview Isolation**:
   - `#ide-prev-frame` uses `sandbox="allow-scripts allow-modals allow-forms allow-pointer-lock"` and `referrerpolicy="no-referrer"`.
   - It renders exclusively via `Forge.preview.assemble(files)` (saved files only) and validates runtime errors via Phase 1A's hardened `Forge.preview.checkWeb` (`sandboxRun` token/source/origin checks).
   - Memory-only API keys in `Forge.security` are never passed to Monaco models, `localStorage` IDE preferences, or the preview iframe.
3. **Backward Compatibility**:
   - `app.js`'s `showCode()` continues updating `#files` and `#src` via `textContent` (preserving `tests/security/xss.test.js` and `#depchk`/`#depout` integration).
