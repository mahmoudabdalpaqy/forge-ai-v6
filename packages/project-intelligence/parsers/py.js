// @ts-check
// Forge V6 project intelligence - Python parser adapter (P2). Textual scanner, not an AST.
// Extracts top-level and nested def/class (with line numbers) and import statements.
import { ERROR_CODES, ForgeError } from '../../contracts/index.js';

/** @param {string} text */
export function extract(text) {
  if (typeof text !== 'string') throw new ForgeError(ERROR_CODES.CONTRACT_INVALID, 'py parser: text must be a string', {});
  /** @type {Array<{ name: string, kind: string, line: number, exported: boolean }>} */
  const symbols = [];
  /** @type {Array<{ specifier: string, line: number, names: string[] }>} */
  const imports = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const l = lines[i];
    let m = /^(\s*)(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/.exec(l);
    if (m) { symbols.push({ name: m[2], kind: m[1] ? 'method' : 'function', line: i + 1, exported: !m[2].startsWith('_') && !m[1] }); continue; }
    m = /^class\s+([A-Za-z_]\w*)/.exec(l);
    if (m) { symbols.push({ name: m[1], kind: 'class', line: i + 1, exported: !m[1].startsWith('_') }); continue; }
    m = /^from\s+(\.*[\w.]*)\s+import\s+(.+)$/.exec(l);
    if (m) { imports.push({ specifier: m[1], line: i + 1, names: m[2].replace(/[()]/g, '').split(',').map((s) => s.trim().split(/\s+as\s+/)[0]).filter(Boolean) }); continue; }
    m = /^import\s+(.+)$/.exec(l);
    if (m) for (const part of m[1].split(',')) imports.push({ specifier: part.trim().split(/\s+as\s+/)[0], line: i + 1, names: [] });
  }
  return { symbols, imports, exports: symbols.filter((s) => s.exported && s.kind !== 'method').map((s) => s.name).sort() };
}

export const pyParser = Object.freeze({ language: 'python', extensions: ['.py'], extract });
