// Acceptance check for the packaged artifact (P0): every LOCAL asset that
// dist/index.html references must exist in dist. Classic <script src> tags are
// not bundled by vite, so this is what catches an incomplete dist.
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
  refs.add(u.replace(/^\.\//, ''));
}
const missing = [...refs].filter(r => !existsSync(path.join(dist, r)));
console.log(`dist check: ${refs.size} local refs, ${refs.size - missing.length} present, ${missing.length} missing`);
if (missing.length) {
  console.error('MISSING from dist (artifact not runnable):');
  missing.slice(0, 10).forEach(f => console.error('  ' + f));
  if (missing.length > 10) console.error(`  ... and ${missing.length - 10} more`);
  process.exit(1);
}
console.log('dist check PASS: every local asset referenced by dist/index.html is present');
