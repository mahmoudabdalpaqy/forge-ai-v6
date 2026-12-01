// P2: manifest-based detection. Every conclusion must carry evidence, so a wrong
// guess is inspectable rather than plausible.
import test from 'node:test';
import assert from 'node:assert/strict';
import { detectProject } from '../../packages/project-intelligence/detect.js';
import { ERROR_CODES } from '../../packages/contracts/index.js';

const pkg = (obj) => JSON.stringify(obj, null, 2);

test('detects a JS/TS project with react, vite and its commands', () => {
  const result = detectProject({
    'package.json': pkg({
      packageManager: 'npm@10.0.0',
      dependencies: { react: '^19.0.0', 'react-dom': '^19.0.0' },
      devDependencies: { vite: '^8.0.0', typescript: '^7.0.0', vitest: '^3.0.0' },
      scripts: { build: 'vite build', test: 'vitest run', lint: 'eslint .', dev: 'vite' },
    }),
    'tsconfig.json': '{}',
    'src/a.tsx': 'export const A = () => null;',
    'package-lock.json': '{}',
  });
  const langs = result.languages.map((l) => l.name);
  assert.ok(langs.includes('typescript'));
  assert.ok(langs.includes('javascript'));
  const fws = result.frameworks.map((f) => f.name);
  for (const expected of ['react', 'vite', 'vitest', 'typescript']) assert.ok(fws.includes(expected), `missing framework ${expected}`);
  assert.equal(result.toolchain.commands.build.command, 'vite build');
  assert.equal(result.toolchain.commands.test.command, 'vitest run');
  assert.deepEqual(result.toolchain.packageManagers, ['npm']);
  for (const fw of result.frameworks) assert.ok(fw.evidence.length > 0, `${fw.name} has no evidence`);
});

test('detects python with django and pytest from requirements.txt', () => {
  const result = detectProject({
    'requirements.txt': 'django==5.0\nrequests>=2.31\npytest==8.0\n',
    'app/main.py': 'import django\n',
  });
  const names = result.frameworks.map((f) => f.name);
  assert.ok(names.includes('django'));
  assert.ok(names.includes('pytest'));
  assert.equal(result.languages[0].name, 'python');
  assert.equal(result.toolchain.commands.test.command, 'pytest');
  assert.equal(result.toolchain.commands.test.source, 'requirements.txt:convention');
});

test('detects a dotnet project and its build/test commands', () => {
  const result = detectProject({
    'App/App.csproj': '<Project><ItemGroup><PackageReference Include="xunit" Version="2.6.0"/></ItemGroup></Project>',
    'App/Program.cs': 'class Program {}',
  });
  assert.equal(result.languages[0].name, 'csharp');
  assert.ok(result.frameworks.some((f) => f.name === 'xunit'));
  assert.equal(result.toolchain.commands.build.command, 'dotnet build');
  assert.equal(result.toolchain.commands.test.command, 'dotnet test');
});

test('an invalid manifest is reported, not guessed around', () => {
  const result = detectProject({ 'package.json': '{ not json', 'a.js': 'x' });
  assert.ok(result.evidence.includes('package.json:invalid-json'));
  assert.equal(result.frameworks.length, 0);
  assert.equal(result.languages[0].name, 'javascript');
});

test('detection refuses a non-object input', () => {
  assert.throws(() => detectProject(null), (e) => e.code === ERROR_CODES.CONTRACT_INVALID);
});
