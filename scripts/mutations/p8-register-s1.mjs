// P8 register pass, surface 1: the mutation table for the tools' Arabic names and the Fusha register of the panel's text.
// A row that no longer matches the source is STALE, not deleted. A red baseline makes every row look killed, so the table refuses
// to run on one.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
const LABELS = path.join(ROOT, 'packages/tool-runtime/labels.js');
const PANEL = path.join(ROOT, 'packages/tool-runtime/panel.js');
const STRINGS = path.join(ROOT, 'packages/tool-runtime/strings.js');
const FILES = [LABELS, PANEL, STRINGS];
const orig = Object.fromEntries(FILES.map((f) => [f, fs.readFileSync(f, 'utf8')]));
const restore = () => { for (const [p, t] of Object.entries(orig)) fs.writeFileSync(p, t); };
process.on('exit', restore);
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => { restore(); process.exit(130); });
const TESTS = [
  'tests/tool-runtime/labels.test.js',
  'tests/tool-runtime/strings.test.js',
  'tests/tool-runtime/panel.test.js',
  'tests/tool-runtime/page-mount.test.js',
  'tests/tool-runtime/presets-panel.test.js',
];

const M = [
  // ---- the names themselves: one per tool, Arabic, short, unique, Fusha, and one deliberate exception.
  ['a tool with a label is drawn by its id, so the list is Latin again', LABELS,
    "  return Object.prototype.hasOwnProperty.call(TOOL_LABELS, key) ? drawableLabel(TOOL_LABELS[key]) : key;",
    "  return key;"],
  ['the Latin runs are not isolated, so bidi reorders the mixed labels', LABELS,
    "  return text.replace(LATIN_RUN, (run) => LRI + run + PDI);",
    "  return text;"],
  ['the isolate is never closed, so everything after the first Latin run joins one left-to-right block', LABELS,
    "(run) => LRI + run + PDI", "(run) => LRI + run"],
  ['the one Latin id is given an Arabic label, so the name the user knows is gone from the list', LABELS,
    "  'project.write': 'project.write',", "  'project.write': 'كتابة المشروع',"],
  ['the Latin exception list grows without the test that reads it', LABELS,
    "export const LATIN_LABEL_IDS = Object.freeze(['project.write']);",
    "export const LATIN_LABEL_IDS = Object.freeze(['project.write', 'web.read']);"],
  ['two tools share one name, so a row cannot be told from another', LABELS,
    "  'fs.read': 'قراءة ملف',", "  'fs.read': 'قراءة صفحة ويب',"],
  ['a label is long enough to wrap a row at 380px', LABELS,
    "  'crossref.search': 'بحث في الأوراق العلمية',",
    "  'crossref.search': 'بحث في الأوراق العلمية المنشورة والمحاضرات والكتب',"],
  ['a colloquial word comes back into the list', LABELS,
    "  'currency.rates': 'أسعار العملات',", "  'currency.rates': 'أسعار العملة زي دلوقتي',"],
  ['a tool loses its name, so the labels and the registry drift', LABELS,
    "  'weather.now': 'حالة الطقس',\n", ""],

  // ---- what the panel draws: the label on the row, the id kept beside it, and the held call named the same way.
  ['the list row draws the id instead of the label', PANEL,
    "    const name = el(doc, 'span', toolLabel(String(r.id), lang));",
    "    const name = el(doc, 'span', String(r.id));"],
  ['the list row loses the Latin id it used to carry', PANEL,
    "    name.setAttribute('data-tool-id', String(r.id));",
    "    name.setAttribute('data-tool-id', 'tool');"],
  ['a held call is named by its id again', PANEL,
    "        const toolName = el(doc, 'span', toolLabel(String(item.tool), lang));",
    "        const toolName = el(doc, 'span', String(item.tool));"],

  // ---- the register of the words: Fusha in the product, and the notice keeps every fact it stated.
  ['a Fusha sentence goes back to the chat register', STRINGS,
    "    'fixloop.stopped.max': 'توقّفنا بعد {max} محاولات والمشكلة قائمة',",
    "    'fixloop.stopped.max': 'وقفنا بعد {max} محاولات والمشكلة لسه موجودة',"],
  ['the notice stops saying what is not sent', STRINGS,
    "\\n\\nما لا يُرسل:", "\\n\\n"],
  ['the notice stops naming the provider', STRINGS,
    "هذا الرد يأتي من {provider} عبر الإنترنت.", "هذا الرد يأتي عبر الإنترنت."],
];

try {
  execFileSync(process.execPath, ['--test', ...TESTS], { cwd: ROOT, stdio: 'pipe', timeout: 120000 });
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
