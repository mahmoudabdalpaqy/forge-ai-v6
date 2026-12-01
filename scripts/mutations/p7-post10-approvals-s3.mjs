// P7 post-10, idea 4, slice 3: the mutation table for the settings surface, the permission row, the held calls and the answers.
// A row that no longer matches the source is STALE, not deleted. A red baseline makes every row look killed, so the table refuses
// to run on one.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
const SETTINGS = path.join(ROOT, 'packages/approvals/settings.js');
const PANEL = path.join(ROOT, 'packages/tool-runtime/panel.js');
const GUARD = path.join(ROOT, 'packages/tool-runtime/guarded-run.js');
const STRINGS = path.join(ROOT, 'packages/tool-runtime/strings.js');
const FILES = [SETTINGS, PANEL, GUARD, STRINGS];
const orig = Object.fromEntries(FILES.map((f) => [f, fs.readFileSync(f, 'utf8')]));
const restore = () => { for (const [p, t] of Object.entries(orig)) fs.writeFileSync(p, t); };
process.on('exit', restore);
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => { restore(); process.exit(130); });
const TESTS = [
  'tests/approvals/settings.test.js',
  'tests/approvals/run-wiring.test.js',
  'tests/tool-runtime/presets-panel.test.js',
  'tests/approvals/sentences-vs-engine.test.js',
];

const M = [
  // ---- the settings surface: the only writer, and the store is the record.
  ['the surface never writes the stored key, so a choice is lost on reload', SETTINGS, "        if (store && typeof store.setItem === 'function') store.setItem(PRESET_KEY, next);", '        void store;'],
  ['the surface writes the key before the engine accepted the change', SETTINGS, "      const result = engine.setPreset(next, authority);\n      if (!result.ok) return result;", "      const result = engine.setPreset(next, authority);\n      try { if (store && typeof store.setItem === 'function') store.setItem(PRESET_KEY, next); } catch { /* ignore */ }\n      if (!result.ok) return result;"],
  ['the surface hands out its own capability', SETTINGS, '    engine: () => engine,', '    engine: () => engine,\n    authority,'],

  // ---- the permission row.
  ['the row marks no preset as the one in force', PANEL, "      if (name === current) button.setAttribute('data-current', '1');", '      void current;'],
  ['the row does not say what the preset still asks for', PANEL, "    box.appendChild(el(doc, 'p', t(lang, `preset.what.${keyOf(current).slice('preset.'.length)}`)));", '    void current;'],
  ['the row drops the standing money line', PANEL, "    box.appendChild(el(doc, 'p', t(lang, 'preset.moneyLine')));", '    void presets;'],
  ['the row draws a different preset\'s sentence', PANEL, "    box.appendChild(el(doc, 'p', t(lang, `preset.what.${keyOf(current).slice('preset.'.length)}`)));", "    box.appendChild(el(doc, 'p', t(lang, 'preset.what.askAll')));"],
  ['pressing a preset does nothing', PANEL, "        button.addEventListener('click', () => { presets.onPick(name); });", "        button.addEventListener('click', () => { void name; });"],

  // ---- the held calls.
  ['a held call is drawn without its id, so an answer cannot name it', PANEL, "        li.setAttribute('data-pending-id', String(item.id));", '        void item;'],
  ['the refuse button grants', PANEL, "        if (typeof pending.onRefuse === 'function' && typeof refuse.addEventListener === 'function') refuse.addEventListener('click', () => { pending.onRefuse(String(item.id)); });", "        if (typeof pending.onGrant === 'function' && typeof refuse.addEventListener === 'function') refuse.addEventListener('click', () => { pending.onGrant(String(item.id)); });"],
  ['nothing waiting draws no line at all', PANEL, "    if (!items.length) box.appendChild(el(doc, 'p', t(lang, 'preset.pendingNone')));", '    void items;'],

  // ---- the answers.
  ['an answered call stays in the list, so it can be answered again', GUARD, '      pending.splice(index, 1);', '      void index;'],
  ['a refused call runs anyway', GUARD, "      if (action !== 'grant') return Promise.resolve(Object.freeze({ ok: true, granted: false, toolId: entry.toolId }));", '      void action;'],
  ['an unknown pending id is answered as if it existed', GUARD, "      if (index < 0) return Promise.resolve(Object.freeze({ ok: false, code: 'E_PENDING_UNKNOWN', error: `no held call with id ${pendingId}` }));", "      if (index < 0) return Promise.resolve(Object.freeze({ ok: true, granted: true, toolId: '' }));"],

  // ---- a grant re-reads the record before it runs.
  ['a grant ignores the record, so a tool switched off while its call waited still runs', GUARD, "    if (recheck.decision === 'deny') return recheck;", '    void recheck;'],
  ['a grant re-checks without the call, so the enabled flag and the hosts are not read', GUARD, "    const recheck = decide({ record, call, preset: 'full-auto' });", "    const recheck = decide({ record, call: {}, preset: 'full-auto' });"],

  // ---- the sentence and the rule it describes: one clause per claim, and every claim decided.
  ['a preset sentence promises a run the engine asks about', STRINGS, "      { behs: ['writeOutside', 'readOutside'], expect: 'ask', text: 'ويسأل قبل القراءة أو الكتابة خارجه،' },", "      { behs: ['writeOutside', 'readOutside'], expect: 'run', text: 'ويسأل قبل القراءة أو الكتابة خارجه،' },"],
  ['a preset sentence promises an ask the engine does not make', STRINGS, "      { behs: ['readLocal', 'readInside', 'writeInside', 'writeInsideHelper'], expect: 'run', text: 'يعمل وحده داخل المشروع في القراءة والكتابة،' },", "      { behs: ['readLocal', 'readInside', 'writeInside', 'writeInsideHelper'], expect: 'ask', text: 'يعمل وحده داخل المشروع في القراءة والكتابة،' },"],
  ['the drawn sentence is not the clauses the test checks', STRINGS, "      { behs: ['readLocal'], expect: 'run', text: 'ما عدا قراءة ملفات المشروع داخل التطبيق.' },", "      { behs: ['readLocal'], expect: 'run', text: 'ما عدا قراءة ملفات المشروع.' },"],
  ['the full-auto sentence promises an ask the engine does not make', STRINGS, "      { behs: ['run'], expect: 'run', text: 'ولا يعمل أي أمر على جهازك دون موافقة.' },", "      { behs: ['run'], expect: 'ask', text: 'ولا يعمل أي أمر على جهازك دون موافقة.' },"],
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
