import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

function walk(d, out = []) { for (const e of readdirSync(d)) { const p = path.join(d, e); statSync(p).isDirectory() ? walk(p, out) : p.endsWith('.js') && out.push(p); } return out; }
const files = walk('packages/planning');

test('planning: pure - no Node built-ins, no DOM, no clock/randomness, no V5 or project-intelligence imports', () => {
  assert.ok(files.length >= 6);
  for (const f of files) {
    const src = readFileSync(f, 'utf8').replace(/\/\/.*$/gm, '');
    assert.equal(/from\s+['"](?:node:|fs|path|crypto|child_process|os)/.test(src), false, `${f}: node import`);
    for (const re of [/\bwindow\b/, /\bdocument\b/, /\blocalStorage\b/, /\bfetch\s*\(/, /Date\.now\s*\(/, /new Date\s*\(/, /Math\.random\s*\(/]) assert.equal(re.test(src), false, `${f} references ${re}`);
    assert.equal(/\.\.\/\.\.\/(?:app|core|tools|brain|editor)/.test(src), false, `${f} imports V5`);
    assert.equal(/project-intelligence/.test(src), false, `${f} depends on project-intelligence (P2 contract is not accepted into P3)`);
    for (const m of src.matchAll(/from\s+['"](\.[^'"]+)['"]/g)) assert.ok(/^\.\/|^\.\.\/contracts\//.test(m[1]), `${f}: import ${m[1]} outside planning/contracts`);
  }
});
