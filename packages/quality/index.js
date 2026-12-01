// P6 slice 1 (ADR-P6-01): the closed result vocabulary, the pure counts judge and the CheckSpec / CheckResult /
// Evidence Pack validators. Pure data and functions: no I/O, no clock, no storage, no globals.
// Nothing here runs a command. Adapters (slice 2) produce the inputs; the gate (slice 6) consumes the validated shapes.

export const STATES = Object.freeze(['pass', 'fail', 'error', 'not-run', 'inconclusive']);
// Kinds are a closed list for slice 1; slice 3's Test Plan may add one only with an ADR change.
export const KINDS = Object.freeze(['test', 'typecheck', 'lint', 'build', 'e2e', 'click-test', 'secret-scan', 'dependency', 'static-gate']);
export const EVIDENCE_SOURCES = Object.freeze(['declared', 'convention']);
export const ERROR_CAUSES = Object.freeze(['timeout', 'killed', 'spawn-failure', 'unattributable-exit']);
export const NOT_RUN_CAUSES = Object.freeze(['no-command-detected', 'policy-refusal', 'estop', 'tool-missing', 'gate-not-invoked']);
export const PACK_SCHEMA_VERSION = 1;

const isInt = (n) => Number.isInteger(n) && n >= 0;
const isStr = (s) => typeof s === 'string' && s.length > 0;

/**
 * Judge a finished command from its exit code and PARSED counts. Never returns a pass by default: anything not positively
 * judged is `inconclusive`. Covers Q1 (zero executed), Q2 (all skipped), Q5 (output not whole) and Q14 (exit/parse disagreement).
 * @param {{exitCode: number|null, counts: {total:number, passed:number, failed:number, skipped:number, todo?:number}|null, truncated?: boolean, verdictSurvivedTruncation?: boolean}} input
 * @returns {{state: 'pass'|'fail'|'inconclusive', reason: string}}
 */
export function judgeCounts(input) {
  const { exitCode, counts } = input || {};
  if (!Number.isInteger(exitCode)) return { state: 'inconclusive', reason: 'no exit code' };
  if (!counts || !['total', 'passed', 'failed', 'skipped'].every((k) => isInt(counts[k])) || (counts.todo !== undefined && !isInt(counts.todo))) {
    return { state: 'inconclusive', reason: 'counts could not be parsed' };
  }
  const todo = counts.todo || 0;
  if (counts.passed + counts.failed + counts.skipped + todo !== counts.total) return { state: 'inconclusive', reason: 'counts do not add up (Q14)' };
  if (input.truncated && !(input.verdictSurvivedTruncation === true)) return { state: 'inconclusive', reason: 'output truncated and the verdict lines did not survive (Q5)' };
  if (counts.total === 0) return { state: 'inconclusive', reason: 'zero tests executed (Q1)' };
  if (counts.failed > 0) {
    return exitCode === 0 ? { state: 'inconclusive', reason: 'exit 0 but failures parsed (Q14)' } : { state: 'fail', reason: `${counts.failed} failed` };
  }
  if (exitCode !== 0) return { state: 'inconclusive', reason: 'nonzero exit but no failure parsed (Q14)' };
  if (counts.passed === 0) return { state: 'inconclusive', reason: 'nothing passed: everything skipped or todo (Q2)' };
  return { state: 'pass', reason: `${counts.passed} passed` };
}

/** @returns {string[]} problems; empty means valid */
export function validateCheckSpec(spec) {
  const p = [];
  if (!spec || typeof spec !== 'object') return ['check spec is not an object'];
  if (!isStr(spec.id)) p.push('id missing');
  if (!KINDS.includes(spec.kind)) p.push(`kind "${spec.kind}" is not a known kind`);
  if (spec.command === null) {
    if (spec.gap !== 'no-command-detected') p.push('a spec with no command must be an explicit gap "no-command-detected"');
  } else {
    if (!Array.isArray(spec.command) || spec.command.length === 0 || !spec.command.every(isStr)) p.push('command must be a non-empty argv array of strings (no shell string)');
    if (!EVIDENCE_SOURCES.includes(spec.source)) p.push('source must be declared or convention');
    if (!isStr(spec.evidencePath)) p.push('evidencePath missing (the manifest the command came from)');
    if (!isStr(spec.root)) p.push('resolved root missing (Q4)');
    if (!isStr(spec.cwd)) p.push('resolved cwd missing (Q4)');
    else if (isStr(spec.root) && !(spec.cwd === spec.root || spec.cwd.startsWith(spec.root.replace(/\/+$/, '') + '/'))) p.push('cwd is outside the root (Q4)');
  }
  return p;
}

/** @returns {string[]} problems; empty means valid. A `pass` is only valid when judgeCounts would also say pass. */
export function validateCheckResult(r) {
  const p = [];
  if (!r || typeof r !== 'object') return ['result is not an object'];
  if (!isStr(r.id)) p.push('id missing');
  if (!KINDS.includes(r.kind)) p.push(`kind "${r.kind}" is not a known kind`);
  if (!STATES.includes(r.state)) { p.push(`state "${r.state}" is not in the closed vocabulary`); return p; }
  if (!isStr(r.reason)) p.push('reason missing (every state carries its reason)');
  if (r.state === 'not-run') {
    if (!NOT_RUN_CAUSES.includes(r.cause)) p.push('not-run needs a cause from the published list');
    if (r.exitCode !== undefined && r.exitCode !== null) p.push('not-run means nothing started: no exit code');
    if (r.counts) p.push('not-run means nothing started: no counts');
  } else if (r.state === 'error') {
    if (!ERROR_CAUSES.includes(r.cause)) p.push('error needs a cause from the published list');
  } else {
    const j = judgeCounts({ exitCode: r.exitCode, counts: r.counts, truncated: r.truncated, verdictSurvivedTruncation: r.verdictSurvivedTruncation });
    if (r.state === 'pass' && j.state !== 'pass') p.push(`pass is not supported by the evidence: ${j.reason}`);
    if (r.state === 'fail' && j.state !== 'fail') p.push(`fail is not supported by the evidence: ${j.reason}`);
    if (r.state === 'inconclusive' && j.state === 'pass') p.push('inconclusive claimed but the evidence is a clean pass: use pass');
  }
  return p;
}

/** @returns {string[]} problems; empty means valid. Slice 1 validates shape only; the gate (slice 6) judges it. */
export function validateEvidencePack(pack) {
  const p = [];
  if (!pack || typeof pack !== 'object') return ['pack is not an object'];
  if (pack.schemaVersion !== PACK_SCHEMA_VERSION) p.push(`schemaVersion must be ${PACK_SCHEMA_VERSION}`);
  if (!isStr(pack.runId)) p.push('runId missing');
  if (!/^[0-9a-f]{64}$/.test(pack.treeHash || '')) p.push('treeHash must be a sha-256 hex digest');
  if (!pack.projectType || !isStr(pack.projectType.type) || !Array.isArray(pack.projectType.evidence)) p.push('projectType needs {type, evidence[]} (Q12)');
  if (!pack.gate || !['ran', 'not-run'].includes(pack.gate.status)) p.push('gate.status must be ran or not-run (Q13)');
  else if (pack.gate.status === 'not-run' && !isStr(pack.gate.reason)) p.push('gate not-run needs a reason (Q13)');
  if (!Array.isArray(pack.results)) p.push('results must be an array');
  else pack.results.forEach((r, i) => validateCheckResult(r).forEach((x) => p.push(`results[${i}]: ${x}`)));
  if (!Array.isArray(pack.gaps)) p.push('gaps must be an array (Test Plan gaps are recorded, not dropped)');
  if (!Array.isArray(pack.outsideTreeReads)) p.push('outsideTreeReads must be an array of {path, sha256}: reads outside the tree are listed, not part of the tree hash');
  else pack.outsideTreeReads.forEach((r, i) => { if (!isStr(r && r.path) || !/^[0-9a-f]{64}$/.test((r && r.sha256) || '')) p.push(`outsideTreeReads[${i}] needs path and sha256`); });
  return p;
}
