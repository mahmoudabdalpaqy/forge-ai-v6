// Cross-platform clean (replaces "rm -rf dist server.js" which broke on Windows).
import { rmSync, existsSync } from 'node:fs';
for (const p of ['dist', 'server.js']) {
  if (existsSync(p)) { rmSync(p, { recursive: true, force: true }); console.log('removed', p); }
}
console.log('clean done');
