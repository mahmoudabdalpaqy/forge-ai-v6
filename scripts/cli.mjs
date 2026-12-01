// Cross-platform process launching for the P0 scripts.
// Windows: npm/npx are .cmd launchers that Node cannot spawn with shell:false
// (same limitation helper/forge-helper.cjs documents). We never use a shell:
// npm is run as `node <npm-cli.js>` and every JS bin is run as `node <bin>`.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

export const NODE = process.execPath;

function firstExisting(list) { return list.find(p => p && existsSync(p)) || null; }

export function npmCliPath() {
  return firstExisting([
    process.env.npm_execpath,
    path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    path.join(path.dirname(process.execPath), '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    '/usr/lib/node_modules/npm/bin/npm-cli.js',
    '/usr/local/lib/node_modules/npm/bin/npm-cli.js',
  ]);
}

export function runNpm(args, opts = {}) {
  const cli = npmCliPath();
  if (!cli) throw new Error('npm CLI not found (npm_execpath unset and no npm-cli.js next to node)');
  return execFileSync(NODE, [cli, ...args], { stdio: 'inherit', ...opts });
}

// Run a project-local JS bin through node (no npx, no shell, no .cmd).
export function runBin(relPath, args, opts = {}) {
  const p = path.join(...relPath.split('/'));
  if (!existsSync(p)) throw new Error(`bin not found: ${p} (run npm ci first)`);
  return execFileSync(NODE, [p, ...args], { stdio: 'inherit', ...opts });
}
