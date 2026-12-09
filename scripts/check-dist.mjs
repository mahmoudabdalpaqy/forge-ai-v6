// Acceptance check for the packaged artifact (P0). Fails when:
//  a) dist/index.html references a local asset that is missing from dist
//  b) dist/index.html references an ABSOLUTE path ("/assets/..."), which breaks under file://
//  c) a dist script names a local runtime dep (vendor/... etc.) that is missing from dist
// This is a STATIC presence check, not a browser execution proof (see DIST-COMPLETENESS.md).
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';

const dist = 'dist';
const html = readFileSync(path.join(dist, 'index.html'), 'utf8');
const refs = new Set();
const re = /(?:src|href)\s*=\s*["']([^"']+)["']/g;
let m;
while ((m = re.exec(html))) {
  const u = m[1];
  if (/^(https?:)?\/\//.test(u) || u.startsWith('data:') || u.startsWith('#')) continue;
  if (u.startsWith('/')) { console.error(`ABSOLUTE ref in dist/index.html (breaks file://): ${u}`); process.exitCode = 1; continue; }
  // The build stamps local script tags with ?v=<content hash>; the file on disk is named without it.
  refs.add(u.replace(/^\.\//, '').split('?')[0]);
}
const missing = [...refs].filter(r => !existsSync(path.join(dist, r)));
const runtimeRefs = new Set();
for (const r of refs) {
  const p = path.join(dist, r);
  if (!r.endsWith('.js') || !existsSync(p)) continue;
  for (const mm of readFileSync(p, 'utf8').matchAll(/["'](\.?\/?(?:vendor|assets|lib)\/[^"']+\.(?:js|css|wasm|json))["']/g))
    runtimeRefs.add(mm[1].replace(/^\.\//, '').replace(/^\//, ''));
}
const missingRuntime = [...runtimeRefs].filter(r => !existsSync(path.join(dist, r)));
const KNOWN_EXCLUDED = ['vendor/monaco/vs/loader.js'];
const excludedPresent = KNOWN_EXCLUDED.filter(k => existsSync(path.join(dist, k)));
console.log(`dist check: ${refs.size} html refs (${refs.size - missing.length} present, ${missing.length} missing); ${runtimeRefs.size} collected runtime local deps (${missingRuntime.length} missing)`);
console.log(`dist check: known-excluded optional components: ${KNOWN_EXCLUDED.join(', ') || 'none'} (${excludedPresent.length ? 'present' : 'absent by design - Monaco editor falls back to textarea'})`);
if (missing.length) { console.error('MISSING from dist:'); missing.slice(0, 10).forEach(f => console.error('  ' + f)); }
if (missingRuntime.length) { console.error('MISSING runtime local deps from dist:'); missingRuntime.slice(0, 10).forEach(f => console.error('  ' + f)); }
if (missing.length || missingRuntime.length) { console.error('dist check FAIL'); process.exit(1); }
console.log('dist check PASS: every local asset (html refs + runtime local deps) is present and paths are relative');
