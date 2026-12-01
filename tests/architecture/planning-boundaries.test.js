import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import * as espree from 'espree';

function walk(d, out = []) { for (const e of readdirSync(d)) { const p = path.join(d, e); statSync(p).isDirectory() ? walk(p, out) : p.endsWith('.js') && out.push(p); } return out; }
const files = walk('packages/planning');

// Purity is checked on the PARSED source (review: the old regex deny-list stripped "//" and could be
// fooled by a string containing "//", and it missed Date(), performance.now, setTimeout, crypto,
// globalThis, process, require and dynamic import()). This is still an assertion about the constructs
// listed here, not a proof of purity.
const BANNED_GLOBALS = new Set([
  'window', 'document', 'localStorage', 'sessionStorage', 'navigator', 'fetch', 'XMLHttpRequest', 'WebSocket',
  'process', 'require', 'module', 'exports', 'globalThis', 'global', 'Deno', 'Bun',
  'Date', 'performance', 'crypto', 'setTimeout', 'setInterval', 'setImmediate', 'queueMicrotask',
  'eval', 'Function', 'Worker', 'SharedArrayBuffer', 'Atomics',
]);
const ALLOWED_IMPORT = /^(?:\.\/|\.\.\/contracts\/)/;

/** @param {string} code @param {string} file @returns {string[]} */
function violations(code, file) {
  const ast = espree.parse(code, { ecmaVersion: 2022, sourceType: 'module', loc: true });
  /** @type {string[]} */
  const out = [];
  /** @param {any} node @param {any} parent */
  const walkNode = (node, parent) => {
    if (!node || typeof node.type !== 'string') return;
    if (node.type === 'Identifier' && BANNED_GLOBALS.has(node.name)) {
      const isProperty = parent && parent.type === 'MemberExpression' && parent.property === node && !parent.computed;
      const isKey = parent && (parent.type === 'Property' || parent.type === 'PropertyDefinition') && parent.key === node && !parent.computed;
      const isLabel = parent && parent.type === 'LabeledStatement';
      if (!isProperty && !isKey && !isLabel) out.push(`${file}:${node.loc.start.line} uses ${node.name}`);
    }
    if (node.type === 'ImportExpression') out.push(`${file}:${node.loc.start.line} uses dynamic import()`);
    if (node.type === 'NewExpression' && node.callee && node.callee.type === 'Identifier' && ['Function', 'Worker'].includes(node.callee.name)) out.push(`${file}:${node.loc.start.line} uses new ${node.callee.name}`);
    if (node.type === 'CallExpression' && node.callee && node.callee.type === 'MemberExpression' && node.callee.object.type === 'Identifier' && node.callee.object.name === 'Math' && node.callee.property.name === 'random') out.push(`${file}:${node.loc.start.line} uses Math.random`);
    for (const key of Object.keys(node)) {
      if (key === 'parent') continue;
      const v = node[key];
      if (Array.isArray(v)) v.forEach((c) => c && typeof c.type === 'string' && walkNode(c, node));
      else if (v && typeof v.type === 'string') walkNode(v, node);
    }
  };
  walkNode(ast, null);
  for (const node of ast.body) {
    // imports AND re-exports: `export ... from 'fs'` / `export * from 'node:os'` is a real hole in a guard
    // that only looks at ImportDeclaration (review R8).
    if (!['ImportDeclaration', 'ExportNamedDeclaration', 'ExportAllDeclaration'].includes(node.type)) continue;
    if (!node.source) continue;
    const spec = node.source.value;
    if (/^(?:node:|fs$|path$|crypto$|child_process$|os$|http)/.test(spec)) out.push(`${file}: imports node built-in ${spec}`);
    else if (!ALLOWED_IMPORT.test(spec)) out.push(`${file}: imports ${spec} outside planning/contracts`);
    if (/project-intelligence/.test(spec)) out.push(`${file}: depends on project-intelligence (P2 contract is not accepted into P3)`);
    if (/^\.\.\/\.\.\/(?:app|core|tools|brain|editor)/.test(spec)) out.push(`${file}: imports V5 ${spec}`);
  }
  return out;
}

test('planning: the purity guard itself catches a re-export and an ambient global', () => {
  // a self-check: the guard must flag a construct even though no real file has one
  assert.deepEqual(violations("export * from 'node:os';\n", 'synthetic.js').length, 1);
  assert.deepEqual(violations("export { readFile } from 'fs';\n", 'synthetic.js').length, 1);
  assert.deepEqual(violations('const t = Date.now();\n', 'synthetic.js').length, 1);
  assert.deepEqual(violations('const r = Math.random();\n', 'synthetic.js').length, 1);
  assert.deepEqual(violations("import x from './local.js';\n", 'synthetic.js').length, 0);
});

test('planning: pure - no DOM/Node/clock/randomness/ambient globals, no V5 or project-intelligence imports', () => {
  assert.ok(files.length >= 6, `expected the planning package files, found ${files.length}`);
  /** @type {string[]} */
  const found = [];
  for (const f of files) found.push(...violations(readFileSync(f, 'utf8'), f));
  assert.deepEqual(found, []);
});
