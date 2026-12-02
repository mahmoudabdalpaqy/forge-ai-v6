// P8 slice 2: the mutation table for the chunked write. The probe is `tests/persistence/storage-quota.test.js`, which counts
// puts against a fake store - so a mutation has to change a count or a name to be killed, not just make the code uglier.
//
// Rows that no longer match the source are STALE, not deleted, and the table refuses to run on a red baseline.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
const INDEX = path.join(ROOT, 'packages/persistence/index.js');
const PROBE = 'tests/persistence/storage-quota.test.js';

const orig = fs.readFileSync(INDEX, 'utf8');
const restore = () => fs.writeFileSync(INDEX, orig);
process.on('exit', restore);
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => { restore(); process.exit(130); });

function probe() {
  try {
    execFileSync(process.execPath, ['--test', PROBE], { cwd: ROOT, stdio: 'pipe', timeout: 120000 });
    return 0;
  } catch (e) { return e.status === 2 ? 2 : 1; }
}

const M = [
  ['every chunk is written even when the store already holds it, so a flush costs the whole image', INDEX,
    "      if (exists) continue;",
    "      if (exists && false) continue; // MUTATION: dedupe removed"],
  ['compaction ignores the previous manifest, so a read that started before the flip loses its chunks', INDEX,
    "    const manifestKeys = allKeys.filter((k) => String(k).endsWith(':manifest') || String(k).endsWith(':manifest.prev'));",
    "    const manifestKeys = allKeys.filter((k) => String(k).endsWith(':manifest')); // MUTATION: the previous generation is ignored"],
  ['compaction deletes every chunk, including ones another image still names', INDEX,
    "    const dead = allKeys.filter((k) => String(k).startsWith('chunk:') && !live.has(String(k)));",
    "    const dead = allKeys.filter((k) => String(k).startsWith('chunk:')); // MUTATION: reachability ignored"],
  ['an unreadable manifest is treated as naming nothing, so the sweep deletes the live image', INDEX,
    "      if (manifest === undefined) return 0;   // could not read it: refuse to sweep",
    "      if (manifest === undefined) continue; // MUTATION: unreadable means empty"],
  ['a quota refusal is reported as a generic write failure, so the shell cannot tell the user why', INDEX,
    "  if (err && err.name === 'QuotaExceededError') return new PersistenceError('storage-too-small', `storage is full or too small for this image (writing ${what})`);",
    "  // MUTATION: the quota branch is gone"],
];

const baseline = probe();
if (baseline !== 0) {
  console.error(`REFUSED: the baseline probe is not green (exit ${baseline}); a red baseline makes every row look killed.`);
  process.exit(2);
}

const rows = [];
let killed = 0;
for (const [desc, file, from, to] of M) {
  const text = fs.readFileSync(file, 'utf8');
  if (!text.includes(from)) { rows.push([desc, 'STALE']); continue; }
  fs.writeFileSync(file, text.replace(from, to));
  const status = probe();
  restore();
  const verdict = status === 2 ? 'PENDING' : status === 0 ? 'SURVIVED' : 'killed';
  if (verdict === 'killed') killed += 1;
  rows.push([desc, verdict]);
}

for (const [desc, verdict] of rows) console.log(`${verdict.padEnd(9)} ${desc}`);
const stale = rows.filter((r) => r[1] === 'STALE').length;
const survived = rows.filter((r) => r[1] === 'SURVIVED').length;
console.log(`CHUNK_DEDUPE_MUTATIONS: ${killed}/${M.length} killed${stale ? `, ${stale} STALE` : ''}${survived ? `, ${survived} SURVIVED` : ''}`);
process.exit(survived || stale ? 1 : 0);
