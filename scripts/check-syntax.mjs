import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const files = [
  'core/forge-bus.js',
  'core/forge-storage.js',
  'core/forge-state.js',
  'app.js',
  'visuals.js',
  'app2.js',
  'app3.js',
  'app4.js',
  'app5.js',
  'app6.js',
  'app7.js',
  'app8.js',
  'app9.js',
  'app10.js',
  'app11.js',
  'app12.js',
  'app13.js',
  'editor/editor-state.js',
  'editor/diagnostics.js',
  'editor/monaco-adapter.js',
  'editor/ide-shell.js',
  'brain/brain-contract.js',
  'brain/permission-guard.js',
  'brain/brain-memory.js',
  'brain/model-gateway.js',
  'brain/brain-registry.js',
  'brain/capability-system.js',
  'brain/brain-manager.js',
  'brain/reference-brains.js',
  'brain/brain-workflow.js',
  'brain/brains-ui.js',
  'brain/brain-factory.js',
  'brain/factory-ui.js',
  'brain/skill-registry.js',
  'brain/skills-ui.js',
  'scripts/check-syntax.mjs',
  'scripts/validate-local-models.mjs',
  'tests/helpers/fixtures.js',
  'tests/security/click-test.test.js',
  'tests/security/api-keys.test.js',
  'tests/security/gate-check.test.js',
  'tests/security/preview-messaging.test.js',
  'tests/security/xss.test.js',
  'tests/architecture/modules.test.js',
  'tests/editor/ide.test.js',
  'tests/brain/contract-registry.test.js',
  'tests/brain/lifecycle-capabilities.test.js',
  'tests/brain/security-memory.test.js',
  'tests/brain/model-gateway-integration.test.js',
  'tests/brain/phase4-reference-isolation.test.js',
  'tests/brain/phase4-concurrency-models.test.js',
  'tests/brain/phase4-workflow-ui.test.js',
  'tests/brain/phase5-factory-creation-security.test.js',
  'tests/brain/phase5-versioning-import-conflicts.test.js',
  'tests/brain/phase5-factory-ui.test.js',
  'tests/browser/brains-ui.playwright.mjs',
  'tests/compatibility.test.js',
];

// Every script that index.html loads must also be syntax-checked. The list above was missing 13 of them
// (core/forge-engine.js, forge-hardening, forge-tools, forge-agent, forge-helper-client, forge-roles,
// tools/*.js, app14.js, app15.js, app16.js), so a typo there would have passed this check.
const indexPath = path.join(root, 'index.html');
if (fs.existsSync(indexPath)) {
  const html = fs.readFileSync(indexPath, 'utf8');
  for (const m of html.matchAll(/<script[^>]*\ssrc="([^"]+\.js)"/g)) if (!/^https?:/.test(m[1]) && !files.includes(m[1])) files.push(m[1]);
}
for (const extra of ['helper/forge-helper.cjs', 'tests/helper/helper.test.js', 'tests/helper/helper-fixes.test.js', 'tests/helper/helper-safety.test.js']) if (!files.includes(extra)) files.push(extra);

// Auto-discover new V6 code so a new module cannot sit outside the syntax gate:
// every .js/.mjs/.cjs under packages/, scripts/ and tests/ (excluding vendored/generated dirs).
function walkDir(dir) {
  const out = [];
  if (!fs.existsSync(path.join(root, dir))) return out;
  for (const ent of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const rel = dir + '/' + ent.name;
    if (ent.isDirectory()) { if (!['node_modules', 'dist', 'vendor', '.git'].includes(ent.name)) out.push(...walkDir(rel)); }
    else if (/\.(js|mjs|cjs)$/.test(ent.name)) out.push(rel);
  }
  return out;
}
for (const d of ['packages', 'scripts', 'tests']) for (const f of walkDir(d)) if (!files.includes(f)) files.push(f);

let failed = 0;
for (const rel of files) {
  const full = path.join(root, rel);
  if (!fs.existsSync(full)) {
    console.error(`MISSING: ${rel}`);
    failed++;
    continue;
  }
  try {
    execFileSync(process.execPath, ['--check', full], { stdio: 'pipe' });
    console.log(`OK: ${rel}`);
  } catch (err) {
    console.error(`SYNTAX ERROR in ${rel}:`);
    console.error(err.stderr?.toString() || err.message);
    failed++;
  }
}

if (failed > 0) {
  console.error(`\nSyntax check failed: ${failed} file(s) had errors.`);
  process.exit(1);
}
console.log(`\nAll ${files.length} JavaScript files passed node --check.`);
