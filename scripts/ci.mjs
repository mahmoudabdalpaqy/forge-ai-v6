// P0 local CI: syntax, lint, unit tests, build — sequential, exit-code honest. No network beyond npm ci.
import { execFileSync } from 'node:child_process';
const steps = [
  ['clean-install', ['npm', ['ci', '--no-audit', '--no-fund']]],
  ['check:syntax', ['npm', ['run', 'check:syntax']]],
  ['lint',         ['npm', ['run', 'lint']]],
  ['unit-tests',   ['npm', ['test']]],
  ['build',        ['npm', ['run', 'build']]],
];
for (const [name, [cmd, args]] of steps) {
  const t0 = Date.now();
  try { execFileSync(cmd, args, { stdio: 'inherit' }); console.log(`CI ${name}: PASS (${Date.now()-t0}ms)`);
  if (name === 'build') console.log('CI note: build proves the toolchain runs; current dist output is index.html + CSS only, NOT a runnable app artifact.'); }
  catch (e) { console.error(`CI ${name}: FAIL (exit ${e.status})`); process.exit(1); }
}
console.log('CI: all steps passed');
