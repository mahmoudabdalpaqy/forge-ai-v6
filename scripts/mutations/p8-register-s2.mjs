// P8 register pass, surface 2 (the shell): the mutation table for the shell's string table and the step that draws it.
// A row that no longer matches the source is STALE, not deleted. A red baseline makes every row look killed, so the table refuses
// to run on one.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
const SHELL = path.join(ROOT, 'packages/tool-runtime/shell.js');
const PAGE = path.join(ROOT, 'index.html');
const FILES = [SHELL, PAGE];
const orig = Object.fromEntries(FILES.map((f) => [f, fs.readFileSync(f, 'utf8')]));
const restore = () => { for (const [p, t] of Object.entries(orig)) fs.writeFileSync(p, t); };
process.on('exit', restore);
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => { restore(); process.exit(130); });
const TESTS = ['tests/tool-runtime/shell-strings.test.js'];

const M = [
  // ---- the words themselves.
  ['a shell key is left in English in the Arabic table', SHELL,
    "    'shell.nav.chat': 'محادثة',", "    'shell.nav.chat': 'Chat',"],
  ['a colloquial word comes back into the shell', SHELL,
    "    'shell.nav.set': 'إعدادات',", "    'shell.nav.set': 'إعدادات زي ما هي دلوقتي',"],
  ['a key exists in one language only, so the page is half-translated', SHELL,
    "    'shell.send': 'Send',\n", ""],
  ['Brains is translated, though it is the user\'s own name for his idea', SHELL,
    "    'shell.nav.brains': 'Brains',\n    'shell.nav.factory': 'Factory',", "    'shell.nav.brains': 'الأدمغة',\n    'shell.nav.factory': 'المصنع',"],
  ['the table carries a key nobody draws, so someone translates a string no one sees', SHELL,
    "    'shell.send': 'إرسال',", "    'shell.send': 'إرسال',\n    'shell.nobody.draws': 'لا أحد يرسمها',"],

  // ---- the page and the table cannot drift apart.
  ['the page names a key the table does not have', PAGE,
    'data-i18n="shell.nav.chat"', 'data-i18n="shell.nav.chatx"'],
  ['the page loses the English fallback it shows without the script', PAGE,
    'data-i18n="shell.send">Send<', 'data-i18n="shell.send"><'],

  // ---- what the draw step does.
  ['the document is left saying it is in the old language', SHELL,
    "  if (root && typeof root.setAttribute === 'function' && root.getAttribute('lang') !== lg) root.setAttribute('lang', lg);",
    "  void root;"],
  ['the chat box keeps its English placeholder', SHELL,
    "    if (typeof node.setAttribute === 'function') node.setAttribute('placeholder', shellT(lg, node.getAttribute('data-i18n-placeholder')));",
    "    void node;"],
  ['the button keeps its English title', SHELL,
    "    if (typeof node.setAttribute === 'function') node.setAttribute('title', shellT(lg, node.getAttribute('data-i18n-title')));",
    "    void node;"],
  ['an unknown key is echoed to a person instead of failing', SHELL,
    "  return fromTable(SHELL_STRINGS, lang, key, params);",
    "  try { return fromTable(SHELL_STRINGS, lang, key, params); } catch (e) { return String(key); }"],
];

try {
  execFileSync(process.execPath, ['--test', ...TESTS], { cwd: ROOT, stdio: 'pipe', timeout: 120000 });
} catch {
  console.error(`mutations: the baseline test fails (${TESTS.join(', ')}); a mutation run on a red baseline proves nothing`);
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
