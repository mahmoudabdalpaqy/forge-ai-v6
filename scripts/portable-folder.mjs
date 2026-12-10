#!/usr/bin/env node
// scripts/portable-folder.mjs
// P9's desktop shell (ADR-P9-01): a portable folder the user copies anywhere and opens by double-clicking index.html. No
// installer, no service, no registry write, no admin rights, no script host. This script only copies the built `dist/` into a
// folder and writes two small text files next to it, so what the user gets is exactly the tree the browser tests already load.
//   node scripts/portable-folder.mjs [--out build/Forge-portable]
// Prints PORTABLE_ lines: where it went, how many files, how many bytes, and the two promises the folder keeps.
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const args = process.argv.slice(2);
const get = (k, d) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);
const SRC = path.resolve(ROOT, 'dist');
const OUT = path.resolve(ROOT, get('--out', path.join('build', 'Forge-portable')));

// The launcher. Two lines, nothing else: no PowerShell, no registry, no scheduled task, no elevation. `%~dp0` is the folder the
// file sits in, so the folder can be moved anywhere and still works. CRLF because Notepad and cmd.exe are what read it.
export const CMD = ['@echo off', 'start "" "%~dp0index.html"', ''].join('\r\n');

export const README = [
  'Forge - portable folder',
  '',
  'HOW TO RUN',
  '  1. Copy this whole folder anywhere you can write: your Documents, a USB stick, a network drive.',
  '     Any folder name works, including Arabic names and names with spaces.',
  '  2. Double-click index.html (or Forge.cmd, which opens the same file).',
  '  3. The app opens in your browser. Add one free provider key in Settings and start.',
  '',
  'WHAT IT NEEDS',
  '  A browser (Chrome or Edge). Nothing else. No installer, no administrator rights, no account on this PC.',
  '  A connection to the free provider you chose in Settings. No other network use.',
  '',
  'WHERE YOUR WORK IS KEPT',
  '  Inside your browser profile for this folder, not in this folder and not on any server.',
  '  Settings > your provider row shows whether a key is active. Clearing the browser data for this page removes the work.',
  '',
  'HOW TO UPDATE',
  '  Replace this folder with the newer one. Your work is in the browser profile and stays; the folder holds only the app.',
  '',
  'HOW TO REMOVE IT',
  '  Delete this folder. Nothing was installed and nothing was registered, so there is nothing else to uninstall.',
  '',
  'IF THE PAGE DOES NOT OPEN',
  '  Some managed PCs block opening a local file. If double-clicking does nothing, that is a policy on the PC, not the app:',
  '  ask whoever manages it, or run the folder from a personal computer.',
  '',
].join('\r\n');

function copyDir(from, to, seen = { files: 0, bytes: 0 }) {
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const src = path.join(from, entry.name);
    const dst = path.join(to, entry.name);
    if (entry.isDirectory()) { fs.mkdirSync(dst, { recursive: true }); copyDir(src, dst, seen); continue; }
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
    seen.files += 1;
    seen.bytes += fs.statSync(dst).size;
  }
  return seen;
}

const main = () => {
  if (!fs.existsSync(path.join(SRC, 'index.html'))) {
    console.log('PORTABLE: RED - dist/index.html is not there; run npm run build first');
    process.exit(1);
  }
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  const seen = copyDir(SRC, OUT);
  fs.writeFileSync(path.join(OUT, 'Forge.cmd'), CMD, 'utf8');
  fs.writeFileSync(path.join(OUT, 'README.txt'), README, 'utf8');
  console.log(`PORTABLE_OUT ${OUT}`);
  console.log(`PORTABLE_FILES ${seen.files + 2} (${seen.files} from dist, plus Forge.cmd and README.txt)`);
  console.log(`PORTABLE_BYTES ${seen.bytes + Buffer.byteLength(CMD) + Buffer.byteLength(README)}`);
  console.log('PORTABLE_NO_INSTALL no installer, no service, no registry write, no admin rights, no script host');
  console.log('PORTABLE_OPEN double-click index.html, or Forge.cmd which opens the same file');
};

if (import.meta.url === `file://${process.argv[1]}`) main();
