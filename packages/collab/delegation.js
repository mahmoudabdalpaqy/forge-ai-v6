// @ts-check
// Forge V6 P4 slice 3 - delegation rules through the Policy Broker (ADR-P4-03).
// Delegation is a policy decision, not a convention: it fails closed when no decision source is given, the broker's
// answer is the decision, and no delegation can widen a scope, grow a budget, or run deeper than the chain allows.
// Pure: the broker and the parent envelope are injected; nothing here reads storage, network or globals.
import { scopeWithin } from './envelope.js';

/** A chain deeper than this is refused: depth is bounded by construction, not by good behaviour. */
export const MAX_DELEGATION_DEPTH = 3;

/**
 * @param {string} reason
 * @param {any} checks
 * @returns {{ allowed: boolean, reason?: string, checks: { broker: string, scopes: string, budget: string, depth: string } }}
 */
const refuse = (reason, checks) => ({ allowed: false, reason, checks });

/**
 * The child must at least look like a handoff envelope before anything else is decided about it: a scope-shaped object
 * with no from/to/intent/action is not a delegation, and treating it as one would let an unchecked payload through
 * (review defect 5). Full validation stays validateEnvelope's job; this is the floor canDelegate refuses below.
 * @param {any} child
 * @returns {boolean}
 */
const looksLikeEnvelope = (child) => {
  const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
  const text = (v) => typeof v === 'string' && v.trim() !== '';
  const absentOrText = (v) => v === undefined || text(v);
  return isObj(child)
    && isObj(child.from) && text(child.from.role)
    && isObj(child.to) && text(child.to.role)
    && Array.isArray(child.constraints?.scopes)
    && absentOrText(child.intent) && absentOrText(child.requestedAction);
};

/**
 * Decide whether one role may hand work to another.
 * @param {{
 *   parent: any,
 *   child: any,
 *   action: string,
 *   broker: (request: any) => { allowed?: boolean, reason?: string, scopes?: string[] },
 *   depth?: number,
 *   maxDepth?: number,
 * }} args
 */
export function canDelegate({ parent, child, action, broker, depth = 0, maxDepth = MAX_DELEGATION_DEPTH }) {
  /** @type {{ broker: string, scopes: string, budget: string, depth: string }} */
  const checks = { broker: 'pending', scopes: 'pending', budget: 'pending', depth: 'pending' };

  if (!parent || typeof parent !== 'object') return refuse('no parent envelope: delegation has nothing to delegate from', checks);
  if (!child || typeof child !== 'object') return refuse('no child envelope: nothing to decide', checks);
  if (typeof action !== 'string' || action.trim() === '') return refuse('no action: delegation must name what is delegated', checks);
  // Validate the child before deciding about it: an object carrying only scopes is not a handoff (review defect 5).
  if (!looksLikeEnvelope(child)) return refuse('child is not a handoff envelope: a from role, a to role and a constraints.scopes array are required', checks);

  // Fail closed: without a Policy Broker there is no decision, and no decision means no delegation.
  if (typeof broker !== 'function') return refuse('no policy broker: delegation is refused when no decision source is given', checks);

  // Depth first: a chain that is too deep is refused before anyone is asked about it.
  if (!Number.isInteger(depth) || depth < 0) return refuse('depth must be a non-negative integer', checks);
  if (depth + 1 > maxDepth) { checks.depth = 'refused'; return refuse(`delegation depth ${depth + 1} exceeds the limit ${maxDepth}`, checks); }
  checks.depth = 'ok';

  // Scopes: every child scope must sit inside something the parent held.
  const parentScopes = Array.isArray(parent.constraints?.scopes) ? parent.constraints.scopes : [];
  const childScopes = Array.isArray(child.constraints?.scopes) ? child.constraints.scopes : [];
  for (const scope of childScopes) {
    if (typeof scope !== 'string' || !parentScopes.some((/** @type {string} */ p) => scopeWithin(p, scope))) {
      checks.scopes = 'refused';
      return refuse(`scope ${String(scope)} is wider than anything the parent held`, checks);
    }
  }
  checks.scopes = 'ok';

  // Budget: a delegate cannot be given more than the parent has left.
  const parentBudget = parent.constraints?.budget && typeof parent.constraints.budget === 'object' && !Array.isArray(parent.constraints.budget) ? parent.constraints.budget : {};
  const rawChildBudget = child.constraints?.budget;
  if (rawChildBudget !== undefined && (typeof rawChildBudget !== 'object' || rawChildBudget === null || Array.isArray(rawChildBudget))) {
    checks.budget = 'refused';
    return refuse('child budget must be an object of finite numbers', checks);
  }
  const childBudget = rawChildBudget || {};
  // Every value this function reads must be a finite number >= 0: NaN, -5, true and '5' are refusals, not arithmetic
  // (review residual 1).
  for (const key of Object.keys(childBudget)) {
    const v = childBudget[key];
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) {
      checks.budget = 'refused';
      return refuse(`child budget ${key} must be a finite number >= 0, not ${String(v)}`, checks);
    }
  }
  for (const key of Object.keys(parentBudget)) {
    const v = parentBudget[key];
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) {
      checks.budget = 'refused';
      return refuse(`parent budget ${key} must be a finite number >= 0, not ${String(v)}`, checks);
    }
  }
  for (const key of Object.keys(childBudget)) {
    const limit = parentBudget[key];
    // Fail closed: a budget the parent never stated cannot be handed on (review defect 4).
    if (!Number.isFinite(limit)) {
      checks.budget = 'refused';
      return refuse(`the parent never stated a ${key} budget, so ${childBudget[key]} cannot be delegated`, checks);
    }
    if (Number(childBudget[key]) > limit) {
      checks.budget = 'refused';
      return refuse(`budget ${key} ${childBudget[key]} exceeds the parent's remaining ${limit}`, checks);
    }
  }
  checks.budget = 'ok';

  // The broker's answer is the decision. A broker that throws is a refusal, never an allow.
  let decision;
  try {
    decision = broker({ from: child.from, to: child.to, action, scopes: childScopes, depth: depth + 1 });
  } catch (err) {
    checks.broker = 'threw';
    return refuse(`policy broker threw: ${String((err && /** @type {any} */ (err).message) || err)}`, checks);
  }
  if (!decision || decision.allowed !== true) {
    checks.broker = 'refused';
    return refuse(`policy broker refused${decision && decision.reason ? `: ${decision.reason}` : ''}`, checks);
  }
  checks.broker = 'allowed';

  // A broker may narrow scopes, never widen them.
  if (Array.isArray(decision.scopes)) {
    for (const scope of decision.scopes) {
      if (!childScopes.includes(scope)) { checks.scopes = 'refused'; return refuse(`policy broker widened the delegation to ${String(scope)}`, checks); }
    }
  }

  return { allowed: true, checks };
}
