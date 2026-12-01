import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '../..');
const DIR = path.join(ROOT, 'packages/brains');
const FILES = fs.readdirSync(DIR).filter((f) => f.endsWith('.js'));

test('P4 slice 1: packages/brains imports only the pure packages and no ambient global', () => {
  assert.ok(FILES.length > 0, 'the package has files');
  for (const file of FILES) {
    const src = fs.readFileSync(path.join(DIR, file), 'utf8');
    const imports = [...src.matchAll(/from\s+'([^']+)'/g)].map((m) => m[1]);
    for (const spec of imports) {
      assert.match(spec, /^(\.\/[^/]*\.js|\.\.\/(planning|contracts)\/)/, `${file} may only import its own files, packages/planning or packages/contracts, not ${spec}`);
    }
    for (const banned of ['node:', 'require(', 'import(', 'globalThis', 'window', 'document', 'fetch(', 'process.', 'localStorage']) {
      assert.equal(src.includes(banned), false, `${file} must not use ${banned}`);
    }
  }
});

test('P4 slice 2: packages/collab imports only the pure packages and no ambient global', () => {
  const dir = path.join(ROOT, 'packages/collab');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.js'));
  assert.ok(files.length > 0, 'the package has files');
  for (const file of files) {
    const src = fs.readFileSync(path.join(dir, file), 'utf8');
    const imports = [...src.matchAll(/from\s+'([^']+)'/g)].map((m) => m[1]);
    for (const spec of imports) {
      assert.match(spec, /^(\.\/[^/]*\.js|\.\.\/(planning|contracts)\/)/, `${file} may only import its own files, packages/planning or packages/contracts, not ${spec}`);
    }
    for (const banned of ['node:', 'require(', 'import(', 'globalThis', 'window', 'document', 'fetch(', 'process.', 'localStorage']) {
      assert.equal(src.includes(banned), false, `${file} must not use ${banned}`);
    }
  }
});
