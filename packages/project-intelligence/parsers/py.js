// @ts-check
// Forge V6 project intelligence - Python parser adapter (P2). Line scanner over text with
// comments and string contents (including triple-quoted) masked; not an AST.
// Extracts def/class (nested classes and methods carry a `container`), imports incl.
// parenthesized multi-line `from x import (a,\n b)`.
import { ERROR_CODES, ForgeError } from '../../contracts/index.js';

/** @param {string} src */
export function maskPython(src) {
  const out = src.split('');
  const n = src.length;
  let i = 0;
  const blank = (/** @type {number} */ a, /** @type {number} */ b) => { for (let k = a; k < b; k += 1) if (out[k] !== '\n' && out[k] !== '\r') out[k] = ' '; };
  while (i < n) {
    const c = src[i];
    if (c === '#') { let j = i; while (j < n && src[j] !== '\n') j += 1; blank(i, j); i = j; continue; }
    if (c === '"' || c === "'") {
      const tri = src.startsWith(c.repeat(3), i);
      if (tri) {
        let j = src.indexOf(c.repeat(3), i + 3); j = j < 0 ? n : j;
        blank(i + 3, j); i = Math.min(n, j + 3); continue;
      }
      let j = i + 1;
      while (j < n && src[j] !== c && src[j] !== '\n') { if (src[j] === '\\') j += 1; j += 1; }
      blank(i + 1, j); i = j + 1; continue;
    }
    i += 1;
  }
  return out.join('');
}

/** @param {string} text */
export function extract(text) {
  if (typeof text !== 'string') throw new ForgeError(ERROR_CODES.CONTRACT_INVALID, 'py parser: text must be a string', {});
  const masked = maskPython(text);
  /** @type {Array<{ name: string, kind: string, line: number, exported: boolean, container?: string }>} */
  const symbols = [];
  /** @type {Array<{ specifier: string, line: number, names: string[] }>} */
  const imports = [];
  const lines = masked.split('\n');
  /** @type {Array<{ name: string, indent: number }>} */
  const classes = [];
  for (let i = 0; i < lines.length; i += 1) {
    const l = lines[i].replace(/\r$/, '');
    if (!l.trim()) continue;
    const indent = l.length - l.trimStart().length;
    while (classes.length && indent <= classes[classes.length - 1].indent) classes.pop();
    const container = classes.length ? classes.map((c) => c.name).join('.') : undefined;
    let m = /^(\s*)(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/.exec(l);
    if (m) {
      const isMethod = !!container;
      symbols.push({ name: m[2], kind: isMethod ? 'method' : 'function', line: i + 1, exported: !m[2].startsWith('_') && !m[1], ...(container ? { container } : {}) });
      continue;
    }
    m = /^(\s*)class\s+([A-Za-z_]\w*)/.exec(l);
    if (m) {
      symbols.push({ name: m[2], kind: 'class', line: i + 1, exported: !m[2].startsWith('_') && !m[1], ...(container ? { container } : {}) });
      classes.push({ name: m[2], indent });
      continue;
    }
    m = /^\s*from\s+(\.*[\w.]*)\s+import\s+(.*)$/.exec(l);
    if (m) {
      let rest = m[2];
      let j = i;
      if (rest.includes('(') && !rest.includes(')')) {
        while (j + 1 < lines.length && !rest.includes(')')) { j += 1; rest += ` ${lines[j]}`; }
      } else if (/\\\s*$/.test(rest)) {
        while (j + 1 < lines.length && /\\\s*$/.test(rest)) { j += 1; rest = rest.replace(/\\\s*$/, ' ') + lines[j]; }
      }
      imports.push({ specifier: m[1], line: i + 1, names: rest.replace(/[()\\]/g, '').split(',').map((s) => s.trim().split(/\s+as\s+/)[0]).filter(Boolean) });
      i = j;
      continue;
    }
    m = /^\s*import\s+(.+)$/.exec(l);
    if (m) for (const part of m[1].split(',')) imports.push({ specifier: part.trim().split(/\s+as\s+/)[0], line: i + 1, names: [] });
  }
  return { symbols, imports, exports: symbols.filter((s) => s.exported && s.kind !== 'method').map((s) => s.name).sort() };
}

export const pyParser = Object.freeze({ language: 'python', extensions: ['.py'], extract });
