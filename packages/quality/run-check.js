// P6 slice 2 (ADR-P6-02): run ONE check through an INJECTED runner and turn what came back into a validated CheckResult.
// No quality code executes anything itself: production passes `createHelperRunner(Forge.helper)` (every command goes
// through Forge.helper.run, so the P5 gates apply when they are on); tests pass a recorded or stub runner.
import { validateCheckSpec, validateCheckResult, judgeCounts } from './index.js';
import { parseNodeTap, parseGoJson, parsePyUnittest, parseTsc, parseEslintJson, parseExitOnly, parsePytest, parseCargoTest, parseDotnetTest } from './parsers.js';

const PARSERS = {
  'node-tap': { evidence: 'real-output', parse: (o, s, d) => parseNodeTap(o.text, { testFiles: d.testFiles, cwd: s.cwd }) },
  'go-json': { evidence: 'real-output', parse: (o) => parseGoJson(o.text) },
  'py-unittest': { evidence: 'real-output', parse: (o) => parsePyUnittest(o.text) },
  tsc: { evidence: 'real-output', parse: (o) => parseTsc(o.text, o.exitCode) },
  'eslint-json': { evidence: 'real-output', parse: (o) => parseEslintJson(o.text) },
  'exit-only': { evidence: 'real-output', parse: (o, spec) => parseExitOnly(spec.kind, o.exitCode) },
  'unverified-pytest': { evidence: 'unverified-against-real-tool', parse: (o) => parsePytest(o.text) },
  'unverified-cargo': { evidence: 'unverified-against-real-tool', parse: (o) => parseCargoTest(o.text) },
  'unverified-dotnet': { evidence: 'unverified-against-real-tool', parse: (o) => parseDotnetTest(o.text) },
};
/** The V5 helper keeps only the first 200 KB of merged output (LIMITS.maxOut). Measured: see docs/QUALITY_MODEL.md. */
export const HELPER_OUTPUT_CAP = 200 * 1024;
export const DEFAULT_ENV_ALLOWLIST = Object.freeze(['PATH', 'HOME', 'CI']);

/** Map what an injected runner may throw to a not-run cause or an error cause. */
function classifyThrown(e) {
  const code = (e && e.code) || '';
  if (code === 'E_HELPER_ESTOP') return { state: 'not-run', cause: 'estop', reason: 'emergency stop is on: nothing was started' };
  if (/^E_POLICY_/.test(code) || code === 'E_USER_DENIED') return { state: 'not-run', cause: 'policy-refusal', reason: `refused before it started (${code})` };
  if (['ENOENT', 'EACCES', 'ENOTDIR', 'E_TOOL_MISSING'].includes(code)) return { state: 'not-run', cause: 'tool-missing', reason: `the tool could not be found or executed (${code}); nothing started` };
  if (code === 'E_RUN_TIMEOUT') return { state: 'error', cause: 'timeout', reason: 'timed out (the command started)' };
  return { state: 'error', cause: 'spawn-failure', reason: `the runner failed: ${String((e && e.message) || e).slice(0, 160)}` };
}

/**
 * @param {any} spec a CheckSpec (validated here: an invalid or out-of-tree spec is refused, nothing starts)
 * @param {{testFiles?: string[], outputCapBytes?: number, run: (argv: string[], opts: {cwd: string, envAllowlist: string[], timeoutSec: number}) => Promise<{exitCode: number|null, stdout?: string, stderr?: string, output?: string, timedOut?: boolean, killed?: boolean, truncated?: boolean, verdictSurvivedTruncation?: boolean}>, hashFile?: (path: string) => Promise<string|null>, timeoutSec?: number, envAllowlist?: string[]}} deps
 */
export async function runCheck(spec, deps) {
  const base = { id: spec && spec.id, kind: spec && spec.kind, source: spec && spec.source, adapter: spec && spec.adapter };
  const notRun = (cause, reason) => ({ result: { ...base, state: 'not-run', cause, reason }, command: null, output: '' });
  const problems = validateCheckSpec(spec);
  if (!spec || (spec.command === null && spec.gap === 'no-command-detected')) return notRun('no-command-detected', 'the Test Plan has no command for this kind (a gap, not a pass)');
  if (problems.length) return notRun('policy-refusal', `spec refused: ${problems[0]}`);
  const envAllowlist = deps.envAllowlist || DEFAULT_ENV_ALLOWLIST;
  let out;
  try {
    out = await deps.run(spec.command, { cwd: spec.cwd, envAllowlist: [...envAllowlist], timeoutSec: deps.timeoutSec || 120 });
  } catch (e) {
    const c = classifyThrown(e);
    return c.state === 'not-run' ? notRun(c.cause, c.reason) : { result: { ...base, state: 'error', cause: c.cause, reason: c.reason }, command: null, output: '' };
  }
  const text = out.output !== undefined ? String(out.output) : `${out.stdout || ''}${out.stderr ? `\n${out.stderr}` : ''}`;
  const command = { id: spec.id, argv: [...spec.command], cwd: spec.cwd, envAllowlist: [...envAllowlist], exitCode: Number.isInteger(out.exitCode) ? out.exitCode : -1 };
  const done = (result) => ({ result: { ...base, ...result }, command, output: text });
  if (out.timedOut) return done({ state: 'error', cause: 'timeout', reason: 'timed out (the command started)', exitCode: out.exitCode });
  if (out.killed) return done({ state: 'error', cause: 'killed', reason: 'killed before it finished', exitCode: out.exitCode });
  if ((out.exitCode === -1 || !Number.isInteger(out.exitCode)) && /could not run: (?:ENOENT|EACCES|ENOTDIR)/.test(text)) return notRun('tool-missing', 'the tool could not be found or executed (could not run); nothing started');
  if (out.exitCode === 127 && /not found|not recognized|No such file/i.test(text)) return notRun('tool-missing', 'the shell could not find the tool (exit 127)');
  if (out.exitCode === -1 && /^could not start:/.test(text)) return done({ state: 'error', cause: 'spawn-failure', reason: 'the command could not be started', exitCode: -1 });
  if (!Number.isInteger(out.exitCode)) return done({ state: 'error', cause: 'unattributable-exit', reason: 'the runner returned no exit code', exitCode: null });

  const parser = PARSERS[spec.adapter];
  if (!parser) {
    return done({ state: 'inconclusive', reason: `no parser for this runner (${spec.adapter}): exit ${out.exitCode} cannot be turned into a verdict`, exitCode: out.exitCode, parserEvidence: 'none' });
  }
  const parsed = parser.parse({ text, exitCode: out.exitCode }, spec, deps);
  if (out.truncated && parsed.problems.length) {
    parsed.problems = [`output truncated at the runner's cap (${deps.outputCapBytes || HELPER_OUTPUT_CAP} bytes = 200 KB, head kept; P6 does not modify the V5 helper): the verdict lines were lost, so no verdict can be read (Q5). ${parsed.problems[0]}`];
  }
  const common = { exitCode: out.exitCode, parserEvidence: parser.evidence, findings: parsed.findings, truncated: !!out.truncated };
  if (parsed.problems.length) {
    return done({ state: 'inconclusive', reason: parsed.problems[0], ...common, counts: parsed.counts || undefined, problems: parsed.problems });
  }
  const verdict = judgeCounts({ exitCode: out.exitCode, counts: parsed.counts, truncated: !!out.truncated, verdictSurvivedTruncation: out.verdictSurvivedTruncation === true });
  let state = verdict.state; let reason = verdict.reason; let cap; const findings = [...parsed.findings]; let artifacts;
  if (state === 'pass' && parser.evidence !== 'real-output') {
    state = 'inconclusive'; cap = 'unverified-parser'; reason = `parser unverified against the real tool (${spec.adapter}): a pass cannot be claimed; parsed ${verdict.reason}`;
  }
  if (state === 'pass' && spec.kind === 'build') {
    if (spec.declaredArtifacts && spec.declaredArtifacts.length) {
      artifacts = [];
      const missing = [];
      for (const rel of spec.declaredArtifacts) {
        const sha = deps.hashFile ? await deps.hashFile(`${spec.cwd.replace(/[\\/]+$/, '')}/${rel}`) : null;
        if (sha && /^[0-9a-f]{64}$/.test(sha)) artifacts.push({ path: rel, sha256: sha }); else missing.push(rel);
      }
      if (missing.length) { state = 'inconclusive'; cap = 'artifact-missing'; reason = `build exited 0 but declared artifact(s) are missing or unhashable: ${missing.join(', ')}`; artifacts = undefined; }
      else findings.push({ kind: 'build-artifacts', message: `build pass tied to ${artifacts.length} declared artifact hash(es); an artifact that existed before this run and is unchanged is not proof this run produced it` });
    } else findings.push({ kind: 'build-exit-only', message: 'build pass rests on the exit code only: no artifact is declared' });
  }
  const result = /** @type {any} */ ({ state, reason, ...common, verdictSurvivedTruncation: out.verdictSurvivedTruncation === true, findings, counts: parsed.counts });
  if (cap) result.cap = cap;
  if (artifacts) result.artifacts = artifacts;
  const invalid = validateCheckResult({ ...base, ...result, kind: spec.kind });
  if (invalid.length) return done({ state: 'inconclusive', reason: `internal: result failed validation: ${invalid[0]}`, exitCode: out.exitCode, parserEvidence: parser.evidence });
  return done(result);
}

/**
 * Adapt Forge.helper.run(program, args, cwd, timeoutSec) to the runner contract. The V5 helper merges stdout and stderr
 * into `output`, caps it at 200 KB keeping the HEAD, reports `exit`, `timedOut` and `truncated`; it throws on a denied
 * command or a command that never started. Nothing here widens what the helper allows.
 */
export function createHelperRunner(helper) {
  return async (argv, opts) => {
    let r;
    try { r = await helper.run(argv[0], argv.slice(1), opts.cwd, opts.timeoutSec); } catch (e) {
      const msg = String((e && e.message) || e);
      const err = /** @type {any} */ (new Error(msg));
      err.code = (e && e.code) || (/denied this command/.test(msg) ? 'E_USER_DENIED' : /^not started:/.test(msg) ? 'E_POLICY_CONCURRENCY' : /no answer in time/.test(msg) ? 'E_RUN_TIMEOUT' : '');
      throw err;
    }
    if (!r || typeof r !== 'object') { const err = /** @type {any} */ (new Error('the helper returned no result')); err.code = 'E_RUN_NO_RESULT'; throw err; }
    return { exitCode: Number.isInteger(r.exit) ? r.exit : null, output: String(r.output || ''), timedOut: !!r.timedOut, truncated: !!r.truncated, verdictSurvivedTruncation: false };
  };
}
