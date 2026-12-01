// P6 slice 6 (ADR-P6-06): waiver validation. A waiver is accepted ONLY when a helper approval channel confirms it. The channel is
// injected (`ctx.verifyApproval`): production gives the desktop helper's approval endpoint, which page code cannot drive (P5).
// With no channel there is no waiver: "no waiver is accepted" is the defence, NOT an in-page confirmation (any in-page
// confirmation can be synthesised by the same page code, Q9). A waiver is bound to ONE check id, the tree hash and an expiry, and
// a waiver written by the actor that ran the failing check (or by an agent) is refused. A waiver never makes a result a pass.
export const WAIVER_CHANNEL = 'helper-approval';
export const DEFAULT_MAX_TTL_MS = 7 * 24 * 3600 * 1000;
const isStr = (s) => typeof s === 'string' && s.trim().length > 0;

/**
 * @param {any} w {checkId, actor, reason, expiresAt (ISO), treeHash, declaredBy:'user', channel, approvalId}
 * @param {{treeHash: string, now: number, resultIds: Set<string>|string[], agentActors?: string[], verifyApproval?: (w: any) => boolean, maxTtlMs?: number}} ctx
 * @returns {{valid: boolean, why?: string}}
 */
export function validateWaiver(w, ctx) {
  const no = (why) => ({ valid: false, why });
  if (!ctx || typeof ctx.verifyApproval !== 'function') return no('unavailable: no paired helper approval channel, so no waiver is accepted');
  if (!Number.isFinite(ctx.now)) return no('no clock value: the expiry cannot be checked');
  if (!w || typeof w !== 'object') return no('not an object');
  if (w.channel !== WAIVER_CHANNEL || !isStr(w.approvalId)) return no('not recorded through the helper approval channel');
  if (w.declaredBy !== 'user') return no('not declared by the user');
  if (!isStr(w.actor) || !isStr(w.reason)) return no('no actor or reason recorded');
  const agents = new Set((ctx.agentActors || []).map((a) => String(a).toLowerCase()));
  if (agents.has(w.actor.trim().toLowerCase()) || /^agent\b/i.test(w.actor.trim())) return no('written by an agent, not by the user');
  const ids = ctx.resultIds instanceof Set ? ctx.resultIds : new Set(ctx.resultIds || []);
  if (!isStr(w.checkId) || !ids.has(w.checkId)) return no('names a check that is not in this pack');
  if (!ctx.treeHash || w.treeHash !== ctx.treeHash) return no('bound to a different tree');
  const exp = Date.parse(w.expiresAt);
  if (!Number.isFinite(exp)) return no('no valid expiry');
  if (exp <= ctx.now) return no('expired');
  if (exp - ctx.now > (ctx.maxTtlMs || DEFAULT_MAX_TTL_MS)) return no('expiry is further away than the allowed lifetime');
  let ok = false;
  try { ok = ctx.verifyApproval(w) === true; } catch { ok = false; }
  if (!ok) return no('the helper approval channel did not confirm it');
  return { valid: true };
}
