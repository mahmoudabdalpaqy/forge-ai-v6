// P6 slice 1 (ADR-P6-01): the closed result vocabulary, the pure counts judge and the CheckSpec / CheckResult /
// Evidence Pack validators. Pure data and functions: no I/O, no clock, no storage, no globals.
// Nothing here runs a command. Adapters (slice 2) produce the inputs; the gate (slice 6) consumes the validated shapes.

export const STATES = Object.freeze(['pass', 'fail', 'error', 'not-run', 'inconclusive']);
// Kinds are a closed list for slice 1; slice 3's Test Plan may add one only with an ADR change.
export const KINDS = Object.freeze(['test', 'typecheck', 'lint', 'build', 'e2e', 'click-test', 'secret-scan', 'dependency', 'static-gate']);
export const EVIDENCE_SOURCES = Object.freeze(['declared', 'convention']);
export const ERROR_CAUSES = Object.freeze(['timeout', 'killed', 'spawn-failure', 'unattributable-exit']);
export const NOT_RUN_CAUSES = Object.freeze(['no-command-detected', 'policy-refusal', 'estop', 'tool-missing', 'gate-not-invoked']);
export const PARSER_EVIDENCE = Object.freeze(['real-output', 'unverified-against-real-tool', 'none']);
// Adapters (slice 2): which parser reads a command's output. `unverified-*` parsers were written from documented output only
// (the tool is not installed on the builder) and can never produce a pass; `unrecognised` has no parser and is inconclusive.
export const ADAPTERS = Object.freeze(['node-tap', 'go-json', 'py-unittest', 'tsc', 'eslint-json', 'exit-only', 'browser-e2e', 'v5-click-test', 'unverified-pytest', 'unverified-cargo', 'unverified-dotnet', 'unrecognised']);
// A result may be LOWERED from a clean pass to inconclusive only for a named reason (never raised).
// 'syntax-only': the V5 gate executed nothing (runs 47652633806/47652639003), so its pass covers syntax and nothing else.
export const RESULT_CAPS = Object.freeze(['unverified-parser', 'artifact-missing', 'syntax-only']);
export const PACK_SCHEMA_VERSION = 1;
export const DECISIONS = Object.freeze(['pass', 'fail', 'incomplete']);

/**
 * The counted unit per kind (review P6-s1 B1). Every kind reports counts {total, passed, failed, skipped} in THIS unit, so
 * one judge covers all nine kinds and an adapter cannot invent its own. A kind that examined zero units is inconclusive
 * (the Q1 shape), whatever its exit code. A build or lint that exits 0 reports one passed unit per thing it examined; an
 * exit-only tool (build) is exactly one unit, passed on exit 0 and failed on nonzero.
 */
export const UNITS = Object.freeze({
  test: 'executed test',
  typecheck: 'tsconfig project checked',
  lint: 'file linted',
  build: 'build invocation',
  e2e: 'scenario executed',
  'click-test': 'control exercised',
  'secret-scan': 'rule evaluated (a rule with hits counts as failed)',
  dependency: 'manifest examined',
  'static-gate': 'gate rule evaluated',
});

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

/**
 * Normalise a path to {style, prefix, parts} for containment checks: separators, `.`, `..`, and case for Windows paths.
 * Pure string logic: it does NOT see symlinks (the adapter and the helper's own path rules own the real-path check, slice 2).
 * Returns null for a relative path or one that climbs above its root.
 */
export function normalizePath(input) {
  if (!isStr(input)) return null;
  let style = 'posix';
  let prefix = '';
  let rest = input;
  const drive = /^([A-Za-z]):[\\/]/.exec(input);
  if (drive) { style = 'win'; prefix = drive[1].toLowerCase() + ':'; rest = input.slice(2); }
  else if (/^\\\\[^\\/]/.test(input)) { style = 'win'; prefix = '//'; rest = input.slice(2); }
  else if (input.startsWith('/')) rest = input;
  else return null;
  if (style === 'win') rest = rest.replace(/\\/g, '/');
  const parts = [];
  for (const seg of rest.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') { if (parts.length === 0) return null; parts.pop(); continue; }
    parts.push(style === 'win' ? seg.toLowerCase() : seg);
  }
  return { style, prefix, parts };
}

/** True only when both paths normalise, share style and prefix, and cwd is root or inside it by whole segments. */
export function isInsideRoot(root, cwd) {
  const r = normalizePath(root);
  const c = normalizePath(cwd);
  if (!r || !c || r.style !== c.style || r.prefix !== c.prefix) return false;
  if (r.parts.length === 0) return false; // a degenerate root ('/' or 'C:\\') is never a run tree
  if (c.parts.length < r.parts.length) return false;
  return r.parts.every((seg, i) => c.parts[i] === seg);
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
    else { const nr = normalizePath(spec.root); if (nr && nr.parts.length === 0) p.push('root is degenerate: a run tree is a real subtree, not a drive or filesystem root (Q4)'); }
    if (!ADAPTERS.includes(spec.adapter)) p.push(`adapter "${spec.adapter}" is not a known adapter`);
    if (spec.declaredArtifacts !== undefined) {
      if (!Array.isArray(spec.declaredArtifacts) || !spec.declaredArtifacts.every(isStr)) p.push('declaredArtifacts must be an array of relative paths');
      else if (spec.kind !== 'build') p.push('declaredArtifacts belongs to a build check');
      else if (spec.declaredArtifacts.some((a) => !isInsideRoot('/r', '/r/' + a.replace(/\\/g, '/')) || /^([A-Za-z]:|\/|\\)/.test(a))) p.push('a declared artifact must be a relative path inside the tree');
    }
    if (!isStr(spec.cwd)) p.push('resolved cwd missing (Q4)');
    else if (isStr(spec.root) && !isInsideRoot(spec.root, spec.cwd)) p.push('cwd is outside the root, or a path is not absolute/normalisable (Q4)');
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
  if (r.source !== undefined && !EVIDENCE_SOURCES.includes(r.source)) p.push('source must be declared or convention');
  if (r.adapter !== undefined && !ADAPTERS.includes(r.adapter)) p.push('adapter is not a known adapter');
  if (r.parserEvidence !== undefined && !PARSER_EVIDENCE.includes(r.parserEvidence)) p.push('parserEvidence is not in the published list');
  if (r.parserEvidence === 'unverified-against-real-tool' && r.state === 'pass') p.push('a parser unverified against the real tool can never produce a pass');
  if (r.state === 'not-run') {
    if (!NOT_RUN_CAUSES.includes(r.cause)) p.push('not-run needs a cause from the published list');
    if (r.exitCode !== undefined && r.exitCode !== null) p.push('not-run means nothing started: no exit code');
    if (r.counts) p.push('not-run means nothing started: no counts');
  } else if (r.state === 'error') {
    if (!ERROR_CAUSES.includes(r.cause)) p.push('error needs a cause from the published list');
  } else {
    if (r.counts && KINDS.includes(r.kind) && r.counts.unit !== UNITS[r.kind]) p.push(`counts.unit must be "${UNITS[r.kind]}" for kind ${r.kind} (the published unit)`);
    const j = judgeCounts({ exitCode: r.exitCode, counts: r.counts, truncated: r.truncated, verdictSurvivedTruncation: r.verdictSurvivedTruncation });
    if (r.state === 'pass' && j.state !== 'pass') p.push(`pass is not supported by the evidence: ${j.reason}`);
    if (r.state === 'fail' && j.state !== 'fail') p.push(`fail is not supported by the evidence: ${j.reason}`);
    if (r.cap !== undefined && !RESULT_CAPS.includes(r.cap)) p.push('cap is not in the published list');
    if (r.state === 'inconclusive' && j.state === 'pass' && r.cap === undefined) p.push('inconclusive claimed but the evidence is a clean pass: use pass, or name the cap that lowers it');
    if (r.cap !== undefined && r.state !== 'inconclusive') p.push('a cap only lowers a result to inconclusive');
  }
  return p;
}

const HEX64 = /^[0-9a-f]{64}$/;
const arr = (x) => Array.isArray(x);

/**
 * The Evidence Pack shape: V6 section 13 plus the design's additions (tree hash, project type, gaps, outside-tree reads,
 * toolchains, P5 gate flags). Slice 1 validates SHAPE and internal consistency only; the gate (slice 6) judges the verdict.
 * @returns {string[]} problems; empty means valid
 */
export function validateEvidencePack(pack) {
  const p = [];
  if (!pack || typeof pack !== 'object') return ['pack is not an object'];
  if (pack.schemaVersion !== PACK_SCHEMA_VERSION) p.push(`schemaVersion must be ${PACK_SCHEMA_VERSION}`);
  for (const k of ['runId', 'requestVersion', 'specVersion', 'planVersion', 'modelProfile', 'diffSummary']) if (!isStr(pack[k])) p.push(`${k} missing (V6 section 13)`);
  if (!HEX64.test(pack.treeHash || '')) p.push('treeHash must be a sha-256 hex digest');
  if (!pack.projectType || !isStr(pack.projectType.type) || !arr(pack.projectType.evidence)) p.push('projectType needs {type, evidence[]} (Q12)');
  if (!pack.gate || !['ran', 'not-run'].includes(pack.gate.status)) p.push('gate.status must be ran or not-run (Q13)');
  else if (pack.gate.status === 'not-run' && !isStr(pack.gate.reason)) p.push('gate not-run needs a reason (Q13)');
  if (!arr(pack.results)) p.push('results must be an array');
  else pack.results.forEach((r, i) => validateCheckResult(r).forEach((x) => p.push(`results[${i}]: ${x}`)));
  const each = (key, fn, why) => {
    if (!arr(pack[key])) { p.push(`${key} must be an array${why ? ` (${why})` : ''}`); return; }
    pack[key].forEach((x, i) => { const e = fn(x); if (e) p.push(`${key}[${i}]: ${e}`); });
  };
  const pathHash = (x) => (isStr(x && x.path) && HEX64.test((x && x.sha256) || '') ? '' : 'needs path and sha256');
  each('gaps', (x) => (isStr(x && x.kind) && isStr(x.reason) ? '' : 'needs kind and reason'), 'Test Plan gaps are recorded, not dropped');
  each('outsideTreeReads', pathHash, 'reads outside the tree are listed, not part of the tree hash');
  each('changedFiles', pathHash);
  each('artifacts', pathHash, 'artifact hashes');
  each('logs', (x) => (isStr(x && x.id) && HEX64.test((x && x.sha256) || '') && x.redacted === true && isStr(x.redactionVersion) ? '' : 'needs id, sha256, redacted:true and redactionVersion (logs are stored redacted)'));
  each('commands', (x) => (isStr(x && x.id) && arr(x.argv) && x.argv.length > 0 && x.argv.every(isStr) && isStr(x.cwd) && arr(x.envAllowlist) && Number.isInteger(x.exitCode) ? '' : 'needs id, argv[], cwd, envAllowlist[] and an integer exitCode'));
  each('findings', (x) => (isStr(x && x.kind) && isStr(x.message) ? '' : 'needs kind and message'));
  each('openRisks', (x) => (isStr(x) ? '' : 'must be a string'));
  each('manualSteps', (x) => (isStr(x) ? '' : 'must be a string'));
  each('waivers', (x) => (isStr(x && x.checkId) && isStr(x.actor) && isStr(x.reason) && isStr(x.expiresAt) && HEX64.test((x && x.treeHash) || '') ? '' : 'needs checkId, actor, reason, expiresAt and treeHash'));
  if (!pack.toolchains || typeof pack.toolchains !== 'object' || arr(pack.toolchains)) p.push('toolchains must be an object of name to version');
  const g = pack.p5Gates;
  if (!g || ['brokerEnforce', 'helperTrust', 'policyEnforce'].some((k) => typeof g[k] !== 'boolean')) p.push('p5Gates needs booleans brokerEnforce, helperTrust, policyEnforce');
  if (!arr(pack.requiredKinds) || !pack.requiredKinds.every((k) => KINDS.includes(k))) p.push('requiredKinds must be an array of known kinds');
  if (!DECISIONS.includes(pack.decision)) p.push(`decision must be one of ${DECISIONS.join(', ')}`);
  if (typeof pack.unverified !== 'boolean') p.push('unverified must be a boolean (Q13)');
  if (pack.decision === 'pass') {
    if (pack.gate && pack.gate.status !== 'ran') p.push('decision pass is invalid when the gate did not run (Q13)');
    if (pack.unverified === true) p.push('decision pass is invalid on an unverified run (Q13)');
    if (arr(pack.results) && arr(pack.requiredKinds) && arr(pack.waivers)) {
      const waived = (r) => pack.waivers.some((w) => w && w.checkId === r.id && w.treeHash === pack.treeHash);
      const req = pack.results.filter((r) => r && pack.requiredKinds.includes(r.kind));
      for (const k of pack.requiredKinds) if (!req.some((r) => r.kind === k)) p.push(`decision pass is invalid: required kind ${k} has no result`);
      for (const r of req) if (r.state !== 'pass' && !waived(r)) p.push(`decision pass contradicts result ${r.id}: ${r.state} with no waiver bound to this tree`);
      const hasPass = pack.results.some((r) => r && r.state === 'pass');
      if (!hasPass && !(pack.requiredKinds.length > 0 && req.length > 0 && req.every(waived))) p.push('decision pass needs at least one pass result, or a valid waiver covering every required kind (Q12)');
    }
  }
  if (arr(pack.results) && arr(pack.commands)) {
    const ran = new Set(pack.commands.map((c) => c && c.id));
    for (const r of pack.results) if (r && r.state !== 'not-run' && !ran.has(r.id)) p.push(`result ${r.id}: state ${r.state} means it started, but no command is recorded for it`);
    const ids = new Set(pack.results.map((r) => r && r.id));
    for (const c of pack.commands) if (c && !ids.has(c.id)) p.push(`command ${c.id}: no result for it`);
  }
  return p;
}

// Refusal handling: a model that declines the task is its own outcome, never an empty build.
export { refusalKind, refusalNudge, refusalSentence } from './refusal.js';
