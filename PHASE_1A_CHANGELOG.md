# Forge AI — Phase 1A Changelog (Security Hardening + Automated Tests)

## Modified Existing Files (Working Copy in Workspace Root)
*Note: The original unmodified baseline is preserved in `original/` and `public/assets/aistudio/`.*

### `index.html`
- Reduced `#frame` iframe `sandbox` permissions by removing `allow-popups`, retaining `allow-scripts allow-modals allow-forms allow-pointer-lock`, and keeping `allow-same-origin` disabled.
- Added `referrerpolicy="no-referrer"` on `#frame`.
- Synced `<meta name="description">`, `og:title`, `og:description`, and `og:type` metadata.
- Preserved exact `<script>` load order (`app.js` through `app13.js`) and `style.css`.

### `app.js`
- **Memory-only API Key Vault**: Replaced persistent key storage in `forge.cfg` (`localStorage`) with session-only in-memory storage (`_memKeys`) accessed via `getApiKey`, `setApiKey`, `clearApiKey`, `clearAllApiKeys`, `hasApiKey`, `maskApiKey`.
- **Legacy Storage Scrubbing**: Automatically strips any pre-existing `key` properties from `forge.cfg` in `localStorage` on startup and re-saves sanitized config (`sanitizeCfgForStorage`, `sanitizeEndpointForStorage`).
- **Secret Redaction**: Added `redactSecrets()` to strip active session keys, URL-encoded keys, `?key=` query params, `Bearer` tokens, `x-goog-api-key` headers, and standard API key prefixes from errors, chat logs (`add`, `fill`), `save()`, and `.zip` downloads.
- **XSS Hardening in Settings & DOM**: Rebuilt `settings()` using safe DOM creation (`document.createElement`, `.textContent`, `.value`, `new Option(...)`) instead of `innerHTML` interpolation of provider labels, status reasons (`e.why`), URLs, models, or remote `/models` API results. Switched `redraw()`, `showCode()`, `settings()`, and model `<select>` clearing from `innerHTML = ''` to `textContent = ''`. Added `escapeHtml`, `isSafeHttpUrl`, `sanitizeFilesMap`, `sanitizeHistList`, and `sanitizeProjectImport`.
- **Isolated Preview Assembly**: Updated `assemble(fileMap = files)` to accept an explicit `fileMap` parameter and escape `</style` in inlined CSS as well as `</script` in inlined JS.

### `app2.js`
- **Hardened `sandboxRun` & `postMessage`**:
  - Replaced `Math.random()` session ID with cryptographic `newSandboxSessionId()` (`crypto.randomUUID` / `crypto.getRandomValues`) plus a per-session `token`.
  - Restricted `postMessage` `targetOrigin` via `sandboxTargetOrigin()` (uses `location.origin` when non-null instead of `'*'`).
  - Added `isValidSandboxMessage()` validating `e.source === f.contentWindow`, `e.origin`, non-array object structure, `fid`, `token`, allowlisted `type` (`log`, `error`, `click`, `done`), and string `m` payload, plus message count/length caps.
  - Ensured deterministic `cleanup()` (`clearTimeout`, `removeEventListener`, `f.remove()`) on completion (`done` signal), timeout, or error.
  - Added `referrerpolicy="no-referrer"` on sandboxed test iframes.
- **Gate Check Isolation Support**: Updated `runPy(code, fileMap = files)` and `checkWeb(fileMap = files)` to accept an explicit `fileMap`.
- **Secret Redaction**: Applied `redactSecrets()` to provider error messages in `ask()` and `hist` entries in `send()`.

### `app3.js`
- Updated `runCheck(fileMap = files)` to pass `fileMap` explicitly to `checkWeb(fileMap)` and `runPy(fileMap['main.py'], fileMap)`.
- Replaced `innerHTML` string interpolation in the `settings()` provider status panel with safe DOM construction (`textContent` + `isSafeHttpUrl` check).
- Applied `redactSecrets()` to provider error logs in `ask()`.

### `app4.js`
- Applied `redactSecrets()` to `testProv()` error output, `#memt` updates, and `buildProjectExport()` (`#expp`).
- Updated `#impp` project import to validate and sanitize imported data with `sanitizeProjectImport()` (blocking `__proto__`, `constructor`, `prototype`, and stripping any `cfg`/`key` fields).
- Updated the Help text (`HOW`) to accurately state that keys are kept in memory for the current session only and cleared on reload.

### `app5.js`
- Applied `redactSecrets()` to `runSave()` (`err`, `partial`, `text`) before writing `forge.run` to `localStorage` and `IndexedDB`.

### `app6.js`
- Updated Gemini deprecated-model reset to use `hasApiKey(e)` instead of reading `e.key`.
- Sanitized IndexedDB autosave writes and restores via `sanitizeFilesMap`, `sanitizeHistList`, `sanitizeProjectImport`, and `redactSecrets()`.

### `app7.js`
- Applied `redactSecrets()` to queue step `result` summaries before persisting to `localStorage` / `IndexedDB`.

### `app8.js`
- Filtered out unsafe prototype keys (`UNSAFE_KEYS`) in `parseEdits()` and `applyEdits()`.

### `app9.js`
- **Race-Free Isolated Gate Check**: Removed the global `files` swap (`const real = files; files = tmp; ... finally { files = real }`) from `gateCheck`.
- Added `buildGateSnapshot(fs, baseFiles)` and updated `gateCheck(fs, baseFiles = files, checkFn = runCheck)` to run static and runtime checks against an isolated copy passed explicitly to `checkFn`.
- Updated `cpMake(label, sourceFiles = files)` and `cpRevert` to sanitize file maps and preserve Checkpoints, Held Patch (`Apply anyway`), Auto Gate, Rollback, and 1 automatic repair round.
- Handled `EvalError` gracefully in `staticErrs()` if CSP disallows `new Function` syntax parsing.

### `app13.js`
- **Safe Interaction Testing**: Replaced blind `clickScript()` with allowlist-based non-destructive interaction testing (`SAFE_CLICK_SELECTOR` + `isSafeClickTarget()`):
  - Blocks Delete/Remove/Clear, Submit/Send/Publish (including `input[type=submit]`, `button[type=submit]`, implicit `<form>` submit buttons, `formaction`), Pay/Purchase/Checkout, Logout/Sign out, Arabic destructive/mutating labels, external/new-tab/download links, dangerous `data-*` attributes, dangerous inline `onclick` handlers (`fetch`, `XMLHttpRequest`, `submit`, `location=`, `open`), disabled elements, and hidden elements.
  - Removed `window.confirm = () => true` and `window.prompt = () => 'test'` overrides so user confirmation protections are never bypassed.
  - Added capture-phase `submit` prevention inside the test harness.
  - Enforced `maxElements` (25) and `maxDurationMs` (3500ms) caps, clear structured logging (`CLICKTEST`, `CLICKSKIP`, `CLICK #`, `CLICKOK #`, `CLICKTIMEOUT`, `ERROR`, `CLICKDONE`), and per-element `try/catch` error isolation.
  - Updated `clickTest(fileMap = files)` and `runCheck(fileMap = files)` to pass `fileMap` explicitly and integrate cleanly with `sandboxRun` session `id`, `token`, and `targetOrigin`.

### Configuration & Tooling
- `package.json`: Added `"test"`, `"test:security"`, and `"check:syntax"` scripts.
- `vite.config.ts`: Added static copy of `style.css` and `app.js`..`app13.js` into `dist/` during `vite build`.
- `tsconfig.json`: Scoped `include` to `src` and `vite.config.ts`, excluding `original`, `public`, and `dist`.
- `metadata.json`: Set app name and description.

## New Files Added
- `original/*` — Untouched baseline copy of all 15 original Forge files.
- `scripts/check-syntax.mjs` — Cross-platform `node --check` runner for all Forge JS and test files.
- `tests/helpers/fixtures.js` — Lightweight Node `vm` + mock DOM/browser test harness loading real `app.js`..`app13.js` in order.
- `tests/security/click-test.test.js` — Automated tests for Safe Interaction Testing.
- `tests/security/api-keys.test.js` — Automated tests for API key lifecycle, memory-only storage, export/backup safety, and secret redaction.
- `tests/security/gate-check.test.js` — Automated tests for isolated Gate Check, concurrency safety, Held Patch, and Rollback.
- `tests/security/preview-messaging.test.js` — Automated tests for iframe sandbox permissions and `postMessage` validation/isolation/cleanup.
- `tests/security/xss.test.js` — Automated tests for XSS prevention and project import sanitization.
- `tests/compatibility.test.js` — Compatibility tests for Forge modes, preview assembly, Python fileMap isolation, and local providers.
- `PHASE_1A_SECURITY_REPORT.md` — Comprehensive Arabic Phase 1A security report.
- `PHASE_1A_CHANGELOG.md` — Detailed changelog of Phase 1A modifications and additions.
- `walkthrough.md` — Security summary and PoC verification walkthrough.
