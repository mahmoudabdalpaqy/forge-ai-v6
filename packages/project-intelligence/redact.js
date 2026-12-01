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
const NAME = '(?:secret|token|passw(?:or)?d|passwd|pwd|(?<![a-z])pass(?![a-z])|api[_-]?key|apikey|private[_-]?key|access[_-]?key|credential|كلم[ةه][\\s_]*(?:ال)?(?:سر|مرور)|رمز|مفتاح)';
const KEYCH = '[\\p{L}\\p{N}_.-]';
const SEP = '(?:[ \\t]*[:=：](?![=>])[ \\t]*|\\t+)';
// key (optionally quoted, unicode letters allowed) then : = full-width colon or TAB, then a value (escaped quotes allowed)
const KEY_VALUE = new RegExp(`(["'\`]?${KEYCH}*${NAME}${KEYCH}*["'\`]?${SEP})("(?:[^"\\\\]|\\\\.)+"|'(?:[^'\\\\]|\\\\.)+'|\`[^\`]+\`|[^\\s,;}"'\`]+)`, 'giu');
// a line that is only a secret-named key (value on a following line), optionally with a YAML block-scalar indicator
const KEY_ONLY = new RegExp(`^(\\s*(?:-\\s+)?["'\`]?${KEYCH}*${NAME}${KEYCH}*["'\`]?\\s*)(?:[:=：]\\s*(\\|[+-]?\\d?|>[+-]?\\d?)?)?\\s*$`, 'iu');
const CLI_USER_EQ = /(\s(?:--user|--password|--passwd)=)[^\s"']+/g;
const MYSQL_P = /(\b(?:mysql|mysqldump|mysqladmin|mariadb)\b[^\n]*?\s-p)[^\s-][^\s]*/g;
const XML_SECRET = new RegExp(`(<(${KEYCH}*${NAME}${KEYCH}*)(?:\\s[^>]*)?>)[^<]+(</\\2>)`, 'giu');
const KEY_TPL = new RegExp(`(${KEYCH}*${NAME}${KEYCH}*[ \\t]*[:=][ \\t]*\`)[^\`]*$`, 'iu');
const CLI_USER = /(\s(?:-u|--user)\s+["']?[^\s:"']+:)[^\s"']+/g;
const BARE_TOKEN = /(?<![A-Za-z0-9+/=_-])[A-Za-z0-9+/_-]{32,}={0,2}(?![A-Za-z0-9+/=_-])/g;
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
  if (/^[A-Za-z0-9+/=_-]{32,}$/.test(v) && /[a-z]/.test(v) && /[A-Z]/.test(v) && entropy(v) >= 4.3) return true; // long base64-ish without digits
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
  out = out.replace(CLI_USER_EQ, (m, a) => { n += 1; return `${a}${REDACTED}`; });
  out = out.replace(MYSQL_P, (m, a) => { n += 1; return `${a}${REDACTED}`; });
  out = out.replace(XML_SECRET, (m, a, k, c) => { n += 1; return `${a}${REDACTED}${c}`; });
  out = out.replace(CLI_USER, (m, a) => { n += 1; return `${a}${REDACTED}`; });
  for (const re of [KEY_VALUE]) {
    out = out.replace(re, (m, key, val) => {
      if (val === REDACTED || /^["'`]?\[REDACTED\]/.test(val)) return m;
      const quoted = /^["'`]/.test(val);
      if (!quoted && code && (IDENT_VALUE.test(val) || IDENT_VALUE.test(val.replace(/\)+$/, ""))) && !/\d/.test(val)) return m; // code identifier / call, not a literal
      return hit(key);
    });
  }
  out = out.replace(URL_CREDS, (m, a, b) => { n += 1; return `${a}${REDACTED}${b}`; });
  for (const re of SHAPES) out = out.replace(re, () => hit(''));
  if (!code) out = out.replace(BARE_TOKEN, (m) => (/[a-z]/.test(m) && /[A-Z]/.test(m) && (m.match(/\d/g) || []).length >= 2 && entropy(m) >= 3.8 ? hit('') : m));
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
  // split string concatenation: join the quoted parts of consecutive lines ending in '+' and test the joined value
  const concat = new Set();
  for (let i = 0; i < lines.length; i += 1) {
    if (!/(["'`])[^"'`]*\1\s*\+\s*\r?$/.test(lines[i])) continue;
    let j = i; let joined = '';
    const idxs = [];
    while (j < lines.length) {
      const parts = [...lines[j].matchAll(/(["'`])([^"'`]*)\1/g)];
      if (!parts.length) break;
      joined += parts[parts.length - 1][2]; idxs.push(j);
      if (!/\+\s*\r?$/.test(lines[j])) break;
      j += 1;
    }
    if (idxs.length > 1 && looksLikeSecretString(joined)) for (const k of idxs) concat.add(k);
  }
  /** @type {null | { mode: 'next' | 'block' | 'cont' | 'tpl', indent: number }} */
  let pending = null;
  const out = lines.map((raw, li) => {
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
    if (concat.has(li)) { total += 1; return line.replace(/(["'`])[^"'`]*\1(?!.*["'`])/, (m, q) => `${q}${REDACTED}${q}`) + cr; }
    const indent = line.length - line.trimStart().length;
    if (pending) {
      const p = pending;
      if (!line.trim()) return raw; // blank lines keep the pending state
      if (p.mode === 'tpl') {
        total += 1;
        const bt = line.indexOf('`');
        if (bt < 0) { pending = p; return line.slice(0, indent) + REDACTED + cr; }
        return REDACTED + line.slice(bt) + cr;
      }
      if (p.mode === 'block') {
        if (indent > p.indent) { total += 1; return line.slice(0, indent) + REDACTED + cr; }
        pending = null;
      } else {
        pending = null;
        total += 1;
        if (p.mode === 'cont' && /[+\\]\s*$/.test(line)) pending = { mode: 'cont', indent };
        return line.slice(0, indent) + REDACTED + cr;
      }
    }
    const kt = KEY_TPL.exec(line);
    if (kt) { total += 1; pending = { mode: 'tpl', indent }; return line.slice(0, kt.index + kt[1].length) + REDACTED + cr; }
    const ko = KEY_ONLY.exec(line);
    if (ko) { pending = { mode: ko[2] ? 'block' : 'next', indent }; return raw; }
    const r = redactLine(line, code);
    total += r.n;
    if (r.n && /(?:\+|\\)\s*$/.test(line)) pending = { mode: 'cont', indent };
    return r.line + cr;
  });
  return { text: out.join('\n'), redactions: total };
}
