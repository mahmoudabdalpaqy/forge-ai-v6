// P0 build wrapper: vite build (toolchain/CSS proof) + copy the classic runtime
// assets into dist so dist is a runnable static app. Additive only: no V5 source
// file is modified. Two asset classes are copied:
//   1) every LOCAL asset index.html references (49 refs: 48 classic scripts + style.css)
//   2) runtime-loaded local deps the scripts name as strings (e.g. vendor/jszip-*.min.js)
import { execFileSync } from 'node:child_process';
import { readFileSync, copyFileSync, mkdirSync, existsSync } from 'node:fs';
import path from 'node:path';

execFileSync('npx', ['vite', 'build'], { stdio: 'inherit' });

const dist = 'dist';
const refs = new Set();
function collect(text) {
  const re = /(?:src|href)\s*=\s*["']([^"']+)["']/g;
  let m;
  while ((m = re.exec(text))) {
    const u = m[1];
    if (/^(https?:)?\/\//.test(u) || u.startsWith('data:') || u.startsWith('#')) continue;
    refs.add(u.replace(/^\.\//, '').replace(/^\//, ''));
  }
}
collect(readFileSync('index.html', 'utf8'));
// runtime-loaded local deps: quoted 'vendor/...' style paths inside the scripts
for (const f of readFileSync('scripts/script-files.txt', 'utf8').split('\n').filter(Boolean)) {
  if (!existsSync(f)) continue;
  const s = readFileSync(f, 'utf8');
  for (const m of s.matchAll(/["'](\.?\/?(?:vendor|assets|lib)\/[^"']+\.(?:js|css|wasm|json))["']/g)) refs.add(m[1].replace(/^\.\//, '').replace(/^\//, ''));
}
// vite marks the emitted stylesheet with crossorigin; under file:// that blocks the
// stylesheet (CORS), so strip it for the static artifact.
const idxPath = path.join(dist, 'index.html');
let idx = readFileSync(idxPath, 'utf8');
if (idx.includes('crossorigin')) { idx = idx.replace(/\s+crossorigin(?=[\s>])/g, ''); (await import('node:fs')).writeFileSync(idxPath, idx); console.log('build-app: stripped crossorigin from dist/index.html (file:// stylesheet load)'); }
let copied = 0;
for (const r of refs) {
  if (!existsSync(r)) { console.log(`note: local ref not on disk, skipped (see RUNTIME-DEPS.md): ${r}`); continue; }
  const dst = path.join(dist, r);
  mkdirSync(path.dirname(dst), { recursive: true });
  copyFileSync(r, dst);
  copied++;
}
console.log(`build-app: copied ${copied} runtime asset(s) into dist`);
