import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '../..');
const DIR = path.join(ROOT, 'packages/brains');
const FILES = fs.readdirSync(DIR).filter((f) => f.endsWith('.js'));

/**
 * Strip comments and string/template literals so the ambient-global scan looks at code, not at prose (review defect 9:
 * `fetch('url')` with a space, and Date.now / Math.random, all slipped past the old substring list). A regex is still a
 * text gate, not a proof of purity: it can be fooled by clever encoding, and it cannot see what a helper does at runtime.
 */
const codeOnly = (src) => src
  .replace(/\/\*[\s\S]*?\*\//g, ' ')
  .replace(/\/\/[^\n]*/g, ' ')
  .replace(/'(?:\\.|[^'\\])*'/g, "''")
  .replace(/"(?:\\.|[^"\\])*"/g, '""')
  .replace(/`(?:\\.|[^`\\])*`/g, '``');

/** Ambient globals and non-determinism a pure package must not reach for, matched as whole identifiers or calls. */
const BANNED = [
  [/\bDate\s*\.\s*now\b/, 'Date.now'],
  [/\bnew\s+Date\b/, 'new Date'],
  [/\bMath\s*\.\s*random\b/, 'Math.random'],
  [/(?<![.\w$])performance\s*\./, 'performance'],
  [/(?<![.\w$])fetch\s*\(/, 'fetch'],
  [/(?<![.\w$])XMLHttpRequest\b/, 'XMLHttpRequest'],
  [/(?<![.\w$])setTimeout\s*\(/, 'setTimeout'],
  [/(?<![.\w$])setInterval\s*\(/, 'setInterval'],
  [/(?<![.\w$])queueMicrotask\s*\(/, 'queueMicrotask'],
  [/(?<![.\w$])process\b/, 'process'],
  [/(?<![.\w$])globalThis\b/, 'globalThis'],
  [/(?<![.\w$])window\b/, 'window'],
  [/(?<![.\w$])document\b/, 'document'],
  [/(?<![.\w$])localStorage\b/, 'localStorage'],
  [/(?<![.\w$])sessionStorage\b/, 'sessionStorage'],
  [/(?<![.\w$])require\s*\(/, 'require('],
  [/(?<![.\w$])import\s*\(/, 'import('],
  [/\bnode:/, 'node: import'],
];

/** @param {string} file @param {string} src */
const assertPure = (file, src) => {
  const code = codeOnly(src);
  for (const [pattern, name] of BANNED) {
    assert.equal(pattern.test(code), false, `${file} must not use ${name}`);
  }
};

test('P4 slice 1: packages/brains imports only the pure packages and no ambient global', () => {
  assert.ok(FILES.length > 0, 'the package has files');
  for (const file of FILES) {
    const src = fs.readFileSync(path.join(DIR, file), 'utf8');
    const imports = [...src.matchAll(/from\s+'([^']+)'/g)].map((m) => m[1]);
    for (const spec of imports) {
      // packages/planning-ui/sha256.js is allowed by name: one pure hash function, already used for P3's file hashes.
      assert.match(spec, /^(\.\/[^/]*\.js|\.\.\/(planning|contracts)\/|\.\.\/planning-ui\/sha256\.js$)/, `${file} may only import its own files, packages/planning, packages/contracts or the shipped sha256, not ${spec}`);
    }
    assertPure(file, src);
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
      // packages/planning-ui/sha256.js is allowed by name: one pure hash function, already used for P3's file hashes.
      assert.match(spec, /^(\.\/[^/]*\.js|\.\.\/(planning|contracts)\/|\.\.\/planning-ui\/sha256\.js$)/, `${file} may only import its own files, packages/planning, packages/contracts or the shipped sha256, not ${spec}`);
    }
    assertPure(file, src);
  }
});

test('P4 slice 2 (review defect 9): the ambient-global gate fires on the constructs the old list let through', () => {
  // Each of these is a real escape the reviewer used to get past the substring list; each must now be caught.
  for (const src of ['const t = Date.now();', 'const r = Math.random();', "fetch ('https://example.test/x')", 'const p = performance.now();', 'setTimeout(() => {}, 1);']) {
    assert.throws(() => assertPure('probe.js', src), /must not use/);
  }
  // And a comment or a string that merely mentions them does not trip the gate, so the gate reads code, not prose.
  assert.doesNotThrow(() => assertPure('probe.js', '// fetch is banned here\nconst note = "Math.random()";'));
  // Review residual 3: a property NAMED fetch is not the global fetch. A method on an object is allowed.
  assert.doesNotThrow(() => assertPure('probe.js', 'const r = obj.fetch(); const t = deps.setTimeout(1);'));
  assert.throws(() => assertPure('probe.js', 'const r = fetch("https://x.test");'), /must not use fetch/);
});
