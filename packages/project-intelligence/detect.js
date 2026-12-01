// @ts-check
// Forge V6 project intelligence - language / framework / toolchain detection (P2).
//
// Spec P2: "determine language/framework/toolchain from manifests". Detection is
// deterministic and evidence-based: every conclusion carries the file and the
// token that produced it, so a wrong guess is visible instead of plausible.
// Pure module: takes a map of path -> text, reads nothing itself.
import { ERROR_CODES, ForgeError } from '../contracts/index.js';
import { basenameOf } from './discovery.js';

/** @typedef {{ name: string, confidence: number, evidence: string[] }} Detected */

const JS_FRAMEWORKS = Object.freeze({
  react: 'react', 'react-dom': 'react', vue: 'vue', svelte: 'svelte', '@angular/core': 'angular',
  next: 'next', nuxt: 'nuxt', express: 'express', fastify: 'fastify', koa: 'koa', hono: 'hono',
  vite: 'vite', webpack: 'webpack', rollup: 'rollup', esbuild: 'esbuild', jest: 'jest', vitest: 'vitest',
  mocha: 'mocha', playwright: 'playwright', '@playwright/test': 'playwright', electron: 'electron',
  tailwindcss: 'tailwindcss', typescript: 'typescript', eslint: 'eslint', prettier: 'prettier',
});

const PY_FRAMEWORKS = Object.freeze({
  django: 'django', flask: 'flask', fastapi: 'fastapi', pytest: 'pytest', numpy: 'numpy', pandas: 'pandas',
  sqlalchemy: 'sqlalchemy', pydantic: 'pydantic', requests: 'requests', tensorflow: 'tensorflow', torch: 'torch',
});

const LANGUAGE_BY_EXT = Object.freeze({
  '.js': 'javascript', '.mjs': 'javascript', '.cjs': 'javascript', '.jsx': 'javascript',
  '.ts': 'typescript', '.tsx': 'typescript', '.py': 'python', '.cs': 'csharp', '.cpp': 'cpp', '.cc': 'cpp',
  '.c': 'c', '.h': 'c', '.hpp': 'cpp', '.go': 'go', '.rs': 'rust', '.rb': 'ruby', '.php': 'php',
  '.java': 'java', '.kt': 'kotlin', '.swift': 'swift', '.sh': 'shell', '.ps1': 'powershell',
  '.html': 'html', '.css': 'css', '.scss': 'css', '.md': 'markdown', '.json': 'json', '.yml': 'yaml', '.yaml': 'yaml',
});

/**
 * @param {Record<string, string>} files path -> text (only the files the caller chose to read)
 * @returns {{ languages: Detected[], frameworks: Detected[], toolchain: Record<string, any>, evidence: string[] }}
 */
export function detectProject(files) {
  if (!files || typeof files !== 'object') {
    throw new ForgeError(ERROR_CODES.CONTRACT_INVALID, 'detectProject: a map of path -> text is required', {});
  }
  /** @type {Record<string, { count: number, evidence: Set<string> }>} */
  const langs = {};
  /** @type {Record<string, { count: number, evidence: Set<string> }>} */
  const frameworks = {};
  /** @type {string[]} */
  const evidence = [];
  /** @type {Record<string, any>} */
  const toolchain = { packageManagers: [], commands: {}, manifests: [] };

  const addLang = (name, source) => {
    langs[name] = langs[name] || { count: 0, evidence: new Set() };
    langs[name].count += 1;
    langs[name].evidence.add(source);
  };
  const addFramework = (name, source) => {
    frameworks[name] = frameworks[name] || { count: 0, evidence: new Set() };
    frameworks[name].count += 1;
    frameworks[name].evidence.add(source);
  };
  const addCommand = (name, command, source) => {
    toolchain.commands[name] = { command, source };
  };

  for (const [filePath, text] of Object.entries(files)) {
    const base = basenameOf(filePath);
    const ext = base.includes('.') ? `.${base.split('.').pop().toLowerCase()}` : '';
    const language = LANGUAGE_BY_EXT[ext];
    if (language) addLang(language, `${filePath}:extension`);

    if (base === 'package.json') {
      toolchain.manifests.push(filePath);
      let pkg;
      try { pkg = JSON.parse(text); } catch { evidence.push(`${filePath}:invalid-json`); continue; }
      addLang('javascript', `${filePath}:manifest`);
      if (pkg.typescript || (pkg.devDependencies && pkg.devDependencies.typescript)) addLang('typescript', `${filePath}:typescript-dep`);
      const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
      for (const dep of Object.keys(deps)) {
        const fw = JS_FRAMEWORKS[dep];
        if (fw) addFramework(fw, `${filePath}:${dep}`);
      }
      if (typeof pkg.packageManager === 'string') toolchain.packageManagers.push(pkg.packageManager.split('@')[0]);
      const scripts = pkg.scripts || {};
      for (const [name, cmd] of Object.entries(scripts)) {
        if (['build', 'test', 'lint', 'dev', 'start', 'typecheck'].includes(name)) addCommand(name, String(cmd), `${filePath}:scripts.${name}`);
      }
    }

    if (base === 'tsconfig.json') { toolchain.manifests.push(filePath); addLang('typescript', `${filePath}:manifest`); }
    if (base === 'requirements.txt') {
      toolchain.manifests.push(filePath);
      addLang('python', `${filePath}:manifest`);
      for (const line of text.split('\n')) {
        const name = line.trim().split(/[=<>!\[ ]/)[0].toLowerCase();
        if (PY_FRAMEWORKS[name]) addFramework(PY_FRAMEWORKS[name], `${filePath}:${name}`);
      }
      addCommand('test', 'pytest', `${filePath}:convention`);
    }
    if (base === 'pyproject.toml' || base === 'setup.py' || base === 'Pipfile') {
      toolchain.manifests.push(filePath);
      addLang('python', `${filePath}:manifest`);
      for (const [dep, fw] of Object.entries(PY_FRAMEWORKS)) {
        if (new RegExp(`(^|[^a-z])${dep}([^a-z]|$)`, 'i').test(text)) addFramework(fw, `${filePath}:${dep}`);
      }
    }
    if (base.endsWith('.csproj') || base.endsWith('.sln')) {
      toolchain.manifests.push(filePath);
      addLang('csharp', `${filePath}:manifest`);
      if (/xunit/i.test(text)) addFramework('xunit', `${filePath}:xunit`);
      if (/nunit/i.test(text)) addFramework('nunit', `${filePath}:nunit`);
      addCommand('build', 'dotnet build', `${filePath}:convention`);
      addCommand('test', 'dotnet test', `${filePath}:convention`);
    }
    if (base === 'CMakeLists.txt') {
      toolchain.manifests.push(filePath);
      addLang('cpp', `${filePath}:manifest`);
      addCommand('build', 'cmake --build build', `${filePath}:convention`);
    }
    if (base === 'Makefile') { toolchain.manifests.push(filePath); addCommand('build', 'make', `${filePath}:convention`); }
    if (base === 'go.mod') { toolchain.manifests.push(filePath); addLang('go', `${filePath}:manifest`); addCommand('test', 'go test ./...', `${filePath}:convention`); }
    if (base === 'Cargo.toml') { toolchain.manifests.push(filePath); addLang('rust', `${filePath}:manifest`); addCommand('test', 'cargo test', `${filePath}:convention`); }
    if (base === 'Gemfile') { toolchain.manifests.push(filePath); addLang('ruby', `${filePath}:manifest`); }
    if (base === 'composer.json') { toolchain.manifests.push(filePath); addLang('php', `${filePath}:manifest`); }
    if (base === 'pom.xml') { toolchain.manifests.push(filePath); addLang('java', `${filePath}:manifest`); addCommand('build', 'mvn -q package', `${filePath}:convention`); }
    if (base === 'build.gradle' || base === 'build.gradle.kts') { toolchain.manifests.push(filePath); addLang('java', `${filePath}:manifest`); }
    if (base === 'Dockerfile' || base === 'docker-compose.yml' || base === 'compose.yaml') { toolchain.manifests.push(filePath); addFramework('docker', `${filePath}:file`); }
  }

  const lockfiles = Object.keys(files).filter((p) => ['package-lock.json', 'yarn.lock', 'pnpm-lock.yaml'].includes(basenameOf(p)));
  for (const lock of lockfiles) {
    if (lock.endsWith('yarn.lock')) toolchain.packageManagers.push('yarn');
    else if (lock.endsWith('pnpm-lock.yaml')) toolchain.packageManagers.push('pnpm');
    else toolchain.packageManagers.push('npm');
  }
  toolchain.packageManagers = [...new Set(toolchain.packageManagers)];

  const total = Object.values(langs).reduce((n, l) => n + l.count, 0) || 1;
  const toList = (record) => Object.entries(record)
    .map(([name, v]) => ({ name, confidence: Number((v.count / total).toFixed(3)), evidence: [...v.evidence].sort() }))
    .sort((a, b) => b.confidence - a.confidence || a.name.localeCompare(b.name));

  return { languages: toList(langs), frameworks: toList(frameworks), toolchain, evidence: evidence.sort() };
}
