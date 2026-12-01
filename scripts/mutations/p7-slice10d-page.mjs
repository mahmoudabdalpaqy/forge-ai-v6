// P7 slice 10(d) page-mount mutation table, judged by tests/tool-runtime/page-mount.test.js.
// Each row breaks one thing the page wiring promises and records whether the committed test notices.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
const UI = path.join(ROOT, 'core/forge-tools-ui.js');
const HTML = path.join(ROOT, 'index.html');
const BUNDLE = path.join(ROOT, 'core/forge-v6-tools.bundle.js');
const orig = { [UI]: fs.readFileSync(UI, 'utf8'), [HTML]: fs.readFileSync(HTML, 'utf8'), [BUNDLE]: fs.readFileSync(BUNDLE, 'utf8') };
const restore = () => { for (const [p, t] of Object.entries(orig)) fs.writeFileSync(p, t); };
process.on('exit', restore);
// A killed table (a CI timeout, a closed terminal) must not leave the tree mutated: the same restore runs on the signals.
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => { restore(); process.exit(130); });
const TESTS = ['tests/tool-runtime/page-mount.test.js'];

const M = [
  ['the panel is dropped on the body instead of the app tab', UI, '    if (nav && main) {', '    if (false) {'],
  ['the tab section is made but no nav button opens it', UI, '      nav.appendChild(btn);\n', ''],
  ['the tab label never follows the language setting', UI, '    labelTab();\n', ''],
  ['the panel never redraws when the language changes', UI, "  if (root.addEventListener) root.addEventListener('storage', function (e) { if (!e || e.key === null || e.key === 'forge.ui.lang') mount(); });", ''],
  ['the page language is ignored and Arabic is always used', UI, 'S.readLang(store())', "'ar'"],
  ['the mount leans on the bundler realm for the page store', UI, 'store: store(), ', ''],
  ['the bundle global carries no records', BUNDLE, ', LANG_KEY, TOOL_RECORDS });', ', LANG_KEY });'],
  ['a draw failure at startup is thrown into the app', UI, '    try { mount(); } catch (e) { /* the page keeps working without the panel */ }', '    mount();'],
  ['index.html loads the mount script before the bundle', HTML, '<script src="core/forge-v6-tools.bundle.js"></script><script src="core/forge-tools-ui.js"></script>', '<script src="core/forge-tools-ui.js"></script><script src="core/forge-v6-tools.bundle.js"></script>'],
  ['index.html never loads the bundle at all', HTML, '<script src="core/forge-v6-tools.bundle.js"></script>', ''],
];

const out = [];
for (const [name, file, find, replace] of M) {
  const src = orig[file];
  if (!src.includes(find)) { out.push([name, 'STALE']); continue; }
  fs.writeFileSync(file, src.replace(find, replace));
  let st = 'SURVIVED';
  try { execFileSync(process.execPath, ['--test', ...TESTS], { cwd: ROOT, stdio: 'pipe', timeout: 25000 }); } catch { st = 'killed'; }
  restore();
  out.push([name, st]);
}
restore();
const k = out.filter((o) => o[1] === 'killed').length;
console.log(`mutations: ${out.length} run, ${k} killed, ${out.length - k} not killed`);
for (const [n, s] of out) console.log(`  ${s}: ${n}`);
