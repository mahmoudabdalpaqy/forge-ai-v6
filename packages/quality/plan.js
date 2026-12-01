// P6 slice 3 (ADR-P6-03): the rule-based Test Plan. No model. Project type + manifests -> which check kinds are REQUIRED, each
// resolved to a CheckSpec or an explicit gap, plus what the plan does NOT cover. `unknown`, an empty required set, a gap or an
// open tie all make the plan `incomplete`, never `ready` and never a pass (Q12). Waivers are slice 6; the plan only lists gaps.
import { detectProjectType } from './project-type.js';
import { resolveCommands, buildCheckSpec } from './resolver.js';
import { validateCheckSpec } from './index.js';

/** Policy data (conservative defaults). A kind listed here MUST pass for the plan to be satisfiable. Changing it needs an ADR edit. */
export const REQUIRED_KINDS = Object.freeze({
  'web-app': ['test', 'build'],
  'node-library': ['test'],
  'python-project': ['test'],
  'go-module': ['test'],
  'c-cpp-build': ['build'],
});
/** Kinds run when a command is found but never required unless the tree shows the tool (tsconfig.json makes typecheck required). */
export const OPTIONAL_KINDS = Object.freeze(['typecheck', 'lint']);
export const NOT_COVERED = Object.freeze([
  'test quality: a passing test says the checked behaviour held, not that the right behaviour is tested',
  'coverage of the change: the plan does not know which tests exercise the changed files',
  'browser end-to-end and click tests (slice 4)',
  'secret, dependency and static-gate checks (slice 5)',
  'Windows: deferred and untested (EXCEPTION-001)',
]);
const TEST_FILE = /(?:^|\/)(?:[^/]+\.test\.[cm]?[jt]sx?|[^/]+[-_]test\.[cm]?[jt]s|test-[^/]+\.[cm]?[jt]s|test\.[cm]?[jt]s)$|(?:^|\/)test\/.+\.[cm]?js$/;
const SKIP_DIR = /(?:^|\/)(?:node_modules|\.git|dist|build|\.forge)\//;

/** Approximation of node's own test discovery, relative to `relCwd`. Used only as a hint: a wrong list is distrusted by the parser. */
export function discoverTestFiles(paths, relCwd = '') {
  const pre = relCwd ? `${relCwd}/` : '';
  return paths.filter((p) => p.startsWith(pre) && !SKIP_DIR.test(p) && TEST_FILE.test(p)).map((p) => p.slice(pre.length)).sort();
}

/**
 * A convention command becomes `declared` ONLY by a valid promotion (design r2): same project, the exact command text, the same
 * manifest path and hash, not expired, with an actor and a reason. Anything else stays convention and is reported.
 * @returns {{candidate: object, finding?: object}}
 */
export function applyPromotion(candidate, promotions, ctx) {
  const list = (promotions || []).filter((p) => p && p.name === candidate.name);
  if (candidate.kind !== 'convention') {
    const stray = list.filter((p) => p.commandText !== candidate.commandText);
    return stray.length ? { candidate, finding: { kind: 'promotion-ignored', message: `a promotion for ${candidate.name} was ignored: the command is already declared in ${candidate.evidencePath} and the promotion names different text` } } : { candidate };
  }
  if (!list.length) return { candidate };
  const why = [];
  for (const p of list) {
    const bad = [];
    if (!p.actor || !p.reason) bad.push('no actor or reason recorded');
    if (p.projectId !== ctx.projectId) bad.push('another project');
    if (p.commandText !== candidate.commandText) bad.push('the command text changed');
    if (p.manifestPath !== candidate.manifestPath) bad.push('another manifest');
    if (!p.manifestSha256 || ctx.manifestHashes?.[candidate.manifestPath] !== p.manifestSha256) bad.push('the manifest changed or its hash is unknown');
    if (!Number.isFinite(p.expiresAt) || p.expiresAt <= ctx.now) bad.push('expired or no expiry');
    if (!bad.length) return { candidate: { ...candidate, kind: 'declared', evidencePath: `promotion:${candidate.manifestPath}`, promotedBy: p.actor } };
    why.push(bad.join(', '));
  }
  return { candidate, finding: { kind: 'promotion-invalid', message: `a promotion for ${candidate.name} does not apply: ${why.join(' | ')}; the command stays a convention guess` } };
}

/**
 * @param {{paths: string[], files: Record<string,string>, root: string, projectId?: string, promotions?: object[], manifestHashes?: Record<string,string>, now?: number}} input
 */
export function buildTestPlan(input) {
  const { paths = [], files = {}, root } = input;
  const ctx = { projectId: input.projectId, manifestHashes: input.manifestHashes || {}, now: Number.isFinite(input.now) ? input.now : Date.now() };
  const pt = detectProjectType({ paths, files });
  const res = resolveCommands(files);
  const findings = []; const checks = []; const gaps = [];
  const required = new Set(pt.types.flatMap((t) => REQUIRED_KINDS[t] || []));
  if (paths.some((p) => /(?:^|\/)tsconfig\.json$/.test(p) && !SKIP_DIR.test(p))) required.add('typecheck');
  const kinds = [...new Set([...required, ...OPTIONAL_KINDS.filter((k) => res.candidates[k])])];
  const testFilesBySpec = {};
  for (const kind of kinds) {
    const isReq = required.has(kind);
    const tie = res.ties[kind];
    let cand = res.winners[kind];
    if (cand) {
      const pr = applyPromotion(cand, input.promotions, ctx);
      cand = pr.candidate; if (pr.finding) findings.push(pr.finding);
      const spec = /** @type {any} */ (buildCheckSpec(cand, { root }));
      const bad = validateCheckSpec(spec);
      if (bad.length) { gaps.push({ kind, required: isReq, cause: 'no-command-detected', reason: `the resolved command is not a valid spec: ${bad[0]}` }); continue; }
      checks.push({ kind, required: isReq, spec, conventionOnly: spec.source === 'convention' });
      if (spec.adapter === 'node-tap') testFilesBySpec[spec.id] = discoverTestFiles(paths, cand.relCwd);
    } else if (tie) {
      gaps.push({ kind, required: isReq, cause: 'no-command-detected', ask: true, reason: `${tie.length} equally ranked commands for ${kind} (${tie.map((t) => t.evidencePath).join(', ')}): the plan does not guess, the user chooses` });
    } else {
      gaps.push({ kind, required: isReq, cause: 'no-command-detected', reason: `no ${kind} command was found in the manifests` });
    }
  }
  const reasons = [];
  if (pt.type === 'unknown') reasons.push('no recognised project type: nothing is required, so nothing can be satisfied (Q12)');
  for (const g of gaps.filter((x) => x.required)) reasons.push(`required ${g.kind}: ${g.reason}`);
  return { projectType: { type: pt.type, types: pt.types, evidence: pt.evidence, notes: pt.notes }, required: [...required], checks, gaps, testFilesBySpec, status: reasons.length ? 'incomplete' : 'ready', incompleteReasons: reasons, notCovered: [...NOT_COVERED], findings };
}
