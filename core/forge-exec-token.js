// core/forge-exec-token.js
// Forge V6 P5 slice 3 - the APP-SIDE half of the helper execution-token protocol (ADR-P5-03).
// The protocol: a human approves an execution in a channel the page cannot drive (the helper's own UI / OS prompt);
// the helper then ISSUES a one-time, scope-bound token for exactly that command id and scope. The page presents the
// token; it never grants one. This module is the page's side: it stores issued tokens and redeems them exactly once,
// for exactly their command id and scope, before expiry.
// Honest boundary (threat model T2/T7): page code can call issue() itself - nothing in-page stops it, and the design
// never claims otherwise. The only claim this module supports is that a SPENT or expired or off-scope token redeems
// for nothing; the helper-side refusal of page-driven approvals is proven against the stub helper in
// tests/architecture/helper-trust.test.js and verified against the real helper on the user's device.
// Status (P5 review round 1, finding P5-8): this is a LIBRARY WITH NO CALLER YET. V5's helper flow returns no
// execution token, so run() has nothing to redeem; the module is wired when the desktop helper implements the
// contract in docs/HELPER_TRUST.md. The tests exercise it directly.
(function (root) {
  'use strict';
  var Forge = root.Forge;
  if (!Forge) throw new Error('Forge core must be loaded before core/forge-exec-token.js');

  var records = new Map(); // token -> { commandId, scopeKey, expiresAt }
  var spent = new Set();
  var counter = 0;

  /** Canonical scope string: same command id + program + args always produce the same key. */
  function scopeKey(scope) {
    var s = scope && typeof scope === 'object' ? scope : {};
    return JSON.stringify({
      program: String(s.program || ''),
      args: (Array.isArray(s.args) ? s.args : []).map(String),
      cwd: typeof s.cwd === 'string' ? s.cwd : null,
    });
  }

  /**
   * Record a helper-issued token. The app calls this when the helper's approval flow returns a token.
   * @param {string} token the opaque helper-issued token
   * @param {{commandId:string, scope:{program:string,args?:string[],cwd?:string}, expiresAt?:number}} grant
   */
  function issue(token, grant) {
    if (typeof token !== 'string' || !token) return { ok: false, code: 'E_TOKEN_ISSUE', reason: 'an execution token must be a non-empty string' };
    if (!grant || typeof grant !== 'object' || !grant.commandId) return { ok: false, code: 'E_TOKEN_ISSUE', reason: 'a token grant must name its command id' };
    if (records.has(token)) return { ok: false, code: 'E_TOKEN_ISSUE', reason: 'token already recorded' };
    records.set(token, {
      commandId: String(grant.commandId),
      scopeKey: scopeKey(grant.scope),
      expiresAt: typeof grant.expiresAt === 'number' ? grant.expiresAt : 0,
    });
    return { ok: true };
  }

  /**
   * Redeem a token for one execution. Never throws; every failure is { ok:false, code }.
   * A successful redeem spends the token: OUTSIDE replay of a spent token redeems for nothing (T7's bounded claim).
   * @param {string} token
   * @param {{commandId:string, scope:{program:string,args?:string[],cwd?:string}}} ctx the execution being authorised
   */
  function redeem(token, ctx) {
    var rec = records.get(token);
    if (!rec) return { ok: false, code: 'E_TOKEN_UNKNOWN', reason: 'unknown execution token' };
    if (spent.has(token)) return { ok: false, code: 'E_TOKEN_SPENT', reason: 'execution token already spent' };
    if (rec.expiresAt && Date.now() > rec.expiresAt) return { ok: false, code: 'E_TOKEN_EXPIRED', reason: 'execution token expired' };
    if (!ctx || rec.commandId !== String(ctx.commandId)) return { ok: false, code: 'E_TOKEN_WRONG_COMMAND', reason: 'token is bound to a different command id' };
    if (rec.scopeKey !== scopeKey(ctx.scope)) return { ok: false, code: 'E_TOKEN_SCOPE', reason: 'token is bound to a different scope (program/args/cwd)' };
    spent.add(token);
    return { ok: true };
  }

  /** Test/seam helper: a fresh token value. The real token VALUE comes from the helper; this is for the stub and tests. */
  function mint() { counter += 1; return 'exectok-' + Date.now().toString(36) + '-' + counter; }

  var api = Object.freeze({
    issue: issue,
    redeem: redeem,
    mint: mint,
    scopeKey: scopeKey,
    spentCount: function () { return spent.size; },
  });
  Forge.execTokens = api;
  if (Forge.modules && Forge.modules.register) Forge.modules.register('core/forge-exec-token', { layer: 'core', responsibility: 'App-side half of the helper execution-token protocol: one-time, scope-bound, expiring tokens (ADR-P5-03)', exports: ['Forge.execTokens'] });
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
