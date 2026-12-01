// @ts-check
// Forge V6 project intelligence - JavaScript/TypeScript parser adapter (P2).
//
// No dependencies, no AST: a deterministic scanner that extracts top-level
// symbols, imports and exports with line numbers. It is honest about its limits:
// it does not evaluate code, so it sees declarations it can recognize textually
// and reports nothing it cannot (documented in docs/PROJECT_INTELLIGENCE.md).
import { ERROR_CODES, ForgeError } from '../../contracts/index.js';

const KEYWORDS_BEFORE_NAME = new Set(['if', 'for', 'while', 'switch', 'catch', 'return', 'typeof', 'new', 'await', 'function']);

/**
 * @param {string} text
 * @returns {{ symbols: Array<{ name: string, kind: string, line: number, exported: boolean }>, imports: Array<{ specifier: string, line: number, names: string[] }>, exports: string[] }}
 */
export function extract(text) {
  if (typeof text !== 'string') {
    throw new ForgeError(ERROR_CODES.CONTRACT_INVALID, 'js parser: text must be a string', {});
  }
  /** @type {Array<{ name: string, kind: string, line: number, exported: boolean }>} */
  const symbols = [];
  /** @type {Array<{ specifier: string, line: number, names: string[] }>} */
  const imports = [];
  /** @type {string[]} */
  const exportsList = [];
  const lines = text.split('\n');

  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i];
    const line = raw.trim();
    if (!line || line.startsWith('//') || line.startsWith('*') || line.startsWith('/*')) continue;
    const lineNo = i + 1;

    const importMatch = line.match(/^import\s+(?:([\s\S]*?)\s+from\s+)?['"]([^'"]+)['"]/);
    if (importMatch) {
      const clause = (importMatch[1] || '').trim();
      const names = clause
        .replace(/[{}]/g, ' ')
        .split(',')
        .map((n) => n.trim().replace(/^\*\s+as\s+/, '').split(/\s+as\s+/)[0])
        .filter(Boolean);
      imports.push({ specifier: importMatch[2], line: lineNo, names });
      continue;
    }
    const requireMatch = line.match(/^(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*require\(\s*['"]([^'"]+)['"]\s*\)/);
    if (requireMatch) {
      imports.push({ specifier: requireMatch[2], line: lineNo, names: [requireMatch[1]] });
      symbols.push({ name: requireMatch[1], kind: 'const', line: lineNo, exported: false });
      continue;
    }
    const exportDefault = line.match(/^export\s+default\s+(?:class|function)?\s*([A-Za-z_$][\w$]*)?/);
    if (exportDefault) {
      if (exportDefault[1]) symbols.push({ name: exportDefault[1], kind: 'default-export', line: lineNo, exported: true });
      exportsList.push('default');
      continue;
    }
    const exported = /^export\s+/.test(line);
    const body = exported ? line.replace(/^export\s+(?:default\s+)?/, '') : line;

    const fn = body.match(/^(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/);
    if (fn && !KEYWORDS_BEFORE_NAME.has(fn[1])) {
      symbols.push({ name: fn[1], kind: 'function', line: lineNo, exported });
      if (exported) exportsList.push(fn[1]);
      continue;
    }
    const cls = body.match(/^(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/);
    if (cls) {
      symbols.push({ name: cls[1], kind: 'class', line: lineNo, exported });
      if (exported) exportsList.push(cls[1]);
      continue;
    }
    const decl = body.match(/^(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=/);
    if (decl) {
      const isArrow = /=>/.test(body) || /^function/.test(body.slice(body.indexOf('=') + 1).trim());
      symbols.push({ name: decl[1], kind: isArrow ? 'function' : 'const', line: lineNo, exported });
      if (exported) exportsList.push(decl[1]);
      continue;
    }
    const named = body.match(/^\{([^}]*)\}\s*(?:from\s*['"][^'"]+['"])?;?$/);
    if (exported && named) {
      for (const part of named[1].split(',').map((s) => s.trim()).filter(Boolean)) exportsList.push(part.split(/\s+as\s+/).pop() || part);
    }
  }

  return { symbols, imports, exports: [...new Set(exportsList)].sort() };
}

export const jsParser = Object.freeze({
  id: 'javascript',
  extensions: Object.freeze(['.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx']),
  extract,
});
