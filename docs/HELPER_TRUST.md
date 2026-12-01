# Helper trust (P5 slice 3, ADR-P5-03)

What the app does about trusting the Desktop Helper, and the contract the helper must meet. Everything here is behind
the localStorage flag `forge.helper.trust` (off by default); with the flag off every wrapper is a V5 pass-through.
Page code can flip the flag - the same tripwire limit as the broker (T1), not a security boundary.

## App-side semantics (core/forge-helper-trust.js, tests/architecture/helper-trust.test.js)

- **Origin pinning (T3).** `pair()` records the helper origin and expiry in the module's CLOSURE, not in localStorage
  (review P5-6): page code that rewrites storage cannot move the pin. After a page reload the closure is empty, so a
  stored token fails closed with `E_HELPER_UNPINNED` until the user pairs again. While a token is pinned,
  `setUrl()` to another origin refuses (`E_HELPER_ORIGIN`), and every token-carrying call re-checks the CURRENT url
  against the pinned origin before the network is touched - so direct localStorage tampering does not get the token
  sent elsewhere either. A token with no pin record fails closed (`E_HELPER_UNPINNED`).
- **Client-side token expiry.** `pair()` records a 12 hour client-side expiry. This matches the CURRENT helper only by
  coincidence: the real helper reports its TTL in the `/pair` response (`expiresInHours: 12`), and V5 `pair()` discards
  that body, so the app does not read it. The app also reads an `expiresAt` / `tokenExpiresAt` (epoch ms) from
  `GET /info` if a helper ever exposes one; the CURRENT helper does not, so that read never fires today - it is the
  contract for a future helper, not current behaviour (review rounds 1-2, P5-7). Reading `/pair`'s `expiresInHours`
  needs a change to the V5 client and is not done. An expired token is never sent (`E_HELPER_TOKEN_EXPIRED`); the user re-pairs.
- **Live pairing.** `Forge.helperTrust.paired()` is a live `GET /health` plus a token-carrying `/info` call, and while
  the trust flag is on it is also false whenever the app would refuse the token (unpinned, expired, origin moved), so
  the capability report never claims a helper the app refuses. V5
  `connected()` stays as it was (`!!token`) and is NOT pairing.
- **Emergency stop (T4).** `Forge.helperTrust.emergencyStop()` sets the stopped state (refuses every `run` and the
  helper write paths `/fs/write`, `/fs/undo`, and any unknown path; reads stay open - read/plan-only), then kills every
  running command id the page has tracked. The same refusal applies to a direct `call('/run')` (review P5-1). Running
  ids are learned from every `/run` response and dropped on a terminal `/run/status` or a successful kill (P5-2). A FAILED kill is loud: the stop rejects with `E_HELPER_KILL_FAILED` naming the ids, an
  `helper:estop-kill-failed` event fires, and a kill that fails inside `run()`'s own timeout path turns the quiet
  "command cancelled" into `E_HELPER_KILL_FAILED` saying the process may still be running. `approve()` and `kill()`
  are never refused by this layer - the stop button always works. `liftStop()` clears the state and, like `enable()`/`disable()`, needs no authentication: page code can call it (T1).
  Limit, stated: page unload does not cancel a running command - the helper outlives the page, and commands started
  before this module loaded or in an earlier page session are unknown to the page.
- **Execution tokens have no caller yet (review P5-8).** `core/forge-exec-token.js` is a library: V5's helper returns no
  execution token, so `run()` has nothing to redeem. It is exercised by tests only and gets wired when the helper
  implements the contract below.

## The contract this ships for the Desktop Helper (handoff requirement, verified on the user's device)

1. **Approvals come from a channel the page cannot drive** (helper UI or OS prompt). A `POST /approve` carrying the
   page's bearer token is refused. (The stub in the tests refuses it with 403; T2 stays a threat row because the real
   helper is the boundary and page-callable `approve()` still exists in V5.)
2. **After a human approves, the helper issues a one-time, scope-bound execution token**: nonce, expiry, and a scope
   (command id + program + args + cwd). The page presents it (`Forge.execTokens.issue` records it;
   `Forge.execTokens.redeem` spends it exactly once, for exactly that command id and scope, before expiry).
3. **The bounded claim, in exactly these words:** an OUTSIDE replay of a spent token authorises nothing. No claim is
   made about page-driven approval beyond moving the grant into the helper's own channel.
4. **Kill is honest**: `/run/kill` either stops the process or answers an error; it never reports success for a
   process that is still running.

## What is NOT claimed

- Nothing here defends against code already running in the page (T1/T2/T8): it can flip the flag, call `issue()`,
  read localStorage. These wrappers defend the CONTRACTS, not the page.
- The real helper's behaviour is verified on the user's device; this repo proves the app side against a stub only.
- Windows remains deferred (EXCEPTION-001, ADR-P5-06): the sandbox adapter registry (`core/forge-sandbox.js`) ships a
  stub that isolates nothing, and the adapter CHOICE is made after real Windows testing.
