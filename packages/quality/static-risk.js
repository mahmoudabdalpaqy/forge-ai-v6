// P6 slice 5 (ADR-P6-05): static risk patterns. LINE-BASED regexes over source text: eval, shell strings built from variables,
// disabled TLS verification. It reads lines, not code: a pattern inside a string or a comment is still a hit, and a risky call
// spelled another way is not found. Findings, not a security verdict; nothing is called secure. A hit in a fixture/test/example
// path is a warn; the same allowlist rules as the secret scan apply (recorded entries only).
import { isFixturePath, entryApplies } from './scan.js';

export const RISK_RULES = Object.freeze([
  { id: 'eval', severity: 'fail', re: /(?<![\w$.])eval\s*\(/, langs: /\.(?:[cm]?[jt]sx?|py)$/i, note: 'eval of a string' },
  { id: 'new-function', severity: 'fail', re: /\bnew\s+Function\s*\(/, langs: /\.(?:[cm]?[jt]sx?)$/i, note: 'new Function from a string' },
  { id: 'tls-verify-off', severity: 'fail', re: /rejectUnauthorized\s*:\s*false|NODE_TLS_REJECT_UNAUTHORIZED\s*=\s*['"]?0|verify\s*=\s*False|InsecureSkipVerify\s*:\s*true|CURLOPT_SSL_VERIFYPEER\s*,\s*(?:0|false)/i, langs: /\.(?:[cm]?[jt]sx?|py|go|php)$/i, note: 'TLS certificate verification disabled' },
  { id: 'shell-string', severity: 'warn', re: /\b(?:exec|execSync)\s*\(\s*(?:`[^`]*\$\{|["'][^"']*["']\s*\+)|\bos\.system\s*\(\s*(?:f["']|["'][^"']*["']\s*[+%])|subprocess\.\w+\([^)]*shell\s*=\s*True/, langs: /\.(?:[cm]?[jt]sx?|py)$/i, note: 'a shell command built from a variable' },
]);
const SKIP = /(?:^|\/)(?:node_modules|\.git|dist|build|\.forge)(?:\/|$)/;

/**
 * @param {{files: Record<string,string|null>, allowlist?: any[]}} input
 */
export function scanStaticRisks(input) {
  const hits = []; const downgrades = []; let scanned = 0;
  for (const p of Object.keys(input.files || {}).sort()) {
    const posix = p.replace(/\\/g, '/');
    const text = input.files[p];
    if (SKIP.test(posix) || typeof text !== 'string') continue;
    const rules = RISK_RULES.filter((r) => r.langs.test(posix));
    if (!rules.length) continue;
    scanned += 1;
    text.split('\n').forEach((line, i) => {
      for (const r of rules) {
        if (!r.re.test(line)) continue;
        let severity = r.severity === 'fail' && isFixturePath(posix) ? 'warn' : r.severity;
        const h = { path: posix, line: i + 1, rule: r.id, note: r.note };
        const entry = (input.allowlist || []).find((e) => entryApplies(e, h).ok);
        if (entry) { severity = 'warn'; downgrades.push({ ...h, actor: entry.actor, reason: entry.reason, declaredBy: entry.declaredBy }); }
        hits.push({ ...h, severity });
      }
    });
  }
  return { hits, downgrades, scanned, rules: RISK_RULES.map((r) => r.id) };
}

/** CheckResult of kind static-gate. Unit: gate rule evaluated; a rule with a failing hit counts as failed. */
export function staticGateResult(id, scan) {
  const failing = scan.hits.filter((h) => h.severity === 'fail');
  const failedRules = new Set(failing.map((h) => h.rule));
  const findings = [
    ...scan.hits.map((h) => ({ kind: h.severity === 'fail' ? 'risk-hit' : 'risk-warn', message: `${h.path}:${h.line} ${h.rule}: ${h.note}` })),
    { kind: 'static-limit', message: 'line-based patterns, not a security review: a hit may be a string or comment, and a risky call written another way is not found' },
  ];
  const counts = { total: scan.rules.length, passed: scan.rules.length - failedRules.size, failed: failedRules.size, skipped: 0, todo: 0, unit: 'gate rule evaluated' };
  const base = { id, kind: 'static-gate', adapter: 'exit-only', source: 'declared', findings, counts, downgrades: scan.downgrades };
  if (scan.scanned === 0) return { ...base, state: 'inconclusive', exitCode: 0, reason: 'no source file of a covered language was examined (Q1)' };
  if (failing.length) return { ...base, state: 'fail', exitCode: 1, reason: `${failing.length} risky pattern hit(s) in ${new Set(failing.map((h) => h.path)).size} file(s)` };
  return { ...base, state: 'pass', exitCode: 0, reason: `${scan.scanned} source file(s) examined, no failing pattern (${scan.hits.length} warning(s))` };
}
