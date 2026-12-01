/* global TextEncoder */
// P6 slice 5 (ADR-P6-05): secret scan, detect mode. Pure: path -> text in, hits out. NEVER returns, logs or throws a value: a hit
// is {path, line, rule, kind, severity}. Detection reuses the P2 `redact` (unchanged): it is LINE-PRESERVING, so a line that
// redact changes is a line that holds something it takes for a secret, and the line number is the real one. Rule names are a
// coarse classification of the original line (the value is not kept). Limit: the P2 patterns are shape and name based, so a
// secret in no known shape and under no secret-looking name is not found. "No hits" is never "no secrets".
import { redact } from '../project-intelligence/redact.js';
import { classifyPath, DEFAULT_POLICY } from '../project-intelligence/discovery.js';

export const SCAN_RULES = Object.freeze(['secret-file', 'pem-private-key', 'url-credentials', 'secret-assignment', 'token-or-high-entropy']);
export const SCAN_MAX_BYTES = DEFAULT_POLICY.maxFileBytes;
const FIXTURE_DIR = /(?:^|\/)(?:tests?|__tests__|specs?|fixtures?|examples?|samples?|mocks?|__mocks__|testdata)\//i;
const FIXTURE_FILE = /(?:\.(?:test|spec)\.[a-z]+$|\.(?:example|sample|template)$|\.(?:example|sample|template)\.[a-z]+$)/i;
const SKIP_DIRS = /(?:^|\/)(?:node_modules|\.git|dist|build|\.forge)(?:\/|$)/;

/** A fixture/test/example path: the only place a project-declared entry may downgrade a hit. */
export function isFixturePath(p) {
  const posix = String(p).replace(/\\/g, '/');
  if (posix.split('/').includes('..')) return false; // review N3: a path that climbs is never judged by its prefix
  return FIXTURE_DIR.test(posix) || FIXTURE_FILE.test(posix.split('/').pop() || '');
}

function ruleOf(line, inPem) {
  if (inPem || /-----BEGIN [A-Z0-9 ]*PRIVATE KEY/.test(line)) return 'pem-private-key';
  if (/[a-z][a-z0-9+.-]*:\/\/[^\s:@/"']+:[^\s@/"']+@/i.test(line)) return 'url-credentials';
  if (/(?:secret|token|passw|pwd|api[_-]?key|private[_-]?key|access[_-]?key|credential)[\p{L}\p{N}_.-]*["'`]?\s*[:=]/iu.test(line)) return 'secret-assignment';
  return 'token-or-high-entropy';
}

/**
 * @param {string} text
 * @param {string} [ext]
 * @returns {{line: number, rule: string}[]}
 */
export function scanText(text, ext = '') {
  const src = String(text);
  const red = redact(src, { ext }).text.split('\n');
  const lines = src.split('\n');
  const hits = []; let inPem = false;
  for (let i = 0; i < lines.length; i++) {
    const begin = /-----BEGIN [A-Z0-9 ]*(?:PRIVATE KEY|CERTIFICATE|PGP PRIVATE KEY BLOCK)/.test(lines[i]);
    if (begin) inPem = !/-----END /.test(lines[i].slice(lines[i].indexOf('-----BEGIN') + 10));
    if (red[i] !== lines[i]) hits.push({ line: i + 1, rule: ruleOf(lines[i], inPem || begin) });
    if (inPem && /-----END /.test(lines[i]) && !begin) inPem = false;
  }
  return hits;
}

/** @returns {string|null} the secret-file reason, or null. Path only: the content is never needed. */
export function secretFileReason(p) {
  const c = classifyPath(String(p).replace(/\\/g, '/'));
  return c.action === 'skip' && c.reason.startsWith('secret') ? c.reason : null;
}

/**
 * An allowlist entry is {path, rule, actor, reason, declaredBy: 'project'|'user'}. `path` is an exact path or a prefix ending in "/".
 * A PROJECT entry may only downgrade a hit in a fixture/test/example path. A USER entry (recorded through the helper approval
 * endpoint, a later slice) may downgrade anywhere. An entry with no actor or no reason is ignored and reported.
 */
export function entryApplies(entry, hit) {
  if (!entry || !String(entry.actor || '').trim() || !String(entry.reason || '').trim() || !['project', 'user'].includes(entry.declaredBy)) return { ok: false, why: 'entry has no actor, reason or declaredBy' };
  if (String(entry.path).split('/').includes('..') || hit.path.split('/').includes('..')) return { ok: false, why: 'a path with a .. segment is never matched' };
  const pathOk = entry.path === hit.path || (String(entry.path).endsWith('/') && hit.path.startsWith(entry.path));
  if (!pathOk) return { ok: false, why: 'another path' };
  if (entry.rule !== hit.rule && entry.rule !== '*') return { ok: false, why: 'another rule' };
  if (entry.declaredBy === 'project' && !isFixturePath(hit.path)) return { ok: false, why: 'a project-declared entry cannot downgrade a hit outside a fixture, test or example path' };
  return { ok: true };
}

/**
 * @param {{files: Record<string, string|null>, skipped?: {path: string, reason: string}[], allowlist?: any[], maxBytes?: number}} input files: path -> text (null when not readable)
 * @returns {{hits: object[], downgrades: object[], notScanned: {path: string, reason: string}[], ignoredEntries: object[], scanned: number, rules: string[]}}
 */
export function scanSecrets(input) {
  const files = input.files || {};
  const maxBytes = input.maxBytes || SCAN_MAX_BYTES;
  const hits = []; const downgrades = []; const notScanned = []; const ignoredEntries = [];
  const ignoredSeen = new Set();
  const why = new Map((input.skipped || []).map((s) => [String(s.path).replace(/\\/g, '/'), s.reason]));
  let scanned = 0;
  const judge = (h) => {
    for (const e of input.allowlist || []) {
      const r = entryApplies(e, h);
      if (r.ok) { downgrades.push({ path: h.path, line: h.line, rule: h.rule, kind: h.kind, actor: e.actor, reason: e.reason, declaredBy: e.declaredBy }); return { ...h, severity: 'warn' }; }
      const note = (x) => { const k = `${x.path}|${x.rule}|${x.why}`; if (!ignoredSeen.has(k)) { ignoredSeen.add(k); ignoredEntries.push(x); } };
      if (e && e.path === h.path && r.why.startsWith('a project-declared')) note({ path: e.path, rule: e.rule, why: r.why });
      else if (!e || !String(e.actor || '').trim() || !String(e.reason || '').trim()) note({ path: e && e.path, rule: e && e.rule, why: r.why });
    }
    return { ...h, severity: 'fail' };
  };
  for (const p of Object.keys(files).sort()) {
    const posix = p.replace(/\\/g, '/');
    if (SKIP_DIRS.test(posix)) continue;
    const reason = secretFileReason(posix);
    if (reason) hits.push(judge({ path: posix, line: 0, rule: 'secret-file', kind: 'SECRET-FILE', detail: reason.split(':')[0] }));
    const text = files[p];
    if (text === null || text === undefined) { notScanned.push({ path: posix, reason: why.get(posix) || (reason ? 'secret file: detected by name, content not read' : 'not readable') }); why.delete(posix); continue; }
    if (new TextEncoder().encode(text).length > maxBytes) { notScanned.push({ path: posix, reason: `larger than the ${maxBytes} byte cap: not scanned` }); continue; }
    scanned += 1;
    const ext = posix.includes('.') ? '.' + posix.split('.').pop().toLowerCase() : '';
    for (const h of scanText(text, ext)) hits.push(judge({ path: posix, line: h.line, rule: h.rule, kind: 'CONTENT' }));
  }
  for (const [p, r] of why) notScanned.push({ path: p, reason: r }); // skipped files that never became an entry (symlinks, binary, stopped)
  return { hits, downgrades, notScanned, ignoredEntries, scanned, rules: [...SCAN_RULES] };
}

/** CheckResult of kind secret-scan. Unit: rule evaluated; a rule with a failing hit counts as failed. */
export function secretScanResult(id, scan) {
  const failing = scan.hits.filter((h) => h.severity === 'fail');
  const failedRules = new Set(failing.map((h) => h.rule));
  const findings = [
    ...scan.hits.filter((h) => h.severity === 'warn').map((h) => ({ kind: 'secret-warn', message: `${h.path}:${h.line} ${h.rule} (downgraded by a recorded allowlist entry)` })),
    ...failing.map((h) => ({ kind: 'secret-hit', message: `${h.path}:${h.line} ${h.rule}` })),
    ...scan.notScanned.map((n) => ({ kind: 'not-scanned', message: `${n.path}: ${n.reason}` })),
    ...scan.ignoredEntries.map((e) => ({ kind: 'allowlist-ignored', message: `entry for ${e.path} ignored: ${e.why}` })),
    { kind: 'scan-limit', message: 'pattern-based: no hits does not mean no secrets; values are never recorded' },
  ];
  // review B1: when nothing was examined, no rule was evaluated: total 0 (a full-count 'pass' shape would fail the validator and mislead)
  const examined = scan.scanned > 0 || failing.length > 0;
  const counts = examined ? { total: scan.rules.length, passed: scan.rules.length - failedRules.size, failed: failedRules.size, skipped: 0, todo: 0, unit: 'rule evaluated (a rule with hits counts as failed)' } : { total: 0, passed: 0, failed: 0, skipped: 0, todo: 0, unit: 'rule evaluated (a rule with hits counts as failed)' };
  const base = { id, kind: 'secret-scan', adapter: 'exit-only', source: 'declared', findings, counts, downgrades: scan.downgrades };
  if (scan.scanned === 0 && failing.length === 0) return { ...base, state: 'inconclusive', exitCode: 0, reason: 'no file was scanned (Q1): nothing was examined' };
  if (failing.length) return { ...base, state: 'fail', exitCode: 1, reason: `${failing.length} secret hit(s) in ${new Set(failing.map((h) => h.path)).size} file(s), values not recorded` };
  return { ...base, state: 'pass', exitCode: 0, reason: `${scan.scanned} file(s) scanned, no hit (${scan.downgrades.length} downgraded by recorded entries${scan.notScanned.length ? `, ${scan.notScanned.length} file(s) NOT scanned, listed in the findings` : ''}); pattern-based, not proof of no secrets` };
}
