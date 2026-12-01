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
  ['a file deleted after the copy is recreated', STORE, "            if (!deletedSet.has(path)) { refused.push({ path, why: 'deleted' }); continue; }", '            if (false) { refused.push({ path, why: \'deleted\' }); continue; }'],
  ['a deletion the step did not make is not reported', STORE, '          refused.push({ path: entry.path, why: \'deleted\' });', '          continue;'],
  ['the conversation boundary is replaced by "drop the last message"', STORE, '        const cut = conv.hist.findIndex((m) => m && m.id === boundaryId);', '        const cut = Math.max(0, conv.hist.length - 2);'],
  ['the undo stack is left untouched by a conversation restore', STORE, '        snaps.push(JSON.parse(JSON.stringify(conversationPlan.hist)));\n', ''],
  ['the dropped ids are not recorded', STORE, '        dropped = Object.freeze({ count: conversationPlan.drop.length, ids: Object.freeze(conversationPlan.drop.map((m) => (m && m.id) || null)) });', '        dropped = Object.freeze({ count: conversationPlan.drop.length, ids: Object.freeze([]) });'],
  ['the pre-restore capture is removed', STORE, `      await api.capture({\n        stepId: beforeId,\n        kind: 'before-restore',\n        files: beforeFiles,\n        boundary: snapshot.boundary,\n        conversation: conversationPlan ? { messages: conversationPlan.dropAt } : null,\n      });`, '      void beforeId;'],
  ['a conversation restore runs with no undo stack to update', STORE, "        if (!conv || !Array.isArray(conv.hist) || !Array.isArray(conv.snaps)) return refuseAll('no-boundary');", "        if (!conv || !Array.isArray(conv.hist)) return refuseAll('no-boundary');"],
  ['an unknown boundary is approximated instead of refused', STORE, "        if (cut < 0) return refuseAll('boundary-missing');", "        if (false) return refuseAll('boundary-missing');"],
  ['the pre-restore copy is taken from the state after the change', STORE, '      for (const key of Object.keys(files || {})) beforeFiles[key] = files[key];', '      void files;'],
  ['the restore is not recorded as a step, so its own copy restores nothing', STORE, '      await api.recordStep({ stepId: beforeId, written: writtenForBefore, deleted: deletedForBefore, created: createdForBefore });', '      void beforeId;'],
  ['a file the step created is reported as an incomplete copy', STORE, "          if (!entry) { refused.push({ path, why: 'created' }); continue; }", "          if (!entry) { refused.push({ path, why: 'not-captured' }); continue; }"],
  ['a file the step created is not removed by a restore', STORE, '          if (!Object.prototype.hasOwnProperty.call(files, path)) continue;', '          if (true) continue;'],
  ['a failed capture keeps the in-flight flag', STORE, '        inflight.set(false);\n      }\n    },', '        void 0;\n      }\n    },'],
  ['a created path is removed without checking it is still the step file', STORE, '          if (stepWrote && currentSha === stepWrote) actions.push({ path, content: null });', '          if (true) actions.push({ path, content: null });'],
  ['a re-created path is overwritten instead of refused', STORE, "          if (!stepWrote || currentSha !== stepWrote) { refused.push({ path, why: 'changed' }); continue; }", '          if (false) { refused.push({ path, why: \'changed\' }); continue; }'],
  ['a declared creation needs no content', STORE, "        if (!writtenPaths.has(String(c))) throw err('E_NO_HASH', `snapshots: a created path needs the content it was created with (${String(c)})`);", '        void c;'],
  ['a written path is recorded with no hash', STORE, "        if (typeof sha !== 'string' || !sha) throw err('E_NO_HASH', `snapshots: recordStep needs the content of every written path (${path})`);", '        void path;'],
  ['the messages a restore drops are not held by its copy', STORE, '        conversation: conversationPlan ? { messages: conversationPlan.dropAt } : null,', '        conversation: null,'],
  ['every restore of a step shares one undo slot', STORE, '      const beforeId = `before-restore:${r.stepId}:${slotNumber}`;', '      const beforeId = `before-restore:${r.stepId}`;'],
  ['the slot number is not taken from the journal', STORE, '      const slotNumber = (await restoresOf(r.stepId)) + 1;', '      const slotNumber = 1;'],
  ['an undo targets the oldest slot instead of the latest', STORE, '      return { snapshot: slots[slots.length - 1].snapshot, slot: true };', '      return { snapshot: slots[0].snapshot, slot: true };'],
  ['a numbered slot is ignored and only a bare copy is found', STORE, '    if (slots.length) {', '    if (false) {'],
  ['the slot an undo consumed is kept, so the next undo replays it', STORE, '      if (target.slot) {', '      if (false) {'],
  ['the consumed slot is deleted but the blobs only it used are kept', STORE, `        await db.del('snapshots', snapshot.id);\n        const left = await collect();\n        await saveMeta({ bytes: left.total, order: (await meta()).order || 0 });`, `        await db.del('snapshots', snapshot.id);`],
  ['the counter is not rewritten after a slot is deleted', STORE, '        await saveMeta({ bytes: left.total, order: (await meta()).order || 0 });\n', ''],
  ['eviction drops a snapshot but keeps the blobs only it used', STORE, '      const left = await collect();', '      const left = { total: await totalOf() };'],
  ['the undo copy is not spliced back, so the undo reports success and returns nothing', STORE, `        const returned = [];
        for (const entry of held || []) {
          const message = entry && entry.message;
          if (!message || !message.id) continue;
          if (next.some((m) => m && m.id === message.id)) continue;
          const anchorId = entry.afterId || null;
          const anchor = anchorId ? next.findIndex((m) => m && m.id === anchorId) : -1;
          const at = anchor >= 0
            ? anchor + 1
            : Math.max(0, Math.min(Number.isInteger(entry.at) ? entry.at : next.length, next.length));
          next.splice(at, 0, message);
          returned.push(message.id);
        }
`, ''],
  ['the splice ignores the position a message held', STORE, '            : Math.max(0, Math.min(Number.isInteger(entry.at) ? entry.at : next.length, next.length));', '            : next.length;'],
  ['a dropped message records no neighbour, only a position', STORE, '          .map((m, k) => ({ at: cut + 1 + k, afterId: (conv.hist[cut + k] && conv.hist[cut + k].id) || null, message: m }))', '          .map((m, k) => ({ at: cut + 1 + k, afterId: null, message: m }))'],
  ['the neighbour is not carried by the copy', STORE, "afterId: typeof (m && m.afterId) === 'string' ? m.afterId : null, ", ''],
  ['the splice ignores the neighbour a message followed', STORE, '          const anchor = anchorId ? next.findIndex((m) => m && m.id === anchorId) : -1;', '          const anchor = -1;'],
  ['the splice adds a message that is already back', STORE, '          if (next.some((m) => m && m.id === message.id)) continue;', '          void 0;'],
  ['a copy that cannot undo a conversation reports success', STORE, "        if (undoCopy && !held) return refuseAll('no-conversation');", "        if (false) return refuseAll('no-conversation');"],
  ['an older undo copy is recognised only by a marker it does not have', STORE, "        const undoCopy = snapshot.kind === 'before-restore' || String(snapshot.stepId || '').startsWith('before-restore:');", "        const undoCopy = snapshot.kind === 'before-restore';"],
  ['the messages an undo put back are not reported', STORE, '        returned = Object.freeze({ count: conversationPlan.returned.length, ids: Object.freeze([...conversationPlan.returned]) });', '        returned = Object.freeze({ count: 0, ids: Object.freeze([]) });'],
  ['a refusal reports a returned count instead of nothing', STORE, "refused: Object.freeze([{ path: null, why }]), dropped: null, returned: null });", "refused: Object.freeze([{ path: null, why }]), dropped: null, returned: Object.freeze({ count: 0, ids: Object.freeze([]) }) });"],
  ['a restore runs while a step is in flight', STORE, "      if (inflight.get()) return refuseAll('in-flight');", "      if (false) return refuseAll('in-flight');"],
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
