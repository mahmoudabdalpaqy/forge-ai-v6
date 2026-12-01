// @ts-check
// Forge V6 project intelligence - JavaScript/TypeScript parser adapter (P2).
//
// No dependencies, no AST. Two steps: (1) mask comments, string/template contents and
// regex literals (same length, newlines kept) so declarations inside them are never
// indexed; (2) recognize declarations/imports with patterns over the masked text. Import
// specifiers are read from the ORIGINAL text at the offsets found in the masked text.
// Limits: see docs/PROJECT_INTELLIGENCE.md (heuristic regex-literal detection, no
// type-level analysis, no scope analysis, computed property names ignored).
import { ERROR_CODES, ForgeError } from '../../contracts/index.js';

const NOT_METHOD = new Set(['if', 'for', 'while', 'switch', 'catch', 'return', 'function', 'with', 'else', 'do', 'typeof', 'await', 'new', 'super']);
const REGEX_PRECEDERS = new Set(['(', ',', '=', ':', '[', '!', '&', '|', '?', '{', '}', ';', '+', '-', '*', '%', '<', '>', '~', '^']);

/**
 * Mask comments, string/template contents and regex literals. Output has identical length and newlines.
 * @param {string} src
 */
export function maskNonCode(src) {
  const out = src.split('');
  const n = src.length;
  let i = 0;
  let prev = ''; // last significant (non-space, non-comment) char
  let prevWord = '';
  const blank = (/** @type {number} */ a, /** @type {number} */ b) => { for (let k = a; k < b; k += 1) if (out[k] !== '\n' && out[k] !== '\r') out[k] = ' '; };
  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    if (c === '/' && d === '/') { let j = i; while (j < n && src[j] !== '\n') j += 1; blank(i, j); i = j; continue; }
    if (c === '/' && d === '*') { let j = src.indexOf('*/', i + 2); j = j < 0 ? n : j + 2; blank(i, j); i = j; continue; }
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < n && src[j] !== c && src[j] !== '\n') { if (src[j] === '\\') j += 1; j += 1; }
      blank(i + 1, j); i = j + 1; prev = c; prevWord = ''; continue;
    }
    if (c === '`') {
      let j = i + 1;
      while (j < n && src[j] !== '`') { if (src[j] === '\\') j += 1; j += 1; }
      blank(i + 1, j); i = j + 1; prev = c; prevWord = ''; continue;
    }
    if (c === '/' && (REGEX_PRECEDERS.has(prev) || prev === '' || prevWord === 'return' || prevWord === 'typeof')) {
      let j = i + 1; let cls = false;
      while (j < n && src[j] !== '\n') {
        if (src[j] === '\\') { j += 2; continue; }
        if (src[j] === '[') cls = true; else if (src[j] === ']') cls = false; else if (src[j] === '/' && !cls) break;
        j += 1;
      }
      if (j < n && src[j] === '/') { blank(i + 1, j); i = j + 1; prev = '/'; prevWord = ''; continue; }
    }
    if (/\s/.test(c)) { i += 1; continue; }
    if (/[\w$]/.test(c)) { let j = i; while (j < n && /[\w$]/.test(src[j])) j += 1; prevWord = src.slice(i, j); prev = src[j - 1]; i = j; continue; }
    prev = c; prevWord = ''; i += 1;
  }
  return out.join('');
}

/** @param {string} masked @param {number} idx */
const lineOf = (masked, idx) => { let n = 1; for (let k = 0; k < idx; k += 1) if (masked.charCodeAt(k) === 10) n += 1; return n; };

/**
 * @param {string} text
 * @returns {{ symbols: Array<{ name: string, kind: string, line: number, exported: boolean, container?: string }>, imports: Array<{ specifier: string, line: number, names: string[], kind?: string }>, exports: string[] }}
 */
export function extract(text) {
  if (typeof text !== 'string') {
    throw new ForgeError(ERROR_CODES.CONTRACT_INVALID, 'js parser: text must be a string', {});
  }
  const masked = maskNonCode(text);
  /** @type {Array<{ name: string, kind: string, line: number, exported: boolean, container?: string }>} */
  const symbols = [];
  /** @type {Array<{ specifier: string, line: number, names: string[], kind?: string }>} */
  const imports = [];
  /** @type {string[]} */
  const exportsList = [];

  // line start offsets for cheap line lookup
  const starts = [0];
  for (let k = 0; k < masked.length; k += 1) if (masked.charCodeAt(k) === 10) starts.push(k + 1);
  const lineAt = (/** @type {number} */ idx) => { let lo = 0; let hi = starts.length - 1; while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= idx) lo = mid; else hi = mid - 1; } return lo + 1; };
  const specAt = (/** @type {number} */ qIdx) => { const close = masked.indexOf(masked[qIdx], qIdx + 1); return close < 0 ? '' : text.slice(qIdx + 1, close); };
  const namesOf = (/** @type {string} */ clause) => clause.replace(/\btype\s+/g, ' ').replace(/[{}]/g, ' ').split(',').map((s) => s.trim().replace(/^\*\s+as\s+/, '').split(/\s+as\s+/)[0].trim()).filter((s) => s && s !== '*');

  let m;
  const importFrom = /^[ \t]*import\b(?!\s*\()([^;'"`]*?)\bfrom\s*(["'])/gm;
  while ((m = importFrom.exec(masked))) imports.push({ specifier: specAt(m.index + m[0].length - 1), line: lineAt(m.index), names: namesOf(m[1]) });
  const importBare = /^[ \t]*import\s*(["'])/gm;
  while ((m = importBare.exec(masked))) imports.push({ specifier: specAt(m.index + m[0].length - 1), line: lineAt(m.index), names: [] });
  const reExport = /\bexport\s+(?:type\s+)?(\*(?:\s+as\s+[\w$]+)?|\{[^}]*\})\s*from\s*(["'])/g;
  while ((m = reExport.exec(masked))) {
    imports.push({ specifier: specAt(m.index + m[0].length - 1), line: lineAt(m.index), names: namesOf(m[1]), kind: 're-export' });
    if (m[1].startsWith('{')) for (const part of m[1].replace(/[{}]/g, '').split(',').map((s) => s.trim()).filter(Boolean)) exportsList.push(part.split(/\s+as\s+/).pop() || part);
  }
  const dyn = /\b(import|require)\s*\(\s*(["'])/g;
  while ((m = dyn.exec(masked))) {
    const before = masked.slice(Math.max(0, m.index - 80), m.index);
    const dm = /(?:const|let|var)\s+(\{[^}]*\}|[\w$]+)\s*=\s*(?:await\s+)?$/.exec(before);
    imports.push({ specifier: specAt(m.index + m[0].length - 1), line: lineAt(m.index), names: dm ? namesOf(dm[1]) : [], kind: m[1] === 'require' ? 'require' : 'dynamic-import' });
  }

  // declarations: line-based over masked text, with brace depth to find class members
  const mlines = masked.split('\n');
  let depth = 0;
  /** @type {Array<{ name: string, depth: number }>} */
  const classStack = [];
  for (let i = 0; i < mlines.length; i += 1) {
    const raw = mlines[i];
    const line = raw.trim();
    const lineNo = i + 1;
    const inClassBody = classStack.length && depth === classStack[classStack.length - 1].depth + 1;
    if (line) {
      if (inClassBody) {
        const mm = /^(?:(?:public|private|protected|static|readonly|abstract|override|async)\s+)*(?:(?:get|set)\s+)?\*?\s*(#?[A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\s*\(/.exec(line);
        if (mm && !NOT_METHOD.has(mm[1]) && !/;\s*$/.test(line)) symbols.push({ name: mm[1], kind: 'method', line: lineNo, exported: false, container: classStack[classStack.length - 1].name });
      } else {
        const exported = /^export\s+/.test(line);
        const body = line.replace(/^export\s+(?:default\s+)?/, '').replace(/^declare\s+/, '');
        let mm;
        if (/^export\s+default\s*$|^export\s+default\s+[^cfa]/.test(line) || /^export\s+default\s+(?:class|function|async)\b/.test(line)) exportsList.push('default');
        if ((mm = /^(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/.exec(body)) && !NOT_METHOD.has(mm[1])) {
          symbols.push({ name: mm[1], kind: 'function', line: lineNo, exported }); if (exported) exportsList.push(mm[1]);
        } else if ((mm = /^(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/.exec(body))) {
          symbols.push({ name: mm[1], kind: 'class', line: lineNo, exported }); if (exported) exportsList.push(mm[1]);
          classStack.push({ name: mm[1], depth });
          const inline = body.indexOf('{') >= 0 ? body.slice(body.indexOf('{') + 1).trim() : '';
          const im = /^(?:(?:static|async|public|private|protected)\s+)*(?:(?:get|set)\s+)?\*?\s*(#?[A-Za-z_$][\w$]*)\s*\(/.exec(inline);
          if (im && !NOT_METHOD.has(im[1])) symbols.push({ name: im[1], kind: 'method', line: lineNo, exported: false, container: mm[1] });
        } else if ((mm = /^(?:const\s+)?(enum|interface|type|namespace|module)\s+([A-Za-z_$][\w$]*)/.exec(body))) {
          symbols.push({ name: mm[2], kind: mm[1], line: lineNo, exported }); if (exported) exportsList.push(mm[2]);
        } else if ((mm = /^(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(.*)$/.exec(body))) {
          const rhs = mm[2];
          const isFn = /^(?:async\s+)?(?:function\b|\([^)]*\)\s*(?::[^=]+)?=>|[A-Za-z_$][\w$]*\s*=>)/.test(rhs);
          const req = /^require\(\s*['"]/.test(rhs.replace(/\s+/g, ''));
          symbols.push({ name: mm[1], kind: isFn ? 'function' : 'const', line: lineNo, exported }); if (exported) exportsList.push(mm[1]);
          void req;
        } else if ((mm = /^(?:const|let|var)\s+\{([^}]*)\}\s*=/.exec(body))) {
          for (const nme of mm[1].split(',').map((s) => s.trim().split(/[:=]/).pop()?.trim() || '').filter((s) => /^[A-Za-z_$][\w$]*$/.test(s))) symbols.push({ name: nme, kind: 'const', line: lineNo, exported });
        } else if (exported && (mm = /^\{([^}]*)\}\s*;?$/.exec(body))) {
          for (const part of mm[1].split(',').map((s) => s.trim()).filter(Boolean)) exportsList.push(part.split(/\s+as\s+/).pop() || part);
        } else if ((mm = /^module\.exports\s*=\s*\{([^}]*)\}?/.exec(line))) {
          for (const part of mm[1].split(',').map((s) => s.trim().split(':')[0].trim()).filter((s) => /^[A-Za-z_$][\w$]*$/.test(s))) { exportsList.push(part); symbols.push({ name: part, kind: 'export', line: lineNo, exported: true }); }
        } else if ((mm = /^(?:module\.)?exports\.([A-Za-z_$][\w$]*)\s*=/.exec(line))) {
          exportsList.push(mm[1]); symbols.push({ name: mm[1], kind: 'export', line: lineNo, exported: true });
        } else if ((mm = /^module\.exports\s*=\s*(?:class|function)?\s*([A-Za-z_$][\w$]*)?/.exec(line))) {
          exportsList.push('default'); if (mm[1]) symbols.push({ name: mm[1], kind: 'export', line: lineNo, exported: true });
        }
      }
    }
    for (const ch of raw) {
      if (ch === '{') depth += 1;
      else if (ch === '}') { depth -= 1; while (classStack.length && depth <= classStack[classStack.length - 1].depth) classStack.pop(); }
    }
  }
  void lineOf;
  imports.sort((a, b) => a.line - b.line);
  return { symbols, imports, exports: [...new Set(exportsList)].sort() };
}

export const jsParser = Object.freeze({
  id: 'javascript',
  extensions: Object.freeze(['.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx']),
  extract,
});
