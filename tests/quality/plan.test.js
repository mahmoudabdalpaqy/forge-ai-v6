// P6 slice 3: project-type rule and the rule-based Test Plan. Q12 (vacuous plan) is defended here.
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { runCheck } from '../../packages/quality/run-check.js';
import assert from 'node:assert/strict';
import { detectProjectType } from '../../packages/quality/project-type.js';
import { buildTestPlan, applyPromotion, discoverTestFiles, REQUIRED_KINDS } from '../../packages/quality/plan.js';

const pj = (o) => JSON.stringify(o);
const plan = (files, extra = {}) => buildTestPlan({ paths: Object.keys(files).concat(extra.morePaths || []), files, root: '/run/tree', ...extra });

test('project type: each type is recognised from its manifests with the evidence named; a tree with none is unknown, not a guess', () => {
  const t = (files, more = []) => detectProjectType({ paths: Object.keys(files).concat(more), files });
  assert.equal(t({ 'package.json': pj({ dependencies: { react: '1' } }) }).type, 'web-app');
  assert.equal(t({ 'package.json': pj({ name: 'x' }) }, ['index.html']).type, 'web-app');
  assert.equal(t({ 'package.json': pj({ name: 'x' }) }).type, 'node-library');
  assert.equal(t({ 'go.mod': 'module x' }).type, 'go-module');
  for (const f of ['setup.py', 'setup.cfg', 'Pipfile', 'pyproject.toml']) assert.equal(t({ [f]: '' }).type, 'python-project', f);
  assert.equal(t({ 'requirements.txt': 'flask' }).type, 'python-project');
  assert.equal(t({ 'CMakeLists.txt': '' }).type, 'c-cpp-build');
  assert.equal(t({ Makefile: 'all:' }, ['main.c']).type, 'c-cpp-build');
  const bare = t({ Makefile: 'all:' });
  assert.equal(bare.type, 'unknown', 'a Makefile alone is not a C project');
  assert.ok(bare.notes.length);
  assert.equal(t({}).type, 'unknown');
  const multi = t({ 'package.json': pj({}), 'go.mod': 'm' });
  assert.equal(multi.type, 'multi');
  assert.deepEqual(multi.types.sort(), ['go-module', 'node-library']);
  assert.ok(multi.evidence.every((e) => e.path && e.reason));
  assert.equal(t({ 'node_modules/x/package.json': pj({}) }).type, 'unknown', 'vendored manifests are not the project');
  assert.equal(t({ 'package.json': '{not json' }).type, 'unknown', 'a broken manifest is not evidence');
});

test('Q12 vacuous plan: an unknown type, or an empty required set, is incomplete - never ready - and says why', () => {
  const p = plan({ 'README.md': 'x' });
  assert.equal(p.projectType.type, 'unknown');
  assert.equal(p.status, 'incomplete');
  assert.match(p.incompleteReasons[0], /no recognised project type/);
  assert.deepEqual(p.required, []);
  assert.deepEqual(p.checks, []);
  assert.ok(p.notCovered.length >= 4, 'the plan states what it does not cover');
  assert.equal(plan({}).status, 'incomplete');
  for (const t of Object.keys(REQUIRED_KINDS)) assert.ok(REQUIRED_KINDS[t].length > 0, `${t} requires something`);
});

test('a required kind with no command is an explicit no-command-detected gap and the plan is incomplete; with commands it is ready', () => {
  const lib = plan({ 'package.json': pj({ name: 'x', scripts: { lint: 'eslint .' } }) });
  assert.equal(lib.status, 'incomplete');
  const g = lib.gaps.find((x) => x.kind === 'test');
  assert.equal(g.cause, 'no-command-detected');
  assert.equal(g.required, true);
  assert.ok(lib.checks.some((c) => c.kind === 'lint' && !c.required), 'an optional lint is planned but not required');
  const ok = plan({ 'package.json': pj({ name: 'x', scripts: { test: 'node --test' } }) });
  assert.equal(ok.status, 'ready');
  assert.deepEqual(ok.checks.map((c) => c.kind), ['test']);
  assert.equal(ok.checks[0].spec.adapter, 'node-tap');
  assert.equal(ok.checks[0].conventionOnly, false);
});

test('a web app requires test and build; a tsconfig adds typecheck; a tie is a gap that asks, never a guess', () => {
  const web = plan({ 'package.json': pj({ dependencies: { vue: '3' }, scripts: { test: 'node --test', build: 'vite build' } }), 'tsconfig.json': '{}' });
  assert.deepEqual([...web.required].sort(), ['build', 'test', 'typecheck']);
  assert.equal(web.status, 'ready');
  const tie = plan({ 'package.json': pj({}), 'a/package.json': pj({ scripts: { test: 'node --test' } }), 'b/package.json': pj({ scripts: { test: 'node --test' } }) });
  const g = tie.gaps.find((x) => x.kind === 'test');
  assert.equal(g.ask, true);
  assert.equal(tie.status, 'incomplete');
});

test('convention-only evidence is flagged on the check (Q7 gate input) and every planned spec validates', () => {
  const p = plan({ 'go.mod': 'module x' });
  assert.equal(p.status, 'ready');
  assert.equal(p.checks[0].spec.source, 'convention');
  assert.equal(p.checks[0].conventionOnly, true);
});

test('promotion: a valid promotion makes a convention declared; a changed command, manifest hash, project or expiry leaves it a convention with a named finding', () => {
  const files = { 'go.mod': 'module x' };
  const now = 1000;
  const good = { name: 'test', actor: 'user', reason: 'confirmed once', projectId: 'p1', commandText: 'go test -json ./...', manifestPath: 'go.mod', manifestSha256: 'h1', expiresAt: 5000 };
  const run = (over) => plan(files, { projectId: 'p1', manifestHashes: { 'go.mod': 'h1' }, now, promotions: [{ ...good, ...over }] });
  const p = run({});
  assert.equal(p.checks[0].spec.source, 'declared');
  assert.equal(p.checks[0].conventionOnly, false);
  assert.match(p.checks[0].spec.evidencePath, /^promotion:/);
  for (const [over, re] of [[{ commandText: 'go test ./...' }, /command text changed/], [{ manifestSha256: 'zz' }, /manifest changed/], [{ projectId: 'p2' }, /another project/], [{ expiresAt: 500 }, /expired/], [{ actor: '' }, /no actor/], [{ manifestPath: 'x/go.mod' }, /another manifest/]]) {
    const q = run(over);
    assert.equal(q.checks[0].spec.source, 'convention', JSON.stringify(over));
    assert.match(q.findings[0].message, re);
  }
  assert.equal(applyPromotion({ name: 'test', kind: 'declared' }, [good], {}).candidate.kind, 'declared', 'declared commands are untouched');
});

test('test-file discovery feeds the TAP parser per spec (R1 carry), relative to the spec cwd, skipping node_modules', () => {
  assert.deepEqual(discoverTestFiles(['a.test.js', 'test files/b.test.mjs', 'node_modules/x/c.test.js', 'src/d.js', 'pkg/e.test.js'], ''), ['a.test.js', 'pkg/e.test.js', 'test files/b.test.mjs']);
  assert.deepEqual(discoverTestFiles(['pkg/e.test.js', 'a.test.js'], 'pkg'), ['e.test.js']);
  const p = plan({ 'package.json': pj({ scripts: { test: 'node --test' } }) }, { morePaths: ['test files/a.test.js'] });
  assert.deepEqual(p.testFilesBySpec.test, ['test files/a.test.js']);
});

test('LIVE seam, plan to runner to parser: a real tree with an empty file under "test files/" is planned, run with the plan\'s test-file list, and reads inconclusive - and a wrong list does not bring the false pass back', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qplan-'));
  fs.mkdirSync(path.join(root, 'test files'));
  fs.writeFileSync(path.join(root, 'package.json'), pj({ type: 'module', scripts: { test: 'node --test' } }));
  fs.writeFileSync(path.join(root, 'test files', 'a.test.js'), "import test from 'node:test';\n");
  const paths = ['package.json', 'test files/a.test.js'];
  const p = buildTestPlan({ paths, files: { 'package.json': fs.readFileSync(path.join(root, 'package.json'), 'utf8') }, root });
  assert.equal(p.status, 'ready');
  const c = p.checks[0];
  const run = async (argv, o) => { const r = spawnSync(argv[0], argv.slice(1), { cwd: o.cwd, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME } }); return { exitCode: r.status, stdout: r.stdout, stderr: r.stderr }; };
  const good = await runCheck(c.spec, { run, testFiles: p.testFilesBySpec[c.spec.id] });
  assert.equal(good.result.state, 'inconclusive');
  assert.match(good.result.reason, /zero tests executed/);
  const wrong = await runCheck(c.spec, { run, testFiles: ['nowhere/x.test.js'] });
  assert.equal(wrong.result.state, 'inconclusive');
  assert.ok(wrong.result.findings.some((f) => f.kind === 'test-files-list-mismatch'));
});

test('a promotion aimed at an already declared command with different text is reported, not silently dropped', () => {
  const p = plan({ 'package.json': pj({ scripts: { test: 'node --test' } }) }, { projectId: 'p1', now: 1, promotions: [{ name: 'test', actor: 'u', reason: 'r', projectId: 'p1', commandText: 'something else', manifestPath: 'package.json', manifestSha256: 'h', expiresAt: 9 }] });
  assert.equal(p.checks[0].spec.source, 'declared');
  assert.ok(p.findings.some((f) => f.kind === 'promotion-ignored'));
});
