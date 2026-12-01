# ADR-P5-03: helper executions are bound to one-time, scope-bound tokens

Status: DRAFT - proposed (builder's call, not the user's own words).

## Context
The helper pairing token is long-lived and covers every helper path: possession equals authority. The spec asks for
one-time, scope-bound tokens for Desktop Helper approvals. The helper itself is the user's desktop component and is not
in this repo.

## Decision
The app side gains an execution-token contract: a granted execution carries a nonce, an expiry, a scope (program, args
hash, path scope), and is single-use. Reuse, expiry, and scope mismatch are refusals, each with a named test against a
stubbed helper that honours and rejects tokens. The helper-side protocol is written down as a requirement for the
desktop component; what the real helper does is verified on the user's device, not claimed from this repo.

## Consequences
- A stolen or replayed approval authorises nothing beyond its one scope and its one use.
- The app-side contract is provable today against a stub; the desktop side is an explicit handoff, not an assumption.
