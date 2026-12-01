// P1-E (early): architecture tests that fail on dependency violations.
// The contracts package must stay pure: no DOM, no V5 globals, no imports from app/core.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const dir = 'packages/contracts';
const files = readdirSync(dir).filter(f => f.endsWith('.js'));

test('contracts: no DOM or browser globals', () => {
  const forbidden = [/\bwindow\b/, /\bdocument\b/, /\blocalStorage\b/, /\bfetch\s*\(/, /\bXMLHttpRequest\b/];
  for (const f of files) {
    const src = readFileSync(path.join(dir, f), 'utf8');
    for (const re of forbidden) assert.equal(re.test(src), false, `${f} references ${re}`);
  }
});
test('contracts: no imports outside the package (barrel discipline)', () => {
  for (const f of files) {
    const src = readFileSync(path.join(dir, f), 'utf8');
    for (const m of src.matchAll(/from\s+['"]([^'"]+)['"]/g)) {
      const target = m[1];
      assert.equal(target.startsWith('.'), true, `${f} imports non-relative ${target}`);
      if (f !== 'index.js') assert.equal(/index\.js$/.test(target), false, `${f} must import siblings directly, not the barrel`);
    }
  }
});
test('contracts: no V5 script imports and no Node-only APIs', () => {
  for (const f of files) {
    const src = readFileSync(path.join(dir, f), 'utf8');
    assert.equal(/from\s+['"](?:node:|fs|path|child_process)/.test(src), false, `${f} imports Node built-ins`);
    assert.equal(/\.\.\/\.\.\/(?:app|core|tools|brain|editor)/.test(src), false, `${f} imports V5 sources`);
  }
});
