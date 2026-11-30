# Brain Security, Isolation & Memory Model — Forge AI (Phase 3)

Modules: `brain/permission-guard.js` (`Forge.brain.permissions`, `Forge.brain.audit`), `brain/brain-memory.js` (`Forge.brain.memory`), and `Forge.brain.project`.

## 1. Default-Deny Permission System

Every Brain registered into `Forge.brain.registry` starts with **zero granted permissions** (`granted = []`).
Permissions listed in `contract.permissionProfile.permissions` are treated purely as **requests**, never implicit grants.

Supported fine-grained permissions:
- Project & Files: `project.read`, `project.write`, `project.create`, `project.delete`, `file.read`, `file.write`, `file.create`, `file.delete`
- Execution & Network: `terminal.execute`, `package.install`, `network.access`
- AI, Memory & Messaging: `model.invoke`, `memory.read`, `memory.write`, `brain.communicate`

## 2. Hard Security Guardrails

1. **Anti-Privilege Escalation**: `grantPermission()` / `grantPermissions()` strictly rejects any call containing `callerBrainId` or `actor: 'brain'`. A brain cannot grant itself permissions or alter another brain's permissions.
2. **Path Traversal & Root Escape Blocking**: `validateScopedPath()` rejects `..`, `.`, null bytes, Windows drive paths (`C:\`), UNC paths (`\\`), leading `/`, `file://`, and `__proto__`/`constructor`/`prototype`, and enforces optional `pathScopes` (e.g., `src/**`).
3. **Independent OS Execution Gate**: `terminal.execute` and `package.install` remain blocked in browser-sandbox unless BOTH the permission is explicitly granted AND an independent trusted `externalExecutionGate` approves the command.
4. **Mandatory User Confirmation**: `file.delete`, `project.delete`, `external.publish`, and `clearBrainMemory()` require explicit `confirmFn` approval and cancel cleanly if declined.
5. **Secret Non-Leakage**: `Forge.security.redactSecrets()` scrubs active session vault keys and known key patterns before storing Brain Memory, recording audit entries, returning diagnostics, or bridging files.

## 3. Isolated 5-Scope Brain Memory

Each brain receives an isolated namespace `forge.brain.mem.<brainId>` partitioned into 5 scopes:
- `identity`
- `knowledge`
- `workingContext`
- `taskHistory`
- `preferences`

Controls enforced:
- Completely separate from project `files`, `forge.cfg`, and `forge.mem`.
- Reads/writes verify `memory.read` / `memory.write` and reject `callerBrainId !== targetBrainId`.
- Cross-brain sharing is blocked by default; `shareWith()` requires `grant.approved === true`, `allowCrossBrainSharing`, `brain.communicate`, `memory.read`, and `memory.write`.
- Retention & quota limits (`maxEntriesPerScope`, `maxBytes`, `retentionMs`) evict expired or oldest entries safely.
- Stored records include an integrity checksum (`_integrity`); tampered payloads trigger `BRAIN_MEMORY_INTEGRITY_ERROR` and reset to a safe empty store.

## 4. Honest Browser Sandbox Limitations

`Forge.brain.permissions.getIsolationBoundary(brainId)` explicitly reports `osIsolated: false` under `soft-sandbox` (`browser-in-process`). In-browser JavaScript shares a single origin heap and cannot enforce OS-level process, filesystem, or container isolation. Phase 3 mitigates accidental coupling via logical context proxies, default-deny guards, and an extensible `registerIsolationAdapter()` hook for future `web-worker`, `local-process`, or `container` runtimes.
