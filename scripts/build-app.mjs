// P0 build wrapper: vite build (toolchain/CSS proof) + copy the classic
// runtime assets index.html references into dist, so dist is a runnable
// static app. Additive only: no V5 source file is modified.
import { execFileSync } from 'node:child_process';
import { readFileSync, copyFileSync, mkdirSync, existsSync } from 'node:fs';
import path from 'node:path';

execFileSync('npx', ['vite', 'build'], { stdio: 'inherit' });

const dist = 'dist';
const html = readFileSync('index.html', 'utf8');
const refs = new Set();
const re = /(?:src|href)\s*=\s*["']([^"']+)["']/g;
let m;
while ((m = re.exec(html))) {
  const u = m[1];
  if (/^(https?:)?\/\//.test(u) || u.startsWith('data:') || u.startsWith('#')) continue;
  refs.add(u.replace(/^\.\//, ''));
}
let copied = 0;
for (const r of refs) {
  const src = r;
  if (!existsSync(src)) { console.log(`note: reference not on disk, skipped: ${r}`); continue; }
  const dst = path.join(dist, r);
  mkdirSync(path.dirname(dst), { recursive: true });
  copyFileSync(src, dst);
  copied++;
}
console.log(`build-app: copied ${copied} runtime asset(s) into dist (classic scripts are not bundled by vite)`);
