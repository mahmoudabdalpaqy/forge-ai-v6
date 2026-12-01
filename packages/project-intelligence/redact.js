// @ts-check
// Forge V6 project intelligence - secret redaction (P2).
// Applied to every file's text BEFORE tokenizing/indexing/excerpting. Redaction is
// LINE-PRESERVING: the output has exactly the same number of lines as the input, so
// line numbers in hits and symbols match the real file (a PEM block becomes one
// [REDACTED] per line, not one line).
// Pattern-based: known token shapes, secret-named assignments (quoted keys, dict keys,
// env-style names), URL credentials, Bearer/Basic, and a high-entropy quoted-string check.
// It cannot guarantee that no secret exists in a file (documented in PROJECT_INTELLIGENCE.md).
export const REDACTED = '[REDACTED]';

const CODE_EXT = new Set(['.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx', '.py', '.cs', '.cpp', '.c', '.h', '.java', '.go', '.rs']);
const NAME = '(?:secret|token|passw(?:or)?d|passwd|pwd|(?<![a-z])pass(?![a-z])|api[_-]?key|apikey|private[_-]?key|access[_-]?key|credential)';
// key (optionally quoted) then : or = then a value
const KEY_VALUE = new RegExp(`(["'\`]?[\\w.-]*${NAME}[\\w.-]*["'\`]?\\s*[:=]\\s*)("[^"]{4,}"|'[^']{4,}'|\`[^\`]{4,}\`|[^\\s,;}"'\`]{4,})`, 'gi');
const IDENT_VALUE = /^[A-Za-z_$][\w$.]*(?:\([^)]*\))?$/;

const SHAPES = [
  /\b(?:sk|pk|rk)[-_](?:live|test|proj)?[-_]?[A-Za-z0-9_-]{16,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{30,}\b/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g,
  /https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9/_-]+/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
  /\bssh-(?:rsa|ed25519|dss)\s+[A-Za-z0-9+/=]{20,}/g,
  /\becdsa-sha2-\S+\s+[A-Za-z0-9+/=]{20,}/g,
  /\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/g,
  /\bnpm_[A-Za-z0-9]{30,}\b/g,
];
const URL_CREDS = /(\b[a-z][a-z0-9+.-]*:\/\/[^\s:@/"']+:)[^\s@/"']+(@)/gi;
const QUOTED = /(["'`])([^"'`\s]{16,})\1/g;
const PEM_BEGIN = /-----BEGIN [A-Z0-9 ]*(?:PRIVATE KEY|CERTIFICATE|PGP PRIVATE KEY BLOCK)[A-Z0-9 ]*-----/;
const PEM_END = /-----END [A-Z0-9 ]*-----/;

/** @param {string} s */
function entropy(s) {
  const f = new Map();
  for (const c of s) f.set(c, (f.get(c) || 0) + 1);
  let h = 0;
  for (const n of f.values()) { const p = n / s.length; h -= p * Math.log2(p); }
  return h;
}

/** @param {string} v */
function looksLikeSecretString(v) {
  if (/^[./~]/.test(v) || /^[a-z]+:\/\//i.test(v) || /^[\w@.\/*-]+\.[a-z]{1,5}$/i.test(v) || v.includes('**')) return false;
  if (!/[A-Za-z]/.test(v) || !/\d/.test(v)) return false;
  return entropy(v) >= 3.6;
}

/**
 * @param {string} line
 * @param {boolean} code
 * @returns {{ line: string, n: number }}
 */
function redactLine(line, code) {
  let n = 0;
  let out = line;
  const hit = (/** @type {string} */ prefix) => { n += 1; return `${prefix}${REDACTED}`; };
  for (const re of [KEY_VALUE]) {
    out = out.replace(re, (m, key, val) => {
      if (val === REDACTED || /^["'`]?\[REDACTED\]/.test(val)) return m;
      const quoted = /^["'`]/.test(val);
      if (!quoted && code && IDENT_VALUE.test(val) && !/\d/.test(val)) return m; // code identifier / call, not a literal
      return hit(key);
    });
  }
  out = out.replace(URL_CREDS, (m, a, b) => { n += 1; return `${a}${REDACTED}${b}`; });
  for (const re of SHAPES) out = out.replace(re, () => hit(''));
  out = out.replace(QUOTED, (m, q, v) => (looksLikeSecretString(v) ? hit(q) + q : m));
  return { line: out, n };
}

/**
 * @param {string} text
 * @param {{ ext?: string }} [options]
 * @returns {{ text: string, redactions: number }}
 */
export function redact(text, options = {}) {
  const code = CODE_EXT.has(options.ext || '');
  const lines = String(text).split('\n');
  let total = 0;
  let inPem = false;
  const out = lines.map((raw) => {
    const cr = raw.endsWith('\r') ? '\r' : '';
    const line = cr ? raw.slice(0, -1) : raw;
    if (inPem) {
      if (PEM_END.test(line)) inPem = false;
      total += 1;
      return REDACTED + cr;
    }
    if (PEM_BEGIN.test(line)) {
      inPem = !PEM_END.test(line.slice(line.search(PEM_BEGIN) + 10));
      total += 1;
      return REDACTED + cr;
    }
    const r = redactLine(line, code);
    total += r.n;
    return r.line + cr;
  });
  return { text: out.join('\n'), redactions: total };
}
