# BRAIN_IMPORT_EXPORT.md

## 1. Export Format (`forge.brain.definition/v1`)
`Forge.brain.factory.exportBrainDefinition(brainId, version?)` produces a sanitized, deterministic JSON document:
- Envelope: `{ schema: "forge.brain.definition/v1", exportedAt, definition }`
- Filename suggestion: `<slugified-brainId>-v<version>.brain.json`
- Secret Redaction: Serialized JSON passes through `Forge.security.redactSecrets()` before export.

## 2. Untrusted Import Pipeline (`importBrainDefinition`)
Imported JSON is treated strictly as untrusted external data and follows fail-closed checks:
1. **Payload Size Ceiling**: Rejects inputs exceeding `MAX_IMPORT_BYTES` (`131,072` bytes / 128 KB).
2. **Raw Prototype-Pollution Scan**: Rejects raw JSON text containing `"__proto__"`, `"constructor"`, or `"prototype"` keys prior to/alongside `JSON.parse()`.
3. **Syntax & Structural Check**: Requires valid JSON representing a plain non-array object.
4. **Forbidden Key & Credential Key Scan**: Rejects `FORBIDDEN_FACTORY_KEYS` (executable properties, `autoGrant`, `disableAudit`, etc.) as well as top-level/definition `apiKey`, `secret`, or `token` keys.
5. **Pre-Grant Stripping**: Removes any `permissionProfile.granted` or `permissionProfile.autoGrant` properties.
6. **Staged Approval Guarantee**: Never registers directly into `Forge.brain.registry`. Returns `{ ok, imported: false, stagedForApproval: true, preview }`, routing the validated candidate through `prepareBrainRegistration()` (including `detectConflicts`, `validateBrainSecurity`, and `testBrainDraft`) for explicit user review and confirmation in the UI (`#t-factory`).
7. **Audit Trail**: Every accepted staging or rejected malicious payload logs a `factory.import-brain` record in `Forge.brain.audit`.
