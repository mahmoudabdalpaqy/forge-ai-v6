// P7 post-10, idea 4, slice 2: the mutation table for the run path's approval wiring - the decision before the executor, the
// pending approval an ask becomes, and the page path that installs the engine. Judged by the committed tests; a row that no
// longer matches the source is STALE, not deleted.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
const GUARD = path.join(ROOT, 'packages/tool-runtime/guarded-run.js');
const WIRING = path.join(ROOT, 'packages/tool-runtime/page-wiring.js');
const FILES = [GUARD, WIRING];
const orig = Object.fromEntries(FILES.map((f) => [f, fs.readFileSync(f, 'utf8')]));
const restore = () => { for (const [p, t] of Object.entries(orig)) fs.writeFileSync(p, t); };
process.on('exit', restore);
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => { restore(); process.exit(130); });
const TESTS = ['tests/approvals/run-wiring.test.js', 'tests/tool-runtime/fixloop-mount.test.js', 'tests/tool-runtime/wiring.test.js'];

const M = [
  ['the decision is not consulted, so every call reaches the executor', GUARD, "    if (decision.decision !== 'allow') {", '    if (false) {'],
  ['an ask runs instead of being held', GUARD, "    if (decision.decision !== 'allow') {", "    if (decision.decision === 'deny') {"],
  ['a deny is held as a pending approval instead of being refused', GUARD, "      if (decision.decision === 'deny') {", '      if (false) {'],
  ['a held call is not recorded as pending, so nothing can grant it', GUARD, '      pending.push(entry);', '      void entry;'],
  ['the refusal does not name the pending approval it created', GUARD, 'pendingId: entry.id,', 'pendingId: undefined,'],
  ['the decision judges the call with no hosts, so a paid host in the record is not seen', GUARD, "        hosts: record.egress && Array.isArray(record.egress.hosts) ? record.egress.hosts : [],", '        hosts: [],'],
  ['pending ids come from the list length again, so a granted call frees its id for reuse', GUARD, '      pendingSeq += 1;\n      const entry = Object.freeze({ id: `pending-${pendingSeq}`', '      const entry = Object.freeze({ id: `pending-${pending.length + 1}`'],
  ['the pending list is never capped', GUARD, '      while (pending.length > PENDING_CAP) pending.shift();', '      void PENDING_CAP;'],
  ['the page path installs no approval engine', WIRING, 'timeoutMs: i.timeoutMs, approval: i.approval });', 'timeoutMs: i.timeoutMs });'],
];

try {
  execFileSync(process.execPath, ['--test', ...TESTS], { cwd: ROOT, stdio: 'pipe', timeout: 90000 });
} catch {
  console.error(`mutations: the baseline tests fail (${TESTS.join(', ')}); a mutation run on a red baseline proves nothing`);
  process.exit(2);
}
const out = [];
for (const [name, file, find, replace] of M) {
  const src = orig[file];
  if (!src.includes(find)) { out.push([name, 'STALE']); continue; }
  fs.writeFileSync(file, src.split(find).join(replace));
  let st = 'SURVIVED';
  try { execFileSync(process.execPath, ['--test', ...TESTS], { cwd: ROOT, stdio: 'pipe', timeout: 60000 }); } catch { st = 'killed'; }
  restore();
  out.push([name, st]);
}
restore();
const k = out.filter((o) => o[1] === 'killed').length;
console.log(`mutations: ${out.length} run, ${k} killed, ${out.length - k} not killed`);
for (const [n, s] of out) console.log(`  ${s}: ${n}`);
