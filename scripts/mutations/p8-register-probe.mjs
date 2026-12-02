// P8 register pass: the PROBE-BACKED mutation table. Two defects reached a screenshot that the unit harness could not see - a
// control built at load that never repainted, and a glyph the font does not have - because both live in the rendered page, not in
// a pure function. So these rows mutate the source, REBUILD what the page loads, and run the browser probe; a row that leaves the
// probe green is a gap in the probe, not a pass.
//
// A row that no longer matches the source is STALE, not deleted. A red baseline makes every row look killed, so the table refuses
// to run on one.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
const SHELL = path.join(ROOT, 'packages/tool-runtime/shell.js');
const APP2 = path.join(ROOT, 'app2.js');
const UI = path.join(ROOT, 'core/forge-tools-ui.js');
const APP16 = path.join(ROOT, 'app16.js');
const APP4 = path.join(ROOT, 'app4.js');
const FILES = [SHELL, APP2, UI, APP16, APP4];
const orig = Object.fromEntries(FILES.map((f) => [f, fs.readFileSync(f, 'utf8')]));
const restore = () => { for (const [p, t] of Object.entries(orig)) fs.writeFileSync(p, t); };
process.on('exit', restore);
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => { restore(); process.exit(130); });

/** Rebuild what the page actually loads: the bundle from packages/, then the dist copy the probe serves. */
function build() {
  execFileSync(process.execPath, ['scripts/build-v6-core.mjs'], { cwd: ROOT, stdio: 'pipe', timeout: 120000 });
  execFileSync(process.execPath, ['scripts/build-app.mjs'], { cwd: ROOT, stdio: 'pipe', timeout: 120000 });
}
/** The probe: exit 0 is a pass, anything else is a kill. Exit 2 means no browser in this environment, which is not a pass. */
function probe(script) {
  try {
    execFileSync(process.execPath, [script || 'tests/browser/shell-380.playwright.mjs'], { cwd: ROOT, stdio: 'pipe', timeout: 120000 });
    return 0;
  } catch (e) { return e.status === 2 ? 2 : 1; }
}
/** The overlay's own probe: the shell probe cannot see app16's panel, so a row about it names this one. */
const OVERLAY = 'tests/browser/tools-overlay-380.playwright.mjs';
/** The how-it-works panel's probe, for the rows about app4's reading block. */
const HOW = 'tests/browser/how-panel-380.playwright.mjs';

const M = [
  ['the run chips keep their English fallback: nothing finds them to repaint', APP2,
    "document.querySelectorAll('[data-chip]')", "document.querySelectorAll('[data-chip-off]')"],
  ['the shell is never painted from the mount, so every control keeps its fallback', UI,
    "    try { if (typeof Forge.shellPainted === 'function') Forge.shellPainted(lang()); } catch (e) { /* the page keeps its old words */ }",
    "    void 0;"],
  ['the page is never drawn from the table, so the tabs and the placeholder stay English', UI,
    "    try { var R = root.ForgeToolRuntime; if (R && typeof R.applyShell === 'function') R.applyShell(root.document, lang()); } catch (e) { /* the page keeps its own text */ }",
    "    void 0;"],
  ['an unrenderable glyph comes back into a table string', SHELL,
    "    'shell.chip.second': '⚖ رأي ثانٍ',", "    'shell.chip.second': '🤝 رأي ثانٍ',"],
  // The red circle is the one genuinely missing from the page's font (the other three circles render), so a table string that
  // carries it must fail the glyph check.
  ['a glyph the font does not have comes back into a run state', SHELL,
    "    'shell.run.interrupted': 'توقف',", "    'shell.run.interrupted': 'توقف 🔴',"],
  // app16: the overlay's own words. Every one of these is drawn at build time or repainted on a language change, and only the
  // rendered probe can tell whether it landed - the static table sees the key and is satisfied.
  ['a tab label is left in English: the panel never names it from the table', APP16,
    "S16(n[1], null, n[2])", "n[2]", OVERLAY],
  ['the overlay is never repainted, so it keeps the language it was built in', APP16,
    "  Forge.shellPainted = function (l) { try { _paint16 && _paint16(l); } catch (e) { /* the status line is not this file's */ } try { repaint(); } catch (e) { /* the panel keeps its old words */ } };",
    "  void 0;", OVERLAY],
  ['the how-it-works panel keeps its English fallback: nothing redraws it from the table', APP4,
    "const _paint4=Forge.shellPainted;Forge.shellPainted=function(l){try{_paint4&&_paint4(l)}catch(e){}try{howBuild()}catch(e){}};",
    "void 0;", HOW],
  ['the how panel\'s only way out goes back to English', APP4,
    "ok.textContent=howSh('shell.how.ok',null,'OK');", "ok.textContent='OK';", HOW],
  // app16's tool list: the Arabic names come from labels.js through name16(). A row that leaves the English fallback on, and a
  // row that drops the Latin id beside the name, are the two defects this list had before r9.
  ['the tool list keeps its English names: the label table is never asked', APP16,
    "      if (L && typeof L.toolLabel === 'function' && lang16() === 'ar') return L.toolLabel(id, 'ar');",
    "      void 0;", OVERLAY],
  ['the tool row loses the Latin id beside its name', APP16,
    "text: '  ' + id + (t.risk !== 'read' ? '  [' + t.risk + ']' : '')",
    "text: ''", OVERLAY],
  ['the phone tab row scrolls sideways again and the last label is half off the edge', APP16,
    "#toolspanel nav{width:auto;flex-direction:row;flex-wrap:wrap;border-inline-end:0;border-bottom:1px solid #22324f;overflow:visible}",
    "#toolspanel nav{width:auto;flex-direction:row;border-inline-end:0;border-bottom:1px solid #22324f;overflow-x:auto}", OVERLAY],
];

build();
const base = probe();
if (base !== 0) {
  restore(); build();
  console.error(`mutations: the baseline probe does not pass (exit ${base}); a mutation run on a red baseline proves nothing`);
  process.exit(2);
}
const out = [];
for (const [name, file, find, replace, script] of M) {
  const src = orig[file];
  if (!src.includes(find)) { out.push([name, 'STALE']); continue; }
  fs.writeFileSync(file, src.split(find).join(replace));
  let st = 'SURVIVED';
  try {
    build();
    const r = probe(script);
    if (r === 1) st = 'killed';
    else if (r === 2) st = 'NO BROWSER';
  } catch { st = 'BUILD FAILED'; }
  restore();
  out.push([name, st]);
}
restore();
build();
const k = out.filter((o) => o[1] === 'killed').length;
console.log(`mutations (probe-backed): ${out.length} run, ${k} killed, ${out.length - k} not killed`);
for (const [n, s] of out) console.log(`  ${s}: ${n}`);
