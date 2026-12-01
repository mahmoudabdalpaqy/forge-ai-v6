// P1-E: architecture tests that fail on dependency violations.
// packages/core is the V6 core (registry, ownership, facade). It must stay pure:
// everything it needs is injected, so it cannot reach for a browser global or a
// V5 script behind the caller's back.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const dir = 'packages/core';
const files = readdirSync(dir).filter((f) => f.endsWith('.js'));
const source = (f) => readFileSync(path.join(dir, f), 'utf8');
const importTargets = (src) => [...src.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]);

test('core: no DOM, browser or ambient globals', () => {
  const forbidden = [/\bwindow\b/, /\bdocument\b/, /\blocalStorage\b/, /\bindexedDB\b/, /\bglobalThis\b/, /\bfetch\s*\(/, /\bXMLHttpRequest\b/];
  for (const f of files) {
    const src = source(f);
    for (const re of forbidden) assert.equal(re.test(src), false, `${f} references ${re}`);
  }
});

test('core: imports stay inside packages and use the contracts barrel', () => {
  for (const f of files) {
    for (const target of importTargets(source(f))) {
      assert.equal(target.startsWith('.'), true, `${f} imports non-relative ${target}`);
      assert.equal(/\.\.\/\.\.\/(?:app|core|tools|brain|editor)/.test(target), false, `${f} imports a V5 source: ${target}`);
      assert.equal(/^\.\.\/(?!contracts\/index\.js$)/.test(target), false, `${f} imports outside packages/contracts barrel: ${target}`);
      if (f !== 'index.js') assert.equal(/^\.\/index\.js$/.test(target), false, `${f} must import siblings directly, not the barrel`);
    }
  }
});

test('core: no Node built-ins (the package must run in the renderer too)', () => {
  for (const f of files) {
    assert.equal(/from\s+['"](?:node:|fs|path|child_process|os|crypto)/.test(source(f)), false, `${f} imports a Node built-in`);
  }
});

test('core: the barrel exports every module surface', () => {
  const barrel = source('index.js');
  for (const f of files.filter((n) => n !== 'index.js')) {
    const base = f.replace(/\.js$/, '');
    assert.equal(barrel.includes(`./${base}.js`), true, `index.js does not re-export ${f}`);
  }
  for (const symbol of ['createServiceRegistry', 'createOwnershipRegistry', 'createOwnedState', 'FACADE_CONTRACT', 'installCompatibilityFacade', 'createCompatibilityFacade', 'createCancellationScope']) {
    assert.equal(barrel.includes(symbol), true, `barrel is missing ${symbol}`);
  }
});
