import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

function walk(d, out = []) { for (const e of readdirSync(d)) { const p = path.join(d, e); statSync(p).isDirectory() ? walk(p, out) : p.endsWith('.js') && out.push(p); } return out; }
const files = walk('packages/project-intelligence');

test('project-intelligence: only *-node.js adapters import Node built-ins', () => {
  for (const f of files) {
    const src = readFileSync(f, 'utf8');
    const node = /from\s+['"](?:node:|fs|path|crypto|child_process|os)/.test(src);
    assert.equal(node, f.endsWith('-node.js'), `${f}: node import ${node}`);
  }
});
test('project-intelligence: no DOM globals and no V5 imports', () => {
  for (const f of files) {
    const src = readFileSync(f, 'utf8');
    for (const re of [/\bwindow\b/, /\bdocument\b/, /\blocalStorage\b/, /\bfetch\s*\(/]) assert.equal(re.test(src), false, `${f} references ${re}`);
    assert.equal(/\.\.\/\.\.\/(?:app|core|tools|brain|editor)/.test(src), false, `${f} imports V5`);
  }
});
