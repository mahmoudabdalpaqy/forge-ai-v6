// P8 slice 2: the mutation table for the failed-flush surface. The probe is `tests/browser/flush-failed-380.playwright.mjs`:
// a real NotAllowedError on a chunk write, through the app's own handle, and the banner has to appear - and clear again when a
// later flush succeeds. A mutation that removes either notification has to turn it red, or the probe is proving the markup.
//
// Rows that no longer match the source are STALE, not deleted, and the table refuses to run on a red baseline.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
const INDEX = path.join(ROOT, 'packages/persistence/index.js');
const PROBE = 'tests/browser/flush-failed-380.playwright.mjs';
const CAP_PROBE = 'tests/browser/quota-cap-380.playwright.mjs';
const CHAIN_PROBE = 'tests/browser/flush-chain-380.playwright.mjs';

const orig = fs.readFileSync(INDEX, 'utf8');
const restore = () => fs.writeFileSync(INDEX, orig);
process.on('exit', restore);
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => { restore(); process.exit(130); });

// This probe runs the APP, which loads dist - not the source. So every mutation has to be rebuilt into dist before the probe runs,
// or the browser is testing the previous build and every row survives. That is the same hazard as `npm run build` not rebuilding
// the core bundle, one layer out: the first version of this table reported 0/2 killed for exactly that reason.
function build() {
  execFileSync(process.execPath, ['scripts/build-v6-core.mjs'], { cwd: ROOT, stdio: 'pipe', timeout: 120000 });
  execFileSync('npm', ['run', 'build'], { cwd: ROOT, stdio: 'pipe', timeout: 300000, shell: process.platform === 'win32' });
}

function probe(which = PROBE) {
  try {
    execFileSync(process.execPath, [which], { cwd: ROOT, stdio: 'pipe', timeout: 180000 });
    return 0;
  } catch (e) { return e.status === 2 ? 2 : 1; }
}

const M = [
  ['the layer never tells anyone the flush failed, so a failed write is silent', INDEX,
    '      notifyFailure(failure);',
    '      // MUTATION: nobody is told'],
  ['a successful flush leaves the banner up, so the user is told work is lost when it is not', INDEX,
    '      notifyFailure(null);',
    '      // MUTATION: the recovery is not announced'],
  ['a flush requested during another joins it instead of running after it, so a write made during the flush is lost silently', INDEX,
    '    const previous = flushing ? flushing.catch(() => {}) : Promise.resolve();',
    '    const previous = flushing ? Promise.resolve() : Promise.resolve(); if (flushing) return flushing; // MUTATION: joins', CHAIN_PROBE],
  ['the failed state never retries, so the banner stays up and writes stay refused until someone calls flush by hand', INDEX,
    '      armRetry();',
    '      // MUTATION: no retry'],
];

const baseline = probe();
if (baseline !== 0) {
  console.error(`REFUSED: the baseline probe is not green (exit ${baseline}); a red baseline makes every row look killed.`);
  process.exit(2);
}

const rows = [];
let killed = 0;
for (const [desc, file, from, to, which] of M) {
  const text = fs.readFileSync(file, 'utf8');
  if (!text.includes(from)) { rows.push([desc, 'STALE']); continue; }
  fs.writeFileSync(file, text.replace(from, to));
  build();
  const status = probe(which || PROBE);
  restore();
  build();
  const verdict = status === 2 ? 'PENDING' : status === 0 ? 'SURVIVED' : 'killed';
  if (verdict === 'killed') killed += 1;
  rows.push([desc, verdict]);
}

for (const [desc, verdict] of rows) console.log(`${verdict.padEnd(9)} ${desc}`);
const stale = rows.filter((r) => r[1] === 'STALE').length;
const survived = rows.filter((r) => r[1] === 'SURVIVED').length;
console.log(`FLUSH_SURFACE_MUTATIONS: ${killed}/${M.length} killed${stale ? `, ${stale} STALE` : ''}${survived ? `, ${survived} SURVIVED` : ''}`);
process.exit(survived || stale ? 1 : 0);
