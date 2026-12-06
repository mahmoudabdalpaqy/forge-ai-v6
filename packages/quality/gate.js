// P6 slice 6 (ADR-P6-06): the quality gate, the plan extension that requires the three in-process kinds, the V5 gate input,
// the "Apply anyway" rule and the repeat-runs knob. Pure: plan + pack + current tree hash in, a verdict with reasons out.
// The gate refuses zero-evidence, stale, truncated, vacuous, convention-only and unwaived results as `pass` WHEN IT IS INVOKED.
// It is computed in-page, so hostile project code can forge it (Q9); that is a stated boundary, not a defence.
import { validateCheckResult, validateEvidencePack, KINDS } from './index.js';
import { validateWaiver } from './waiver.js';
import { RISK_RULES } from './static-risk.js';
import { runCheck } from './run-check.js';

export const SECURITY_CHECK_IDS = Object.freeze({ secret: 'p6:secret-scan', dependency: 'p6:dependency', staticRisk: 'p6:static-risk' });
export const V5_GATE_ID = 'v5-gate';
const HEX64 = /^[0-9a-f]{64}$/;
const OUT = /(?:^|\/)(?:node_modules|\.git|dist|build|\.forge)(?:\/|$)/;

/**
 * Slice 3's plan lists command kinds only. The three slice-5 checks run in-process, so they have no command: this adds them to
 * the REQUIRED set by rule (secret scan always; dependency hygiene when a supported manifest exists; static patterns when a
 * source file of a covered language exists), with a required CHECK ID each so the gate can tell "ran" from "absent".
 * @param {any} plan buildTestPlan output
 * @param {string[]} paths tree paths
 */
export function extendPlan(plan, paths) {
  const live = (paths || []).filter((p) => !OUT.test(String(p).replace(/\\/g, '/')));
  const required = new Set(plan.required || []);
  /** @type {string[]} */
  const requiredIds = [SECURITY_CHECK_IDS.secret];
  required.add('secret-scan');
  if (live.some((p) => /(?:^|\/)(?:package\.json|requirements\.txt)$/.test(p))) { required.add('dependency'); requiredIds.push(SECURITY_CHECK_IDS.dependency); }
  if (live.some((p) => RISK_RULES.some((r) => r.langs.test(p)))) { required.add('static-gate'); requiredIds.push(SECURITY_CHECK_IDS.staticRisk); }
  return { ...plan, required: [...required], requiredIds, inProcess: requiredIds.map((id) => ({ id, kind: id === SECURITY_CHECK_IDS.secret ? 'secret-scan' : id === SECURITY_CHECK_IDS.dependency ? 'dependency' : 'static-gate' })) };
}

/**
 * @param {any} plan an extended plan (required kinds, optional requiredIds)
 * @param {any} pack a pack (decision is ignored; this computes it)
 * @param {{treeHash: string}} tree the CURRENT tree hash, computed by the caller now
 * @param {{now: number, verifyApproval?: (w: any) => boolean, agentActors?: string[], maxTtlMs?: number}} opts
 */
export function qualityGate(plan, pack, tree, opts = /** @type {any} */ ({})) {
  let fail = false; let incomplete = false;
  const reasons = [];
  const F = (r) => { fail = true; reasons.push(r); };
  const I = (r) => { incomplete = true; reasons.push(r); };
  const verdict = () => {
    const decision = fail ? 'fail' : incomplete ? 'incomplete' : 'pass';
    const waived = (verdict.waived || []).slice();
    const label = decision === 'pass' ? (waived.length ? `verified (waived: ${waived.map((w) => w.checkId).join(', ')})` : 'verified') : 'unverified';
    return { decision, verified: decision === 'pass', unverified: decision !== 'pass', label, reasons, waived, waiversRejected: verdict.rejected || [] };
  };
  verdict.waived = []; verdict.rejected = [];
  if (!pack || typeof pack !== 'object') { F('no pack'); return verdict(); }
  if (!plan || typeof plan !== 'object') { F('no plan'); return verdict(); }
  if (!Number.isFinite(opts.now)) F('no clock value: waiver expiry cannot be checked');
  if (!Array.isArray(plan.requiredIds) || !plan.requiredIds.length) F('the plan has no required check ids: extendPlan was not applied, so the in-process secret, dependency and static checks are not required');
  const shape = validateEvidencePack({ ...pack, decision: 'incomplete', unverified: true });
  if (shape.length) F(`the pack is malformed (${shape.length} problem(s)): ${shape[0]}`);
  // Q3: the pack must describe the tree as it is NOW
  if (!tree || !HEX64.test(tree.treeHash || '')) F('the current tree hash is unavailable: the pack cannot be tied to a tree');
  else if (pack.treeHash !== tree.treeHash) F('stale evidence (Q3): the pack was made for a different tree than the current one');
  // Q13: the gate must have run
  if (!pack.gate || pack.gate.status !== 'ran') I(`the gate did not run (Q13): ${pack.gate && pack.gate.reason ? pack.gate.reason : 'no reason recorded'}`);
  const results = Array.isArray(pack.results) ? pack.results : [];
  const ids = results.map((r) => r && r.id);
  if (new Set(ids).size !== ids.length) F('two results share one id');
  results.forEach((r) => { if (r && !shape.length) validateCheckResult(r).forEach((x) => F(`result ${r.id}: ${x}`)); });
  // waivers: any invalid waiver makes the gate fail (never silently ignored)
  const valid = new Map();
  for (const w of Array.isArray(pack.waivers) ? pack.waivers : []) {
    const v = validateWaiver(w, { treeHash: (tree && tree.treeHash) || '', now: opts.now, resultIds: new Set(ids), agentActors: opts.agentActors, verifyApproval: opts.verifyApproval, maxTtlMs: opts.maxTtlMs });
    if (v.valid) { valid.set(w.checkId, w); } else { verdict.rejected.push({ checkId: w && w.checkId, why: v.why }); F(`waiver for ${w && w.checkId} refused: ${v.why}`); }
  }
  const required = [...new Set(plan.required || [])];
  if (!required.length) I('no required kind exists (Q12): nothing is required, so nothing can be satisfied');
  for (const k of required) if (!KINDS.includes(k)) F(`required kind ${k} is not a known kind`);
  const packKinds = new Set(pack.requiredKinds || []);
  for (const k of required) if (!packKinds.has(k)) F(`the pack's requiredKinds omits ${k}, which the plan requires`);
  for (const id of plan.requiredIds || []) if (!ids.includes(id)) I(`required check ${id} has no result`);
  for (const k of required) {
    const rs = results.filter((r) => r && r.kind === k);
    if (!rs.length) { I(`required kind ${k} has no result`); continue; }
    for (const r of rs) {
      const w = valid.get(r.id);
      if (r.state === 'pass') continue;
      if (w) { verdict.waived.push({ checkId: r.id, kind: k, state: r.state, actor: w.actor, reason: w.reason, expiresAt: w.expiresAt }); continue; }
      if (r.state === 'fail') F(`required ${k} failed (${r.id}): ${r.reason}`);
      else I(`required ${k} is ${r.state} (${r.id}): ${r.reason}`);
    }
    // Q7: a required kind may not rest on convention evidence alone
    const passes = rs.filter((r) => r.state === 'pass');
    if (passes.length && passes.every((r) => r.source === 'convention')) {
      if (passes.every((r) => valid.has(r.id))) { for (const r of passes) if (!verdict.waived.some((x) => x.checkId === r.id)) { const w = valid.get(r.id); verdict.waived.push({ checkId: r.id, kind: k, state: r.state, actor: w.actor, reason: w.reason, expiresAt: w.expiresAt, note: 'convention evidence waived' }); } }
      else I(`required ${k} rests on convention evidence alone (Q7): the command was guessed from the project layout and the user has not promoted it`);
    }
  }
  const req = results.filter((r) => r && required.includes(r.kind));
  if (!fail && !incomplete && !req.some((r) => r.state === 'pass') && !(req.length > 0 && req.every((r) => valid.has(r.id)))) I('no required result passed (Q12)');
  return verdict();
}

/**
 * The V5 gate (app9 gateCheck) is preserved unchanged; its outcome becomes ONE input to the pack. Error TEXT is not recorded.
 * `outcome.ran` says whether a runtime check actually executed ('runtime'), or whether nothing in the change could be run
 * ('none'): the V5 runtime check knows an index.html and a root main.py, so a nested .py file runs nothing. Runs
 * 47652633806/47652639003 measured the difference - the app claimed the change "ran clean on a temporary copy" for a file
 * the gate never executed. A missing or unknown `ran` is read as nothing run, never as a run.
 */
export function v5GateToResult(outcome) {
  const base = { id: V5_GATE_ID, kind: 'static-gate', adapter: 'exit-only', source: 'declared' };
  if (outcome && outcome.off === true) return { ...base, state: 'not-run', cause: 'gate-not-invoked', reason: 'forge.gate is off: the V5 gate did not run on this change' };
  if (!outcome || !Array.isArray(outcome.errs)) return { ...base, state: 'inconclusive', reason: 'the V5 gate returned nothing usable', exitCode: 0 };
  const ran = outcome.ran === 'runtime';
  const failed = outcome.errs.length;
  if (failed) return { ...base, state: 'fail', reason: `the V5 gate reported ${failed} problem(s) (text not recorded)`, exitCode: 1, counts: { total: 1, passed: 0, failed: 1, skipped: 0, todo: 0, unit: 'gate rule evaluated' } };
  if (!ran) {
    return {
      ...base,
      state: 'inconclusive',
      cap: 'syntax-only',
      reason: 'the V5 gate checked syntax only: nothing in the change could be run on a temporary copy (its runtime check knows an index.html and a root main.py), so this is not evidence that the change works',
      exitCode: 0,
      counts: { total: 1, passed: 0, failed: 0, skipped: 1, todo: 0, unit: 'gate rule evaluated' },
      findings: [{ kind: 'gate-syntax-only', message: 'the gate executed nothing: a syntax check is not a behavioural check' }],
    };
  }
  return { ...base, state: 'pass', reason: 'the V5 gate ran the change on a temporary copy and it reported no error; that is not a check that it does what was asked', exitCode: 0, counts: { total: 1, passed: 1, failed: 0, skipped: 0, todo: 0, unit: 'gate rule evaluated' } };
}

/**
 * "Apply anyway" is the V5 instance of a waiver. A reason is REQUIRED. Without a helper-confirmed approval the patch is still
 * applied (V5 behaviour) but is recorded as an `unverified-write` with the reason; it is NOT a waiver and the run stays unverified.
 * @param {{reason?: string, treeHash: string, now: number, actor?: string, approval?: any}} input
 * @param {{verifyApproval?: (w: any) => boolean}} deps
 */
export function applyAnywayRecord(input, deps = {}) {
  const reason = String((input && input.reason) || '').trim();
  if (!input || !Number.isFinite(input.now)) return { allowed: false, why: 'no clock value: the record cannot be timestamped' };
  if (!reason) return { allowed: false, why: 'a reason is required: "Apply anyway" cannot be dismissed into a silent apply' };
  if (!input || !HEX64.test(input.treeHash || '')) return { allowed: false, why: 'the tree hash is required to bind the record' };
  const record = { kind: 'unverified-write', reason, treeHash: input.treeHash, at: new Date(input.now).toISOString(), actor: String(input.actor || 'user') };
  const a = input.approval;
  if (a && typeof deps.verifyApproval === 'function') {
    const w = { checkId: V5_GATE_ID, actor: a.actor, reason, expiresAt: a.expiresAt, treeHash: input.treeHash, declaredBy: 'user', channel: a.channel, approvalId: a.approvalId };
    const v = validateWaiver(w, { treeHash: input.treeHash, now: input.now, resultIds: [V5_GATE_ID], verifyApproval: deps.verifyApproval });
    if (v.valid) return { allowed: true, record: { ...record, kind: 'waived-write' }, waiver: w };
  }
  return { allowed: true, record, waiver: null };
}

/**
 * Q8: the repeat-runs knob. Default 1 (off): one run, no flake claim. With n > 1 the same spec runs n times through the same
 * runner; differing states read `inconclusive` (a flaky result is not a pass).
 * @param {any} spec
 * @param {any} deps runCheck deps
 * @param {{repeatRuns?: number}} [opts]
 */
export async function runWithRepeats(spec, deps, opts = {}) {
  const n = Number.isInteger(opts.repeatRuns) && opts.repeatRuns > 1 ? Math.min(opts.repeatRuns, 10) : 1;
  const first = await runCheck(spec, deps);
  if (n === 1) return first;
  const states = [first.result.state];
  for (let i = 1; i < n; i++) states.push((await runCheck(spec, deps)).result.state);
  if (states.every((s) => s === states[0])) return { ...first, result: { ...first.result, findings: [...(first.result.findings || []), { kind: 'repeat-runs', message: `${n} runs gave the same state (${states[0]}); this is not a proof of no flakiness` }] } };
  const { counts, artifacts, cap, ...rest } = /** @type {any} */ (first.result);
  void counts; void artifacts; void cap;
  return { ...first, result: { ...rest, state: 'inconclusive', reason: `flaky (Q8): ${n} runs gave different states (${states.join(', ')})`, findings: [...(first.result.findings || []), { kind: 'flaky', message: `states across ${n} runs: ${states.join(', ')}` }] } };
}
