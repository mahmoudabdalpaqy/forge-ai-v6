// P0 local CI: syntax, lint, unit tests, build, artifact check — sequential,
// exit-code honest. No network beyond npm ci. Cross-platform: npm is invoked as
// `node npm-cli.js` (see scripts/cli.mjs), never through a .cmd or a shell.
import { runNpm } from './cli.mjs';
const steps = [
  ['clean-install', ['ci', '--no-audit', '--no-fund']],
  ['check:syntax', ['run', 'check:syntax']],
  ['lint',         ['run', 'lint']],
  ['unit-tests',   ['test']],
  ['build',        ['run', 'build']],
  ['check:dist',   ['run', 'check:dist']],
  ['check:v5',     ['run', 'check:v5']],
];
for (const [name, args] of steps) {
  const t0 = Date.now();
  try {
    runNpm(args);
    console.log(`CI ${name}: PASS (${Date.now()-t0}ms)`);
    if (name === 'build') console.log('CI note: build = vite toolchain proof + classic scripts + style.css + runtime local deps copied into dist; check:dist gates completeness.');
  } catch (e) {
    console.error(`CI ${name}: FAIL (exit ${e.status === undefined ? 'no-process' : e.status})`);
    process.exit(1);
  }
}
console.log('CI: all steps passed');
