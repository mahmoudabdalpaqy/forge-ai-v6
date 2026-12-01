// P7 post-10, idea 3, slice 2: the mutation table for the IndexedDB adapter, the page's step boundary and restores, and the
// panel row, judged by the committed tests. A row that no longer matches the source is STALE, not deleted: a stale row means
// the code moved and the table is lying about what it defends.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
const IDB = path.join(ROOT, 'packages/snapshots/idb.js');
const PAGE = path.join(ROOT, 'packages/snapshots/page.js');
const STORE = path.join(ROOT, 'packages/snapshots/store.js');
const PANEL = path.join(ROOT, 'packages/tool-runtime/panel.js');
const MOUNT = path.join(ROOT, 'core/forge-tools-ui.js');
const STRINGS = path.join(ROOT, 'packages/tool-runtime/strings.js');
const FILES = [IDB, PAGE, STORE, PANEL, STRINGS, MOUNT];
const orig = Object.fromEntries(FILES.map((f) => [f, fs.readFileSync(f, 'utf8')]));
const restore = () => { for (const [p, t] of Object.entries(orig)) fs.writeFileSync(p, t); };
process.on('exit', restore);
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => { restore(); process.exit(130); });
const TESTS = [
  'tests/snapshots/idb.test.js',
  'tests/snapshots/page.test.js',
  'tests/snapshots/store.test.js',
  'tests/tool-runtime/panel.test.js',
  'tests/tool-runtime/strings.test.js',
  'tests/tool-runtime/snapshots-mount.test.js',
];

const M = [
  // ---- the adapter: every way a browser can say no becomes a rejection, or null at startup, and nothing else.
  ['a refused transaction resolves instead of rejecting', IDB, "    tx.onabort = () => fail(tx.error || new Error('indexeddb: the transaction was aborted'));", '    tx.onabort = () => { if (!settled) { settled = true; resolve(result); } };'],
  ['a failed transaction reports success', IDB, "    tx.onerror = () => fail(tx.error || new Error('indexeddb: the transaction failed'));", '    tx.onerror = () => { if (!settled) { settled = true; resolve(result); } };'],
  ['a failed request reports success', IDB, "    req.onerror = () => fail(req.error || new Error('indexeddb: the request failed'));", '    req.onerror = () => { if (!settled) { settled = true; resolve(result); } };'],
  ['a missing key reads as undefined instead of null', IDB, '      return value === undefined ? null : value;', '      return value;'],
  ['an open that errors hands back a database anyway', IDB, '    req.onerror = () => resolve(null);', '    req.onerror = () => resolve(adapter(req.result));'],
  ['a blocked upgrade hands back a database anyway', IDB, '    req.onblocked = () => resolve(null);', '    req.onblocked = () => resolve(adapter(req.result));'],
  ['an open that throws is not caught', IDB, '    try { req = factory.open(name, version); } catch { resolve(null); return; }', '    req = factory.open(name, version);'],
  ['the browser\'s own factory is ignored', IDB, "  const factory = i.indexedDB || (typeof globalThis !== 'undefined' ? /** @type {any} */ (globalThis).indexedDB : null);", '  const factory = i.indexedDB;'],
  ['an open that hands back nothing is not checked', IDB, '    if (!req || typeof req !== \'object\') { resolve(null); return; }', '    void req;'],
  ['the upgrade creates no stores', IDB, '          db.createObjectStore(s, { keyPath: \'id\' });', '          void s;'],
  ['all() reads nothing', IDB, '      return Array.isArray(value) ? value : [];', '      return [];'],
  ['a write resolves on its request, before the transaction commits', IDB, '    req.onsuccess = () => { result = req.result; };', '    req.onsuccess = () => { result = req.result; if (!settled) { settled = true; resolve(result); } };'],
  ['a write never resolves at all', IDB, '    tx.oncomplete = () => {\n      if (settled) return;\n      settled = true;\n      resolve(result);\n    };', '    void 0;'],

  // ---- the page: the copy is taken before the step writes, the diff is what a restore compares against, and the words never
  // turn a refusal into a success.
  ['the copy is taken after the step has already written', PAGE, '      const boundary = boundaryId();\n      const prior = starting;\n      const run = (async () => {\n        if (prior) { try { await prior; } catch { /* a begin that failed opens nothing to close */ } }\n        await closeStep(); // a step still open ends here, before this one starts\n', '      const boundary = boundaryId();\n      const prior = starting;\n      const run = (async () => {\n        if (prior) { try { await prior; } catch { /* a begin that failed opens nothing to close */ } }\n        await closeStep(); // a step still open ends here, before this one starts\n        const before = copyFiles();\n'],
  ['a save does not wait for the step that is opening, so a fast step is never recorded', PAGE, '      const wait = starting;', '      const wait = null;'],
  ['the step boundary is not recorded at all', PAGE, '      const boundary = boundaryId();', '      const boundary = null;'],
  ['the step records no changed path', PAGE, '    if (step.before[path] !== content) written.push({ path, content });', '    if (false) written.push({ path, content });'],
  ['the step records no creation', PAGE, '    if (!Object.prototype.hasOwnProperty.call(step.before, path)) { created.push(path); written.push({ path, content }); continue; }', '    if (false) { created.push(path); written.push({ path, content }); continue; }'],
  ['the step records no deletion', PAGE, '    for (const path of Object.keys(step.before)) if (!Object.prototype.hasOwnProperty.call(now, path)) deleted.push(path);', '    void now;'],
  ['a refusal is drawn as a success', PAGE, '  if (r.ok !== true) {', '  if (false) {'],
  ['a restore that refused a path is drawn as done', PAGE, "  return Array.isArray(r.refused) && r.refused.length ? 'refused' : 'ok';", "  return 'ok';"],
  ['a refusal names no reason', PAGE, "    if (why) out.push(say(lang, reasonKey(why)));", '    void why;'],
  ['the undo targets the step instead of the copy taken before the restore', PAGE, '      const result = await i.store.restore({ stepId: target.before, scope: target.scope, files, conversation });', '      const result = await i.store.restore({ stepId: target.stepId, scope: target.scope, files, conversation });'],
  ['the restore is not remembered, so nothing can undo it', PAGE, '      lastRestore = result && result.before ? { stepId: step.id, before: result.before, scope } : null;', '      lastRestore = null;'],
  ['the undo is remembered after it is spent, so it can be replayed', PAGE, '      const target = lastRestore;\n      lastRestore = null;', '      const target = lastRestore;'],
  ['a refusal redraws the panel as if something changed', PAGE, '    if (result && result.ok === true && typeof i.onChange === \'function\') {', '    if (result && typeof i.onChange === \'function\') {'],
  ['a redraw that throws takes the restore with it', PAGE, '        try { i.onChange({ scope, result }); } catch { /* the restore already happened; a redraw failure must not undo it */ }', '        i.onChange({ scope, result });'],
  ['message ids ignore what the message says', PAGE, '  return `h${index}-${sha256(`${role}\\u0000${content}`).slice(0, 10)}`;', '  return `h${index}-${sha256(role).slice(0, 10)}`;'],
  ['message ids ignore where the message is', PAGE, '  return `h${index}-${sha256(`${role}\\u0000${content}`).slice(0, 10)}`;', '  return `h-${sha256(`${role}\\u0000${content}`).slice(0, 10)}`;'],
  ['an id already on a message is overwritten', PAGE, '    if (typeof m.id !== \'string\' || !m.id) m.id = messageId(m, k);', '    m.id = messageId(m, k);'],
  ['the dropped count is not reported', PAGE, "  if (r.dropped && r.dropped.count) out.push(countLine(lang, 'snap.dropped', r.dropped.count));", '  void r.dropped;'],
  ['the returned count is not reported', PAGE, "  if (r.returned && r.returned.count) out.push(countLine(lang, 'snap.returned', r.returned.count));", '  void r.returned;'],
  ['a count is written without its own form, so one file reads as "1 files"', PAGE, "  const form = `${key}.${pluralForm(lang, n)}`;", "  const form = key;"],
  ['Arabic counts use the English forms', PAGE, "  if (lang === 'ar') {", "  if (false) {"],
  ['the restored count uses the removed sentence', PAGE, "  if (restored.length) out.push(countLine(lang, 'snap.done.restored', restored.length));", "  if (restored.length) out.push(countLine(lang, 'snap.removed', restored.length));"],
  ['a restore that did nothing says nothing at all', PAGE, "  if (!out.length) out.push(say(lang, 'snap.done.nothing'));", '  void out;'],

  // ---- the store: a step whose own writes are unknown cannot be restored, and saying "nothing changed" would be a lie.
  ['a consumed undo slot keeps the blobs only it used', STORE, '        const left = await collect();', '        const left = { total: await totalOf() };'],
  ['eviction keeps the blobs only the dropped copy used', STORE, '      const left = await collect();', '      const left = { total: await totalOf() };'],
  ['an unrecorded step restores nothing and reports success', STORE, "      if (!recorded && (r.scope === 'files' || r.scope === 'both')) return refuseAll('not-recorded');", '      void recorded;'],

  // ---- the panel: the row says what it is handed, and a refusal is marked as one.
  ['the restore button carries no scope', PANEL, "        button.setAttribute('data-snap-scope', String(action.scope));", "        button.setAttribute('data-snap-scope', 'files');"],
  ['a refusal is marked as a success', PANEL, "      shown.setAttribute('data-snap-outcome', snapshots.tone === 'refused' ? 'refused' : 'ok');", "      shown.setAttribute('data-snap-outcome', 'ok');"],
  ['the undo is drawn with nothing to undo', PANEL, '    if (undo && undo.visible) {', '    if (undo) {'],

  // ---- the mount: the step boundary is V5's own calls, and a restore's own push is not a build.
  ['a restore\'s own push is captured as a new step', MOUNT, '          if (!snapState.busy && snapState.page) snapState.page.begin()', '          if (snapState.page) snapState.page.begin()'],
  ['the save watcher never ends the step', MOUNT, '          if (snapState.page) snapState.page.end()', '          if (false) snapState.page.end()'],
  ['the row is drawn from ok alone, so a refused path reads as done', MOUNT, '      snapState.tone = out && out.tone ? out.tone : (out && out.ok === true ? \'ok\' : \'refused\');\n      snapState.undo = !!(out && out.undoable === true);', '      snapState.tone = out && out.ok === true ? \'ok\' : \'refused\';\n      snapState.undo = !!(out && out.ok === true && out.before);'],
  ['an undo is offered for a restore that changed nothing', PAGE, '  return !!changed;', '  return true;'],
  ['an undo is offered for a restore that took no copy', PAGE, '  if (r.ok !== true || !r.before) return false;', '  if (r.ok !== true) return false;'],

  // ---- the words: a reason code with no line in the table is a refusal a person cannot read.
  ['the unrecorded-step refusal has no English line', STRINGS, "    'snap.refused.notRecorded': 'what this step wrote was never recorded, so nothing is touched',\n", ''],
];

// A red baseline makes every mutation look killed; the table refuses to run on one.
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
