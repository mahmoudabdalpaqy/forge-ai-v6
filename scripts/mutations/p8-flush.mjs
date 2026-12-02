// P8 slice 2: the PROBE-BACKED mutation table for the flush. The probe is `tests/browser/db-reload.playwright.mjs`: write a row
// through the real handle, reload immediately, and the row must still be there. A flush mutated out has to turn that red, or the
// probe is proving the reload and not the flush.
//
// A row that no longer matches the source is STALE, not deleted. A red baseline makes every row look killed, so the table
// refuses to run on one.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
const INDEX = path.join(ROOT, 'packages/persistence/index.js');
const PROBE = 'tests/browser/db-reload.playwright.mjs';

const orig = fs.readFileSync(INDEX, 'utf8');
const restore = () => fs.writeFileSync(INDEX, orig);
process.on('exit', restore);
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => { restore(); process.exit(130); });

function probe() {
  try {
    execFileSync(process.execPath, [PROBE], { cwd: ROOT, stdio: 'pipe', timeout: 120000 });
    return 0;
  } catch (e) { return e.status === 2 ? 2 : 1; }
}

const M = [
  ['the flush never writes the image, so the row lives only in wasm memory', INDEX,
    "    const bytes = db.export();            // the committed image; nothing uncommitted can be in it",
    "    const bytes = db.export(); if (bytes) return; // MUTATION: the image is never written"],
  ['the flush writes an empty image, so the row is lost without an error', INDEX,
    "      await writeImage(name, bytes);",
    "      await writeImage(name, new Uint8Array(0)); // MUTATION: an image with nothing in it"],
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
console.log(`FLUSH_MUTATIONS: ${killed}/${M.length} killed${stale ? `, ${stale} STALE` : ''}${survived ? `, ${survived} SURVIVED` : ''}`);
process.exit(survived || stale ? 1 : 0);
