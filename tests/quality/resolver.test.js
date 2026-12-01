// P6 slice 2: P6's own resolver. Includes the design reviewer's probe as a regression: detect.js lets file order decide.
import test from 'node:test';
import assert from 'node:assert/strict';
import { detectProject } from '../../packages/project-intelligence/detect.js';
import { resolveCommands, buildCheckSpec, classifyScript } from '../../packages/quality/resolver.js';
import { validateCheckSpec } from '../../packages/quality/index.js';

const pkg = JSON.stringify({ name: 'x', scripts: { test: 'node --test', lint: 'eslint .', build: 'vite build', typecheck: 'tsc --noEmit' } });
const A = { 'package.json': pkg, 'go.mod': 'module x\n' };
const B = { 'go.mod': 'module x\n', 'package.json': pkg };

test('resolver: a declared package.json test beats a go.mod convention in BOTH file orders (fails on detect.js output)', () => {
  const [a, b] = [resolveCommands(A), resolveCommands(B)];
  assert.equal(a.winners.test.kind, 'declared');
  assert.deepEqual(a, b, 'file order does not change the result');
  assert.equal(a.winners.test.evidencePath, 'package.json:scripts.test');
  assert.equal(a.candidates.test.length, 2, 'the go.mod convention is KEPT as a candidate, not overwritten');
  // the regression premise: detect.js keeps one slot and file order decides
  const dA = detectProject(A).toolchain.commands.test.command;
  const dB = detectProject(B).toolchain.commands.test.command;
  assert.notEqual(dA, dB, 'detect.js is order dependent (this is why P6 has its own resolver)');
});

test('resolver: kind and evidencePath are separate fields, and a convention-only name is a convention', () => {
  const r = resolveCommands({ 'go.mod': 'module x\n', 'Makefile': 'all:\n\ttrue\n' });
  assert.equal(r.winners.test.kind, 'convention');
  assert.equal(r.winners.test.evidencePath, 'go.mod:convention');
  assert.deepEqual(r.winners.test.argv, ['go', 'test', '-json', './...'], 'go is pinned to -json so executed tests can be counted');
  assert.deepEqual(r.winners.build.argv, ['make']);
});

test('resolver: ties are listed and the plan ASKS, never guesses (two package.json; two conventions for one name)', () => {
  const two = resolveCommands({ 'package.json': pkg, 'web/package.json': JSON.stringify({ scripts: { test: 'node --test' } }) });
  assert.equal(two.winners.test, null);
  assert.deepEqual(two.ties.test.map((c) => c.manifestPath), ['package.json', 'web/package.json']);
  assert.ok(two.ask.includes('test'));
  const conv = resolveCommands({ 'go.mod': 'module x\n', 'Cargo.toml': '[package]\n' });
  assert.equal(conv.winners.test, null, 'go and cargo both claim test');
  assert.deepEqual(conv.ask, ['test']);
  assert.deepEqual(resolveCommands({ 'b/package.json': pkg, 'a/package.json': pkg }), resolveCommands({ 'a/package.json': pkg, 'b/package.json': pkg }), 'tie order is deterministic');
});

test('resolver: script text decides the parser, composite or unknown scripts are unrecognised, and pins are added only when needed', () => {
  assert.deepEqual(classifyScript('test', 'node --test'), { adapter: 'node-tap', pin: ['--test-reporter=tap'] });
  assert.deepEqual(classifyScript('test', 'node --test --test-reporter=tap tests/'), { adapter: 'node-tap', pin: [] });
  assert.equal(classifyScript('test', 'node --test --test-reporter=spec').adapter, 'unrecognised');
  assert.equal(classifyScript('test', 'node --test && echo done').adapter, 'unrecognised');
  assert.equal(classifyScript('test', 'jest').adapter, 'unrecognised');
  assert.equal(classifyScript('test', 'vitest run').adapter, 'unrecognised');
  assert.deepEqual(classifyScript('lint', 'eslint .'), { adapter: 'eslint-json', pin: ['--format', 'json'] });
  assert.equal(classifyScript('lint', 'eslint . --format stylish').adapter, 'unrecognised');
  assert.equal(classifyScript('typecheck', 'tsc --noEmit').adapter, 'tsc');
  assert.equal(classifyScript('build', 'vite build && cp a b').adapter, 'exit-only', 'a build is judged by its exit code');
  const r = resolveCommands(A);
  assert.deepEqual(r.winners.test.argv, ['npm', 'run', 'test', '--', '--test-reporter=tap']);
  assert.deepEqual(r.winners.lint.argv, ['npm', 'run', 'lint', '--', '--format', 'json']);
});

test('resolver: python convention picks pytest only when the manifest names it, and pytest is an UNVERIFIED parser', () => {
  assert.equal(resolveCommands({ 'requirements.txt': 'requests\n' }).winners.test.adapter, 'py-unittest');
  assert.equal(resolveCommands({ 'requirements.txt': 'pytest\n' }).winners.test.adapter, 'unverified-pytest');
  assert.equal(resolveCommands({ 'Cargo.toml': '[package]\n' }).winners.test.adapter, 'unverified-cargo');
  assert.equal(resolveCommands({ 'app.csproj': '<Project/>' }).winners.test.adapter, 'unverified-dotnet');
  assert.equal(resolveCommands({ 'app.csproj': '<Project/>' }).winners.build.adapter, 'exit-only');
  assert.equal(resolveCommands({ 'tsconfig.json': '{}' }).winners.typecheck.kind, 'convention');
});

test('buildCheckSpec: a nested manifest runs in its own directory inside the tree, and the spec validates (Q4 shape)', () => {
  const r = resolveCommands({ 'web/package.json': JSON.stringify({ scripts: { test: 'node --test' } }) });
  const spec = buildCheckSpec(r.winners.test, { root: '/run/tree' });
  assert.equal(spec.cwd, '/run/tree/web');
  assert.equal(spec.id, 'test:web');
  assert.deepEqual(validateCheckSpec(spec), []);
  assert.ok(validateCheckSpec(buildCheckSpec(r.winners.test, { root: '/' })).some((p) => /degenerate/.test(p)), 'a degenerate root is refused');
  assert.equal(spec.source, 'declared');
  assert.equal(spec.evidencePath, 'web/package.json:scripts.test');
  assert.equal(buildCheckSpec(resolveCommands({ Makefile: 'x:\n' }).winners.build, { root: '/r/t', declaredArtifacts: ['app'] }).declaredArtifacts[0], 'app');
});

test('resolver reads nothing but the files it is given and tolerates invalid JSON', () => {
  assert.deepEqual(resolveCommands({ 'package.json': '{oops' }).candidates, {});
  assert.deepEqual(resolveCommands({}).winners, {});
  assert.deepEqual(resolveCommands(undefined).ask, []);
});
