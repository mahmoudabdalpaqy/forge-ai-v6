// P0 build wrapper: vite build (toolchain/CSS proof) + copy the classic runtime
// assets into dist so dist is a runnable static app. Additive only: no V5 source
// file is modified. Two asset classes are copied:
//   1) every LOCAL asset index.html references (49 refs: 48 classic scripts + style.css)
//   2) runtime-loaded local deps the scripts name as strings (e.g. vendor/jszip-*.min.js)
import { runBin } from './cli.mjs';
import { readFileSync, copyFileSync, mkdirSync, existsSync, lstatSync, realpathSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';

runBin('node_modules/vite/bin/vite.js', ['build']);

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
// runtime-loaded local deps named INSIDE a script the page loads: the persistence bundle carries the lazy SQLite loader,
// which fetches vendor/sqlite/*.js by path at the first save, so since 2026-12-10 no <script src> names those files and the
// page-only collection above missed them. The scan is the same one check-dist.mjs runs on dist, so the build copies exactly
// what the check looks for.
for (const r of [...refs]) {
  if (!r.endsWith('.js') || !existsSync(r)) continue;
  for (const m of readFileSync(r, 'utf8').matchAll(/["'](\.?\/?(?:vendor|assets|lib)\/[^"']+\.(?:js|css|wasm|json))["']/g))
    refs.add(m[1].replace(/^\.\//, '').replace(/^\//, ''));
}

// vite marks the emitted stylesheet with crossorigin; under file:// that blocks the
// stylesheet (CORS), so strip it for the static artifact.
const idxPath = path.join(dist, 'index.html');
let idx = readFileSync(idxPath, 'utf8');
if (idx.includes('crossorigin')) { idx = idx.replace(/\s+crossorigin(?=[\s>])/g, ''); writeFileSync(idxPath, idx); console.log('build-app: stripped crossorigin from dist/index.html (file:// stylesheet load)'); }

// known runtime local deps (loaded by a script string, not named in index.html)
for (const known of ['vendor/jszip-3.10.1.min.js']) refs.add(known);

const root = realpathSync(process.cwd());
const distRoot = path.resolve(dist);
let copied = 0;
for (const r of refs) {
  if (!existsSync(r)) { console.log(`note: local ref not on disk, skipped (see RUNTIME-DEPS.md): ${r}`); continue; }
  // containment: source must resolve INSIDE the repo, destination INSIDE dist
  const srcReal = realpathSync(r);
  if (!(srcReal === root || srcReal.startsWith(root + path.sep))) { console.log(`build-app: refused source outside repo: ${r}`); process.exitCode = 1; continue; }
  if (lstatSync(r).isSymbolicLink()) { console.log(`build-app: refused symlinked source: ${r}`); process.exitCode = 1; continue; }
  const dst = path.resolve(distRoot, r);
  if (!dst.startsWith(distRoot + path.sep)) { console.log(`build-app: refused destination outside dist: ${r}`); process.exitCode = 1; continue; }
  mkdirSync(path.dirname(dst), { recursive: true });
  copyFileSync(r, dst);
  copied++;
}
if (process.exitCode) { console.error('build-app: FAIL (unsafe refs refused above)'); process.exit(process.exitCode); }
console.log(`build-app: copied ${copied} runtime asset(s) into dist`);

// Cache busting: every local script tag gets ?v=<first 8 hex of the file's sha256>, read from the copy that is in dist. A host
// that caches by URL then cannot serve the previous bundle after a change, and because the value comes from the content, two
// builds of the same sources produce the same page. Remote tags and data: URLs are left alone.
let html = readFileSync(idxPath, 'utf8');
let stamped = 0;
html = html.replace(/<script\b[^>]*\bsrc\s*=\s*["']([^"']+)["'][^>]*>/g, (tag, src) => {
  if (/^(https?:)?\/\//.test(src) || src.startsWith('data:')) return tag;
  const rel = src.replace(/^\.\//, '').split('?')[0];
  const onDisk = path.join(dist, rel);
  if (!existsSync(onDisk)) return tag;
  const h = createHash('sha256').update(readFileSync(onDisk)).digest('hex').slice(0, 8);
  stamped++;
  return tag.replace(src, rel + '?v=' + h);
});
writeFileSync(idxPath, html);
console.log('build-app: fingerprinted ' + stamped + ' local script tag(s) in dist/index.html');
