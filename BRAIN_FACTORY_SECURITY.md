# BRAIN_FACTORY_SECURITY.md

## 1. Security Model: Zero Implicit Trust
Generated, edited, LLM-assisted, and imported brain definitions are treated as **untrusted data declarations** — never executable code.

## 2. Independent Security Audit (`validateBrainSecurity`)
Every candidate passes through standalone checks before staging approval and again immediately before `registerGeneratedBrain()`:
1. **No Executable Code**: Rejects functions (`typeof value === 'function'`) and keys in `EXECUTABLE_KEYS` / `FORBIDDEN_FACTORY_KEYS` (`eval`, `script`, `rawCode`, `codeBody`, `execFn`, `handler`, `fn`, `functionBody`).
2. **Prototype Pollution Prevention**: Raw string regex check `scanRawJsonForUnsafeKeys()` plus deep property scan (`Object.getOwnPropertyNames`) block `__proto__`, `constructor`, and `prototype`.
3. **Anti-Bypass Enforcement**: Rejects any definition containing `allowAutoGrant`, `autoGrant`, `autoApprove`, `bypassAudit`, `disableAudit`, `skipAudit`, `grantAllPermissions`, `allowSecretsAccess`, `bypassPermissions`, `defaultDeny === false`, or pre-populated `permissionProfile.granted`.
4. **Host Permission Ceiling**:
   - Allowed factory request ceiling: `project.read`, `project.write`, `project.create`, `file.read`, `file.write`, `file.create`, `model.invoke`, `memory.read`, `memory.write`, `brain.communicate`.
   - High-risk capabilities (`project.delete`, `file.delete`, `terminal.execute`, `package.install`, `network.access`) are blocked for factory-generated brains unless explicitly authorized by host options.
5. **Path Scope Hardening**: Rejects `..` traversal, absolute Unix/Windows/home paths (`/`, `C:`, `\`, `~/`), and sensitive targets (`.env`, `secret*`, `id_rsa`). Warns with `high` risk level if `file.write` / `project.write` is requested without narrowing `pathScopes`.
6. **Memory Isolation**: Blocks `allowCrossBrainSharing: true` unless explicitly enabled at host level.
7. **Embedded Secret Scanning**: Rejects definitions matching token patterns (`AIza...`, `sk-...`, `ghp_...`) and redacts strings via `Forge.security.redactSecrets()`.
8. **Mandatory Default-Deny Registration**: `registerGeneratedBrain()` calls `Forge.brain.permissions.revokeAll(brainId)` after registering, ensuring `0` granted permissions at creation time.

## 3. Untrusted Model Output & Prompt Injection Protections
When `createBrainDraft(..., { useModel: true })` calls local-first `Forge.models.invoke()`:
- User prompt is framed through `Forge.brain.manager.sanitizeUntrustedInput()` to separate instructions from untrusted content.
- Response size is capped at `65,536` bytes (`MAX_MODEL_JSON_BYTES`).
- Prototype pollution (`__proto__`, `constructor`, `prototype`) and executable keys (`script`, `eval`, etc.) abort parsing and trigger clean fallback to `mode: 'manual-fallback'`.
- Any `permissionProfile`, `securityRequirements`, or `memoryProfile` proposed by the model is stripped and logged in `modelAssistance.ignoredUntrustedFields` — the LLM **never** assigns permissions.
- Cloud/paid fallback from local failure remains disabled (`allowCloudFallback: false`).

## 4. Audit Logging & Safe DOM
- All Factory audit decisions (`register-brain`, `cancel-preview`, `create-version`, `rollback-version`, `import-brain`) are appended to the immutable, secret-redacted `Forge.brain.audit` ledger (`brain/permission-guard.js`).
- `brain/factory-ui.js` uses `document.createElement` + `textContent` exclusively (`0` dynamic `innerHTML` writes).
