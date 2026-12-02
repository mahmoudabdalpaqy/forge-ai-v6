// P8 slice 2: the PROBE-BACKED mutation table for the single-instance state. The defect these rows exist for is the one the r6
// review measured in a real browser: two tabs, each holding its own image, the second tab's write gone with no error. Only the
// two-context probe can see it, so a row mutates the source, runs that probe, and a row that leaves the probe GREEN is a gap in
// the probe, not a pass.
//
// The tree is served as-is (no bundle), so a row needs no rebuild. A row that no longer matches the source is STALE, not
// deleted. A red baseline makes every row look killed, so the table refuses to run on one.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
const LOCK = path.join(ROOT, 'packages/persistence/lock.js');
const STRINGS = path.join(ROOT, 'packages/persistence/strings.js');
const PROBE = 'tests/browser/single-instance.playwright.mjs';

const FILES = [LOCK, STRINGS];
const orig = Object.fromEntries(FILES.map((f) => [f, fs.readFileSync(f, 'utf8')]));
const restore = () => { for (const [p, t] of Object.entries(orig)) fs.writeFileSync(p, t); };
process.on('exit', restore);
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => { restore(); process.exit(130); });

function probe() {
  try {
    execFileSync(process.execPath, [PROBE], { cwd: ROOT, stdio: 'pipe', timeout: 120000, env: { ...process.env, FORGE_NO_SHOTS: '1' } });
    return 0;
  } catch (e) { return e.status === 2 ? 2 : 1; }
}

const M = [
  ['the lock is never taken, so a second tab opens read-write over the first', LOCK,
    "  const locks = nav && nav.locks ? nav.locks : undefined;",
    "  const locks = undefined;"],
  ['the second tab does not name its reason, so the state cannot say why', LOCK,
    "    reason: 'another-window',", "    reason: 'busy',"],
  ["the Arabic state is dropped, so the second tab says nothing in the user's language", STRINGS,
    "  secondInstanceAr: 'هذا التطبيق مفتوح في نافذة أخرى',", "  secondInstanceAr: '',"],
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
console.log(`SINGLE_INSTANCE_MUTATIONS: ${killed}/${M.length} killed${stale ? `, ${stale} STALE` : ''}${survived ? `, ${survived} SURVIVED` : ''}`);
process.exit(survived || stale ? 1 : 0);
