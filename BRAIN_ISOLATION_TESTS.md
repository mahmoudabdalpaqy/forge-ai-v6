# BRAIN_ISOLATION_TESTS.md — Security & Isolation Verification

## Test Suites Covering Brain Isolation & Security
- `tests/brain/phase4-reference-isolation.test.js`
- `tests/brain/security-memory.test.js`
- `tests/brain/phase4-workflow-ui.test.js`

---

## Verified Security Boundaries

1. **Default-Deny on Registration**
   - Registering all 5 reference brains results in `0` granted permissions across every brain (`getGrantedPermissions(id).length === 0`).
   - Operations fail cleanly with `Default-deny blocked ...` until an explicit trusted host/user grant is performed.

2. **Privilege Escalation Blocking**
   - Self-escalation (`grantPermission('spec.frontend', 'file.write', { callerBrainId: 'spec.frontend' })`) is rejected and recorded in `Forge.brain.audit`.
   - Cross-brain tampering (`grantPermission('spec.security', 'file.delete', { callerBrainId: 'core.architect' })`) is rejected and emitted on `brain:permission-denied`.

3. **Path Confinement & Read-Only Specialists**
   - `spec.frontend` may write within its declared `pathScopes` (`src/**`, `index.html`, `style.css`, `app.js`, `public/**`), and is blocked from writing `config/prod.json`, `server/.env`, or traversal paths (`../etc/passwd`, `/etc/passwd`).
   - `spec.security` and `spec.reviewer` have zero write/delete permissions and are blocked from mutating or deleting project files.

4. **OS / Terminal Execution Gate**
   - `terminal.execute` and `package.install` remain blocked in the browser sandbox even if explicitly granted, unless an independent `externalExecutionGate` is attached.

5. **Cross-Brain Memory Isolation & Secret Redaction**
   - Direct cross-brain memory reads (`callerBrainId !== brainId`) are refused (`isolation violation`).
   - `shareWith(...)` refuses transfer when `allowCrossBrainSharing` is `false`.
   - API keys/tokens matching provider patterns (e.g., `AIza...`, `sk-...`) are scrubbed via `Forge.security.redactSecrets` before persisting or logging.
   - Corrupted JSON in `forge.brain.mem.<brainId>` resets safely without crashing the app.

6. **Prompt-Injection Neutralization & Suspension**
   - `Forge.brain.manager.sanitizeUntrustedInput()` wraps project/user input inside `[BEGIN_UNTRUSTED_PROJECT_DATA] ... [END_UNTRUSTED_PROJECT_DATA]` and neutralizes override markers (`ignore previous instructions`, `<|system|>`, `bypass permission`).
   - `Forge.brain.manager.disable(brainId, reason)` immediately suspends a brain and prevents `activate()` (`BRAIN_DISABLED`).

7. **Safe DOM Rendering in Integrated UI**
   - `brain/brains-ui.js` uses pure `document.createElement` + `.textContent` with `_rawInnerHTMLWrites.length === 0`, preventing DOM XSS from untrusted filenames, descriptions, errors, or model output.

---

## Honest Isolation Boundary Caveat
Current runtime isolation runs inside the browser JavaScript process (`soft-sandbox` / `browser-in-process`). It enforces logical context, memory, path-scope, and permission-facade boundaries, **not** OS/hardware process or container isolation.
