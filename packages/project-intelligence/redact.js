// @ts-check
// Forge V6 project intelligence - secret redaction (P2 exit criterion: no secret leakage).
// Applied to every file's text BEFORE tokenizing/indexing/excerpting, so a secret that sits
// inside an otherwise ordinary source file never reaches the index or a search hit.
// Pattern-based: it catches known token shapes and secret-looking assignments; it is not
// a guarantee against every possible secret (documented in docs/PROJECT_INTELLIGENCE.md).
const PATTERNS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\b(?:sk|pk|rk)[-_][A-Za-z0-9_-]{16,}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{30,}\b/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
  /(\b[\w.-]*(?:secret|token|passw(?:or)?d|api[_-]?key|private[_-]?key|credential)[\w.-]*\s*[:=]\s*)(["'`]?)[^\s"'`,;]{8,}\2/gi,
];
export const REDACTED = '[REDACTED]';

/** @param {string} text @returns {{ text: string, redactions: number }} */
export function redact(text) {
  let n = 0;
  let out = String(text);
  for (const re of PATTERNS) {
    out = out.replace(re, (...args) => {
      n += 1;
      const g1 = typeof args[1] === 'string' && re.source.startsWith('(\\b[\\w') ? args[1] : '';
      return g1 + REDACTED;
    });
  }
  return { text: out, redactions: n };
}
