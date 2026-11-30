# Security Summary

**Reviewed Files**: 15 original Forge files (`index.html`, `style.css`, `app.js`–`app13.js`)  
**Issues Resolved**: 5 verified security issues (plus compatibility & isolation hardening across dependent modules)

### Issues Resolved
| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| Unsafe Automated Click Testing | `app13.js` | 24–31 | `clickScript()` blindly clicked buttons/submits/handlers and stubbed `window.confirm = () => true` and `window.prompt = () => 'test'`. | High | Fixed | Replaced with allowlist-based Safe Interaction Testing (`isSafeClickTarget`), blocking Delete/Submit/Pay/Logout/external links/form submissions, removing `confirm`/`prompt` overrides, adding max limits, and isolating per-element errors. |
| Persistent API Key Storage | `app.js` | 5–7, 110 | Provider API keys were persisted in plaintext inside `localStorage` (`forge.cfg`), rendered into DOM `innerHTML` `value="..."`, and could leak into error messages. | High | Fixed | Moved keys to a session-only in-memory vault (`_memKeys`), scrubbed legacy keys from `localStorage` on startup, masked keys in Settings UI, and added `redactSecrets()` across errors, logs, exports, and backups. |
| Global State Race in Gate Check | `app9.js` | 19–23 | `gateCheck(fs)` temporarily reassigned global `files = tmp` across an async `await runCheck()`, risking concurrent interference and partial state exposure. | Medium | Fixed | Refactored `gateCheck(fs, baseFiles, checkFn)` and downstream `runCheck` / `checkWeb` / `assemble` / `runPy` / `clickTest` to pass an isolated snapshot explicitly without mutating global `files`. |
| Weak `postMessage` & Iframe Sandbox | `index.html`, `app2.js` | `index.html:18`, `app2.js:32–35` | `#frame` allowed `allow-popups`; `sandboxRun` used predictable `Math.random()` IDs, `'*'` targetOrigin, no `e.source`/`e.origin` checks, and no payload schema validation. | High | Fixed | Removed `allow-popups` (kept `allow-same-origin` disabled), added `referrerpolicy="no-referrer"`, cryptographic session ID + token, `e.source` & `e.origin` checks, strict message schema validation, `sandboxTargetOrigin()`, and deterministic listener/timer cleanup. |
| Unsanitized HTML Injection (XSS) | `app.js`, `app3.js` | `app.js:107–121`, `app3.js:80–81` | `settings()` interpolated provider names, status `why`, URLs, `key`, and remote `/models` API lists directly into `innerHTML`. | High | Fixed | Replaced dynamic `innerHTML` rendering with `document.createElement`, `.textContent`, `.value`, `new Option(...)`, `isSafeHttpUrl()`, and `sanitizeProjectImport()` prototype-pollution filtering. |

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| Preview Isolation | `index.html`, `app2.js` | Preview `#frame` uses opaque origin (`allow-same-origin` omitted), preventing preview scripts from reading parent `localStorage`, `IndexedDB`, or in-memory API keys. |
| Chat & Code Rendering | `app.js` | `add()`, `fill()`, `redraw()`, and `showCode()` render untrusted text, filenames, and code strictly through `.textContent`. |
| Checkpoints & Held Patch | `app9.js` | Failed patches are held in `heldPatch` without modifying `files`; Checkpoints and `cpRevert()` preserve full rollback capability. |

## PoC Verification

### 1. Unsafe HTML / XSS in Settings & Remote `/models` Response
#### Summary
| Field | Value |
|---|---|
| Issue Type | Unsanitized HTML Injection (DOM XSS) |
| Impact | High |
| Affected File | `app.js:107-121` (original) |
| Test Scenario | Remote `/models` response returning `{"data":[{"id":"</option><img src=x onerror=alert(1)>"}]}` and provider label/why `<img src=x onerror=alert(1)>` |

#### How It Was Fixed
`settings()` now builds all provider cards and `<select>` `<option>` elements programmatically with `document.createElement`, `.textContent`, `.value`, and `new Option(...)`, eliminating HTML parsing of untrusted strings.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Malicious model ID `</option><img src=x onerror=alert(1)>` arrives from `listModels(e)` in `app.js`. | Untrusted string enters `.lm` handler |
| 2 | Handler clears `<select>` via `mSel.textContent = ''` and inserts `new Option(n, n, false, n === e.model)` (`app.js`). | Browser treats payload as plain option text, never HTML |
| 3 | Verified by `tests/security/xss.test.js` (`_rawInnerHTMLWrites.length === 0`). | **Handled Safely** |

#### Conclusion
**Fix Verified** - Untrusted strings from provider metadata or `/models` API responses can no longer break out of HTML tags or execute scripts.

### 2. Spoofed / Cross-Session `postMessage` in `sandboxRun`
#### Summary
| Field | Value |
|---|---|
| Issue Type | Cross-Window Message Spoofing |
| Impact | High |
| Affected File | `app2.js:32-35` (original) |
| Test Scenario | Spoofed `message` event with wrong `source`, unexpected `origin`, invalid `token`, or non-object payload |

#### How It Was Fixed
`sandboxRun` binds each run to a cryptographic `id` + `token`, checks `e.source === f.contentWindow` and `e.origin`, validates message type/schema via `isValidSandboxMessage()`, and cleans up listeners and timers on completion or timeout.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Forged `message` event arrives at `window` listener inside `sandboxRun` (`app2.js`). | Event enters `on(e)` |
| 2 | `isValidSandboxMessage(e, expected)` checks `e.source`, `e.origin`, `fid`, `token`, `type`, and `typeof e.data.m === 'string'`. | Spoofed/late message rejected immediately |
| 3 | Verified by `tests/security/preview-messaging.test.js`. | **Handled Safely** |

#### Conclusion
**Fix Verified** - Only authenticated messages from the active sandboxed iframe session are accepted.
