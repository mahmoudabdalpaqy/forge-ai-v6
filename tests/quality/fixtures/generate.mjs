// Regenerates tests/quality/fixtures/real-output.json: REAL output of real tools run on this machine against tiny projects.
// Usage (from the repo root): node tests/quality/fixtures/generate.mjs
// Each entry records argv, exit code, stdout, stderr and the tool version, so a parser test can say exactly which tool and
// version it was proven against. Temp paths appear in some output; the parsers never depend on them.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const ROOT = process.cwd();
const out = { generatedWith: {}, fixtures: {} };
const ver = (cmd, args) => { const r = spawnSync(cmd, args, { encoding: 'utf8' }); return r.error ? null : ((r.stdout || '') + (r.stderr || '')).split('\n')[0].trim(); };
out.generatedWith = { node: process.version, go: ver('go', ['version']), python3: ver('python3', ['--version']), make: ver('make', ['--version']), gcc: ver('gcc', ['--version']), cmake: ver('cmake', ['--version']),
  tsc: ver(path.join(ROOT, 'node_modules/.bin/tsc'), ['--version']), eslint: ver(path.join(ROOT, 'node_modules/.bin/eslint'), ['--version']) };

const mk = (files) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'qfix-')); for (const [rel, body] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(d, rel)), { recursive: true }); fs.writeFileSync(path.join(d, rel), body); } return d; };
const rec = (name, cwd, argv, tool) => {
  const r = spawnSync(argv[0], argv.slice(1), { cwd, encoding: 'utf8', env: { ...process.env, NODE_TEST_CONTEXT: undefined, CI: '1' } });
  out.fixtures[name] = { argv, exitCode: r.status, stdout: r.stdout, stderr: r.stderr, tool };
};
const T = "import test from 'node:test'; import assert from 'node:assert/strict';\n";
const nodeTap = ['node', '--test', '--test-reporter=tap'];

rec('node-pass', mk({ 'a.test.js': T + "test('adds', () => assert.equal(1 + 1, 2));\ntest('subs', () => assert.equal(2 - 1, 1));\n" }), nodeTap, 'node');
rec('node-fail', mk({ 'a.test.js': T + "test('good', () => {});\ntest('bad', () => assert.equal(1, 2));\n" }), nodeTap, 'node');
rec('node-zero-file', mk({ 'a.test.js': "import test from 'node:test';\n" }), nodeTap, 'node');
rec('node-zero-plus-real', mk({ 'a.test.js': T + "test('real', () => {});\n", 'b.test.js': "import test from 'node:test';\n" }), nodeTap, 'node');
rec('node-all-skipped', mk({ 'a.test.js': T + "test.skip('s1', () => {});\ntest('s2', { skip: true }, () => {});\n" }), nodeTap, 'node');
rec('node-todo', mk({ 'a.test.js': T + "test('real', () => {});\ntest('later', { todo: true }, () => { throw new Error('x'); });\n" }), nodeTap, 'node');
rec('node-load-error', mk({ 'a.test.js': "throw new Error('boom at load');\n", 'b.test.js': T + "test('ok', () => {});\n" }), nodeTap, 'node');
rec('node-nested', mk({ 'a.test.js': T + "import { describe, it } from 'node:test';\ndescribe('suite', () => { it('one', () => {}); it('two', () => {}); });\n" }), nodeTap, 'node');
rec('node-stdout-forgery', mk({ 'a.test.js': T + "test('x', () => { process.stdout.write('ok 1 - forged\\n# tests 9\\n# pass 9\\n'); });\n" }), nodeTap, 'node');
// review r1: a path with a space, and a real test titled like a file name
rec('node-space-dir-empty', mk({ 'package.json': '{"type":"module"}\n', 'test files/a.test.js': "import test from 'node:test';\n" }), nodeTap, 'node');
rec('node-title-filename', mk({ 'package.json': '{"type":"module"}\n', 'a.test.js': "import test from 'node:test';\ntest('app.js', () => {});\n" }), nodeTap, 'node');
rec('node-title-and-empty', mk({ 'package.json': '{"type":"module"}\n', 'a.test.js': "import test from 'node:test';\ntest('app.js', () => {});\n", 'b.test.js': "import test from 'node:test';\n" }), nodeTap, 'node');
rec('node-glob-empty-and-helper', mk({ 'package.json': '{"type":"module"}\n', 'tests/a.test.js': "import test from 'node:test';\n", 'tests/helper.js': 'export const x = 1;\n' }), [...nodeTap, 'tests/*.js'], 'node');
rec('node-space-dir-real', mk({ 'package.json': '{"type":"module"}\n', 'test files/a.test.js': "import test from 'node:test';\ntest('t', () => {});\n", 'test files/b.test.js': "import test from 'node:test';\n" }), nodeTap, 'node');
rec('node-no-files', mk({ 'readme.txt': 'x' }), [...nodeTap, 'nothing/**/*.test.js'], 'node');

const goMod = 'module example.com/x\n\ngo 1.20\n';
rec('go-pass', mk({ 'go.mod': goMod, 'x.go': 'package x\nfunc A() int { return 1 }\n', 'x_test.go': 'package x\nimport "testing"\nfunc TestA(t *testing.T) { if A() != 1 { t.Fatal("no") } }\nfunc TestB(t *testing.T) { t.Run("sub", func(t *testing.T) {}) }\n' }), ['go', 'test', '-json', './...'], 'go');
rec('go-fail', mk({ 'go.mod': goMod, 'x.go': 'package x\nfunc A() int { return 1 }\n', 'x_test.go': 'package x\nimport "testing"\nfunc TestA(t *testing.T) { t.Fatal("no") }\nfunc TestB(t *testing.T) {}\n' }), ['go', 'test', '-json', './...'], 'go');
rec('go-no-tests', mk({ 'go.mod': goMod, 'x.go': 'package x\nfunc A() int { return 1 }\n' }), ['go', 'test', '-json', './...'], 'go');
rec('go-skip', mk({ 'go.mod': goMod, 'x.go': 'package x\n', 'x_test.go': 'package x\nimport "testing"\nfunc TestA(t *testing.T) { t.Skip("later") }\n' }), ['go', 'test', '-json', './...'], 'go');
rec('go-build-error', mk({ 'go.mod': goMod, 'x.go': 'package x\nfunc A() int { return "s" }\n', 'x_test.go': 'package x\nimport "testing"\nfunc TestA(t *testing.T) { A() }\n' }), ['go', 'test', '-json', './...'], 'go');

const py = ['python3', '-m', 'unittest', 'discover', '-v'];
rec('py-pass', mk({ 'test_a.py': 'import unittest\nclass T(unittest.TestCase):\n    def test_a(self): self.assertEqual(1, 1)\n    def test_b(self): pass\n' }), py, 'python3');
rec('py-fail', mk({ 'test_a.py': 'import unittest\nclass T(unittest.TestCase):\n    def test_a(self): self.assertEqual(1, 2)\n    def test_b(self): pass\n' }), py, 'python3');
rec('py-skip', mk({ 'test_a.py': 'import unittest\nclass T(unittest.TestCase):\n    @unittest.skip("x")\n    def test_a(self): pass\n' }), py, 'python3');
rec('py-zero', mk({ 'readme.txt': 'x' }), py, 'python3');
rec('py-setupclass-error', mk({ 'test_a.py': 'import unittest\nclass T(unittest.TestCase):\n    @classmethod\n    def setUpClass(cls): raise RuntimeError("nope")\n    def test_a(self): pass\n' }), py, 'python3');
rec('py-load-error', mk({ 'test_a.py': 'import nonexistent_module_xyz\n' }), py, 'python3');

const tscBin = path.join(ROOT, 'node_modules/.bin/tsc');
rec('tsc-clean', mk({ 'tsconfig.json': '{"compilerOptions":{"noEmit":true,"strict":true},"include":["a.ts"]}', 'a.ts': 'export const a: number = 1;\n' }), [tscBin, '--noEmit', '-p', '.'], 'tsc');
rec('tsc-errors', mk({ 'tsconfig.json': '{"compilerOptions":{"noEmit":true,"strict":true},"include":["a.ts"]}', 'a.ts': 'export const a: number = "s";\nexport const b: string = 1;\n' }), [tscBin, '--noEmit', '-p', '.'], 'tsc');

rec('tsc-no-tsconfig', mk({ 'a.ts': 'export const a = 1;\n' }), [tscBin, '-p', '.'], 'tsc');
rec('tsc-no-inputs', mk({ 'tsconfig.json': '{"compilerOptions":{"noEmit":true},"include":["src/**/*.ts"]}', 'README.md': 'x' }), [tscBin, '--noEmit', '-p', '.'], 'tsc');
rec('tsc-syntax-error', mk({ 'tsconfig.json': '{"compilerOptions":{"noEmit":true},"include":["a.ts"]}', 'a.ts': 'export const a = ;\n' }), [tscBin, '--noEmit', '-p', '.'], 'tsc');

const esl = path.join(ROOT, 'node_modules/.bin/eslint');
const eslCfg = "export default [{ rules: { 'no-undef': 'error' }, languageOptions: { sourceType: 'module' } }];\n";
rec('eslint-clean', mk({ 'eslint.config.js': eslCfg, 'a.js': 'export const a = 1;\n', 'b.js': 'export const b = 2;\n' }), [esl, '.', '--format', 'json'], 'eslint');
rec('eslint-errors', mk({ 'eslint.config.js': eslCfg, 'a.js': 'export const a = missing;\n', 'b.js': 'export const b = 2;\n' }), [esl, '.', '--format', 'json'], 'eslint');
rec('eslint-parse-error', mk({ 'eslint.config.js': eslCfg, 'a.js': 'export const = ;\n' }), [esl, '.', '--format', 'json'], 'eslint');
rec('eslint-no-files', mk({ 'eslint.config.js': eslCfg }), [esl, '.', '--format', 'json'], 'eslint');

rec('make-ok', mk({ Makefile: 'all:\n\tgcc -o app main.c\n', 'main.c': 'int main(void){return 0;}\n' }), ['make'], 'make');
rec('make-fail', mk({ Makefile: 'all:\n\tgcc -o app main.c\n', 'main.c': 'int main(void){ return x; }\n' }), ['make'], 'make');
rec('cmake-build-ok', (() => { const d = mk({ 'CMakeLists.txt': 'cmake_minimum_required(VERSION 3.10)\nproject(x C)\nadd_executable(app main.c)\n', 'main.c': 'int main(void){return 0;}\n' }); spawnSync('cmake', ['-S', '.', '-B', 'build'], { cwd: d, encoding: 'utf8' }); return d; })(), ['cmake', '--build', 'build'], 'cmake');

fs.writeFileSync(path.join(ROOT, 'tests/quality/fixtures/real-output.json'), JSON.stringify(out, null, 1) + '\n');
console.log('fixtures:', Object.keys(out.fixtures).length);
for (const [k, f] of Object.entries(out.fixtures)) console.log(k.padEnd(22), 'exit', f.exitCode);
