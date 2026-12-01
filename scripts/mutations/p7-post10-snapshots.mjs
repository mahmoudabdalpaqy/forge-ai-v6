// P7 post-10, idea 3, slice 1: the snapshot store's mutation table, judged by the committed snapshot tests.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
const STORE = path.join(ROOT, 'packages/snapshots/store.js');
const orig = { [STORE]: fs.readFileSync(STORE, 'utf8') };
const restore = () => { for (const [p, t] of Object.entries(orig)) fs.writeFileSync(p, t); };
process.on('exit', restore);
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => { restore(); process.exit(130); });
const TESTS = ['tests/snapshots/store.test.js'];

const M = [
  ['the content is stored per entry instead of per hash', STORE, '        const sha = hash(content);', '        const sha = hash(`${path}:${content}`);'],
  ['a file over the per-file cap is stored anyway', STORE, '        if (bytes > limits.fileBytes) {', '        if (false) {'],
  ['the snapshot cap silently truncates instead of recording', STORE, '        if (capHit || quotaHit || snapshotBytes + bytes > limits.snapshotBytes) {', '        if (false) {'],
  ['a refused write is thrown instead of recorded', STORE, '          quotaHit = true;', '          throw e;'],
  ['a file that changed after the step is overwritten', STORE, '          if (stepWrote && currentSha !== stepWrote) {', '          if (false) {'],
  ['a file deleted after the copy is recreated', STORE, '            if (!deletedPaths.has(path)) {', '            if (false) {'],
  ['a deletion the step did not make is not reported', STORE, '          refused.push({ path: entry.path, why: \'deleted\' });', '          continue;'],
  ['the conversation boundary is replaced by "drop the last message"', STORE, '        const cut = conv.hist.findIndex((m) => m && m.id === boundaryId);', '        const cut = Math.max(0, conv.hist.length - 2);'],
  ['the undo stack is left untouched by a conversation restore', STORE, '        snaps.push(JSON.parse(JSON.stringify(conversationPlan.hist)));\n', ''],
  ['the dropped ids are not recorded', STORE, '        dropped = Object.freeze({ count: conversationPlan.drop.length, ids: Object.freeze(conversationPlan.drop.map((m) => (m && m.id) || null)) });', '        dropped = Object.freeze({ count: conversationPlan.drop.length, ids: Object.freeze([]) });'],
  ['the pre-restore capture is removed', STORE, '      await api.capture({ stepId: beforeId, files: before, boundary: snapshot.boundary });', '      void beforeId;'],
  ['a restore runs while a step is in flight', STORE, '      if (inflight.get()) return Object.freeze({ ok: false, scope: r.scope, restored: Object.freeze([]), refused: Object.freeze([{ path: null, why: \'in-flight\' }]), dropped: null });', '      if (false) return null;'],
  ['a conversation restore runs with no undo stack to update', STORE, '        if (!conv || !Array.isArray(conv.hist) || !Array.isArray(conv.snaps)) {', '        if (!conv || !Array.isArray(conv.hist)) {'],
  ['an unknown boundary is approximated instead of refused', STORE, '        if (cut < 0) {', '        if (false) {'],
];

// A red baseline makes every mutation look killed; the table refuses to run on one.
try {
  execFileSync(process.execPath, ['--test', ...TESTS], { cwd: ROOT, stdio: 'pipe', timeout: 60000 });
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
  try { execFileSync(process.execPath, ['--test', ...TESTS], { cwd: ROOT, stdio: 'pipe', timeout: 30000 }); } catch { st = 'killed'; }
  restore();
  out.push([name, st]);
}
restore();
const k = out.filter((o) => o[1] === 'killed').length;
console.log(`mutations: ${out.length} run, ${k} killed, ${out.length - k} not killed`);
for (const [n, s] of out) console.log(`  ${s}: ${n}`);
