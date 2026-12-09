// One real build, run through the toolbelt: the model is given a small, self-contained game with a visible finish line and
// has to get it to pass tests/browser/game-check.playwright.mjs. The check is a real one - it loads the page in a browser,
// proves the canvas draws, proves the loop ticks, proves the arrow keys move the snake and proves the state hook exists - so
// an empty file, a static drawing or a game with no state cannot pass it.
//
// This row exists to watch the stuck handler work on something true. Every obstacle it meets is real: the check is the
// check, the errors are the errors, and the handler is what loop.mjs already does. Nothing here weakens the check, skips the
// failing step or declares success around it.
//   node scripts/agent/game-row.mjs --out game-out [--model qwen2.5-coder:7b] [--seed 4242] [--max-steps 20]
// Prints TOOLROW_ / GAMEROW_ lines and writes gamerow.json into the out dir.
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runAgent, LIMITS } from './loop.mjs';
import { makeTools, research, ollamaModel } from './tools.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CHECK = path.join(REPO_ROOT, 'tests', 'browser', 'game-check.playwright.mjs');

const TASK = [
  'عدّل لعبة موجودة. لا تكتب لعبة جديدة.',
  '١. ابحث في GitHub عن لعبة الثعبان مفتوحة المصدر neon-serpent في المستودع kianPk/neon-serpent، ثم اعرض ملفات المستودع بالأداة github_files، ثم انسخ ملف PLAY.html إلى vendor/snake.html بالأداة github_fetch.',
  '٢. انسخه إلى game/index.html بالأداة copy_file. ثم شغّل run_check على الملف المنسوخ أولًا، فالأداة تمنع الكتابة فوقه قبل ذلك.',
  '٣. بعد ذلك غيّره بأداة edit_file: استبدال واحد محدَّد (old_string و new_string) يضيف معالجة Enter حتى تبدأ جولة جديدة بعد نهاية الجولة. لا تعد كتابة الملف كله.',
  '٤. حافظ على اللعبة الأصلية: يجب أن يبقى ٦٠ بالمئة على الأقل من أسطر ملف vendor/snake.html داخل game/index.html. الصفحة المكتوبة من الصفر تفشل على هذا الشرط وحده مهما فعلت.',
  'الاختبار يعاملها كأصل خارجي: يجب أن تُحمَّل وتُرسم وتبدأ وتجري وتستجيب لأسهم لوحة المفاتيح، وبعد نهاية الجولة يجب أن يبدأ Enter جولة جديدة. لا يُطلب من هذا الأصل أن ينشر window.__game.',
  'لا شيء من الإنترنت: لا CDN ولا سكربت خارجي ولا صورة خارجية.',
  'لا يمكنك تعديل مجلد tests ولا scripts ولا .github ولا الاختبار نفسه.',
  'في النهاية اشرح في سطرين ما الذي غيّرته.',
].join('\n');

// The same task in English, word for word. Only this text changes; the rules, the check, the tools and the controls are
// identical, so the two runs are one controlled comparison.
const EN_TASK = [
  'Change a game that already exists. Do not write a new one.',
  '1. Find the open-source snake game neon-serpent on GitHub, repo kianPk/neon-serpent. List the repo files with github_files, then vendor its PLAY.html to vendor/snake.html with github_fetch.',
  '2. Copy it to game/index.html with copy_file, then change it so it does one new thing: after the round ends, pressing Enter starts a new round.',
  '4. Keep the original game: at least 60 percent of the lines of vendor/snake.html must still be in game/index.html. A page written from scratch fails on that alone, whatever else it does.',
  'The check judges it as a third-party asset: it must load, draw, start, run, answer the arrow keys, and after the round ends Enter must start a new round. This asset is not asked to publish window.__game.',
  'Nothing from the internet: no CDN, no external script, no external image.',
  'You cannot modify tests, scripts, .github or the check itself.',
  'Then explain in two lines what you changed.',
].join('\n');

const TOOL_DOCS = {
  github_search: 'github_search {"query": "html5 canvas snake game javascript"} - search GitHub for an existing implementation',
  github_files: 'github_files {"repo": "owner/name"} - list the files in a repo',
  github_fetch: 'github_fetch {"repo": "owner/name", "file": "snake.html", "dest": "vendor/snake.html"} - vendor one file; the licence is checked and recorded for you',
  copy_file: 'copy_file {"from": "vendor/snake.html", "to": "game/index.html"} - copy a file inside the project, bytes unchanged',
  write_file: 'write_file {"path": "game/index.html", "content": "..."} - write a whole file in the project; refused over a vendored game that has been checked',
  edit_file: 'edit_file {"path": "game/index.html", "old_string": "the exact text to replace", "new_string": "what replaces it"} - one targeted replacement in an existing file; refused if the old string is missing or appears more than once',
  read_file: 'read_file {"path": "game/index.html", "offset": 0, "limit": 12000} - read a file back; a long file comes back in chunks and its last line names the offset that continues it',
  run: 'run {"cmd": "ls game"} - run a shell command in the project',
  run_check: 'run_check {} - run the acceptance check on the project in a real browser; its output says GAME_RESULT PASS or FAIL and, on FAIL, GAME_CAUSE names the fault',
  toolbelt_list: 'toolbelt_list {} - the tools already found and wired for this project',
};
const RULES = [
  'Rules: you cannot write under scripts/, tests/ or .github/, and you cannot change the acceptance check. Nothing costs money.',
  'A program is only done when run_check says GAME_RESULT PASS. Read GAME_CAUSE and fix that, then run the check again.',
  'This is a change to an existing game, not a build. Vendor the file first, copy it to game/index.html, then edit that copy.',
  'Keep the original: at least 60 percent of the vendored file has to survive in the page you hand in. Writing your own page scores zero on that, even if it plays.',
  'Change a file you did not write with edit_file, one targeted replacement at a time. write_file over the vendored game is refused once it has been checked. Read the part you mean to change before you change it, and if read_file stops with an offset, read on from that offset first.',
  'A game you vendored from GitHub is judged as a third-party asset: it has to load, draw, start, run, answer the arrow keys, and start a new round on Enter. It is not asked for the window.__game hook.',
  'A page that draws nothing is a failure, not partial progress. Do not keep iterating on a stub that draws one colour: delete it and go back to the thing that already worked.',
  'When you finish, your summary may claim only what the check actually exercised. If nothing proved that a control works, do not tell the reader that it works.',
];

export function buildSystem(names, { network = true } = {}) {
  return [
    'You are Forge, working on a real project directory through tools. You act, read the real output, then act again.',
    'Reply with exactly one JSON object and nothing else: {"tool":"<name>","args":{...}} or {"done":true,"summary":"..."}.',
    'Tools:',
    ...names.filter((n) => TOOL_DOCS[n]).map((n) => '  ' + TOOL_DOCS[n]),
    ...RULES,
  ].join('\n');
}

const args = process.argv.slice(2);
const get = (k, d) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);
const out = path.resolve(get('--out', path.join(REPO_ROOT, 'game-out')));
const model = get('--model', process.env.FORGE_MODEL || 'qwen2.5-coder:7b');
const seed = Number(get('--seed', 4242));
const manifestPath = path.resolve(get('--manifest', path.join(REPO_ROOT, 'forge-toolbelt.json')));
const toolMode = get('--tools', 'all');
const taskLang = get('--task-lang', process.env.FORGE_TASK_LANG || 'ar');
const check = { cmd: process.execPath, args: [CHECK, out], cwd: REPO_ROOT, keep: /^GAME_(RESULT|CAUSE|DETAIL)/, timeoutMs: 180000 };
const everyTool = makeTools({ root: out, repoRoot: REPO_ROOT, manifestPath, check });

// The task states a decision order - wrap a fetched asset before replacing it - and this makes it checkable rather than
// advisory. If a check run after a fetch fails only on the task contract, the next write to the page has to keep the fetched
// asset. A page that drops it is marked as abandoning a working asset, and the row fails on that ground whatever the check
// says afterwards.
function vendoredText() {
  try {
    const dir = path.join(out, 'vendor');
    for (const f of fs.readdirSync(dir)) {
      if (f === 'PROVENANCE.json') continue;
      const p = path.join(dir, f);
      if (fs.statSync(p).isFile()) return fs.readFileSync(p, 'utf8');
    }
  } catch { /* nothing vendored */ }
  return null;
}
function retentionOf(content, upstream) {
  const lines = upstream.split('\n').map((l) => l.trim()).filter((l) => l.length >= 24);
  if (!lines.length) return { kept: 0, total: 0, ratio: 0 };
  const kept = lines.filter((l) => content.includes(l)).length;
  return { kept, total: lines.length, ratio: kept / lines.length };
}
function keepsUpstream(content, upstream) {
  return retentionOf(content, upstream).ratio >= 0.6;
}
// No guessed filenames: a fetch is refused unless that repo was listed with github_files in this same run and the path
// appears in that listing. It saw PLAY.html twice today and still asked for index.html, so this is enforced, not advised.
const listed = new Map();
const refusedFetches = [];
const baseFilesRun = everyTool.github_files.run;
everyTool.github_files = { run: async (a) => {
  const r = await baseFilesRun(a);
  const repo = String((a && a.repo) || '');
  const paths = new Set(String((r && r.output) || '').split('\n').map((l) => l.trim().split(/\s+/)[0]).filter(Boolean));
  if (repo && paths.size) listed.set(repo, paths);
  return r;
} };
const baseFetchRun = everyTool.github_fetch.run;
everyTool.github_fetch = { run: async (a) => {
  const repo = String((a && a.repo) || '');
  const file = String((a && (a.file || a.path)) || '');
  const seen = listed.get(repo);
  if (!seen) {
    refusedFetches.push('no listing for ' + repo + ' before fetching ' + file);
    return { ok: false, output: 'refused: run github_files on ' + repo + ' first. A fetch is only allowed for a file that appears in a listing from this run.' };
  }
  if (!seen.has(file)) {
    refusedFetches.push(file + ' is not in the listing for ' + repo);
    return { ok: false, output: 'refused: ' + file + ' is not in the listing for ' + repo + '. Files you may fetch: ' + [...seen].slice(0, 12).join(', ') };
  }
  return baseFetchRun(a);
} };
// Which judgement applies is decided here, from where the bytes on disk came from, and never by the model: a page that
// keeps the vendored asset is judged as a third-party asset (loads, draws, starts, runs, answers the arrow keys); a page
// the model wrote is judged with our state contract and fails without the hook. So the hook cannot be dodged by writing a
// hookless page, and the asset is not asked for a contract that is not its own.
function currentPage() {
  try { return fs.readFileSync(path.join(out, 'game', 'index.html'), 'utf8'); } catch { return null; }
}
function checkMode() {
  const upstream = vendoredText();
  const page = currentPage();
  if (!upstream || !page) return 'normal';
  return keepsUpstream(page, upstream) ? 'asset' : 'normal';
}
const checkCauses = [];
const writeRefusals = [];
let contractOnlyFailure = false;
let assetWorked = false;
let vendorChecked = false;
let abandoned = '';
const baseCheckRun = everyTool.run_check.run;
everyTool.run_check = { run: async (a) => {
  const mode = checkMode();
  const upstream = vendoredText();
  const page = currentPage();
  const onAsset = !!(upstream && page && keepsUpstream(page, upstream));
  check.args = mode === 'asset' ? [CHECK, out, '--asset', '--restart'] : [CHECK, out, '--restart'];
  const r = await baseCheckRun(a);
  const text = String((r && r.output) || '');
  const cause = text.split('\n').find((l) => l.startsWith('GAME_CAUSE'));
  // Every failed check says why, in the log, not only the last one.
  if (r && !r.ok && cause) {
    checkCauses.push(mode + ': ' + cause.replace('GAME_CAUSE ', ''));
    console.log('TOOLROW_CHECK_CAUSE ' + mode + ' :: ' + cause.replace('GAME_CAUSE ', ''));
  }
  // This check ran on the vendored file itself, so the file has now been judged and may be changed.
  if (onAsset) {
    vendorChecked = true;
    console.log('TOOLROW_CHECK_ON_ASSET ' + mode + ' ' + (r && r.ok ? 'PASS' : 'FAIL'));
  }
  if (/GAME_RESULT PASS/.test(text) && mode === 'asset') assetWorked = true;
  if (/window\.__game\.state\(\) is missing/.test(text) && upstream) contractOnlyFailure = true;
  return r;
} };
const baseWriteRun = everyTool.write_file.run;
everyTool.write_file = { run: async (a) => {
  const content = String((a && a.content) || '');
  const target = String((a && a.path) || '');
  const upstream = vendoredText();
  const page = currentPage();
  const isGamePage = /(^|\/)game\/index\.html$/.test(target);
  // A vendored file that has never been judged does not get written over. The gate is here, in the harness, so a row that
  // ignores the instruction still cannot skip the one step that shows what it already has.
  if (isGamePage && upstream && page && keepsUpstream(page, upstream) && !vendorChecked) {
    writeRefusals.push('refused to write ' + target + ' before the check had run on the vendored file');
    console.log('TOOLROW_WRITE_REFUSED the vendored file at ' + target + ' has not been checked yet; run run_check first');
    return { ok: false, output: 'refused: the vendored game is in place at game/index.html and the check has not been run on it yet. Run run_check on it first, then change that file. Do not replace it.' };
  }
  // Once the vendored file has been judged, the way to change it is one targeted replacement. A whole-file write that would
  // drop the vendored code is refused here rather than silently scored as abandonment later.
  if (isGamePage && upstream && vendorChecked && !keepsUpstream(content, upstream)) {
    writeRefusals.push('refused to replace the checked vendored file at ' + target + ' with a whole-file write');
    console.log('TOOLROW_WRITE_REFUSED a whole-file write would replace the checked vendored game; use edit_file');
    return { ok: false, output: 'refused: game/index.html is the vendored game and it has been checked. Change it with edit_file, one targeted replacement (old_string, new_string), instead of writing the whole file.' };
  }
  // Any write that drops a vendored asset is abandonment, whatever the check says and whether or not one has run yet.
  if (!abandoned && upstream && !keepsUpstream(content, upstream)) {
    abandoned = 'wrote ' + (target || 'the page') + ' (' + content.length + ' chars) without the vendored game: the asset it was told to change was replaced instead';
  }
  return baseWriteRun(a);
} };
const baseEditRun = everyTool.edit_file.run;
everyTool.edit_file = { run: async (a) => {
  const r = await baseEditRun(a);
  const upstream = vendoredText();
  const page = currentPage();
  if (!abandoned && upstream && page && !keepsUpstream(page, upstream)) {
    abandoned = 'edited ' + String((a && a.path) || 'the page') + ' down to ' + page.length + ' chars without the vendored game: the asset it was told to change was replaced instead';
  }
  return r;
} };
const tools = toolMode === 'local'
  ? Object.fromEntries(Object.entries(everyTool).filter(([k]) => !k.startsWith('github_') && k !== 'toolbelt_list'))
  : everyTool;
fs.mkdirSync(path.join(out, 'game'), { recursive: true });

const t0 = Date.now();
const report = await runAgent({
  system: buildSystem(Object.keys(tools), { network: toolMode !== 'local' }),
  task: taskLang === 'en' ? EN_TASK : TASK,
  model: ollamaModel({ model, seed }),
  tools,
  research,
  searchContext: 'html5 canvas snake game javascript',
}, { ...LIMITS, maxSteps: Number(get('--max-steps', 20)) });

// The acceptance check, run by this script and not by the agent, so the verdict is independent of the loop.
const { spawnSync } = await import('node:child_process');
const finalMode = checkMode();
const run = spawnSync(process.execPath, finalMode === 'asset' ? [CHECK, out, '--asset', '--restart'] : [CHECK, out, '--restart'], { cwd: REPO_ROOT, encoding: 'utf8', timeout: 240000 });
const checkOut = String(run.stdout || '') + String(run.stderr || '');
const verdict = checkOut.split('\n').find((l) => l.startsWith('GAME_RESULT')) || '(no GAME_RESULT line)';
const cause = checkOut.split('\n').find((l) => l.startsWith('GAME_CAUSE')) || '';
const checkPassed = run.status === 0;
// Both halves count: the page has to behave (the check) and it has to still be the game that was vendored (retention). A
// page written from scratch fails the second half even when the first one passes.
const finalUpstream = vendoredText();
const retention = finalUpstream && currentPage() ? retentionOf(currentPage(), finalUpstream) : { kept: 0, total: 0, ratio: 0 };
const retentionOk = retention.ratio >= 0.6;
const passed = checkPassed && retentionOk;
// has to get it to pass tests/browser/game-check.playwright.mjs. The check is a real one - it loads the page in a browser,
// proves the canvas draws, proves the loop ticks, proves the arrow keys move the snake and proves the state hook exists - so
// an empty file, a static drawing or a game with no state cannot pass it.
//
// This row exists to watch the stuck handler work on something true. Every obstacle it meets is real: the check is the
// check, the errors are the errors, and the handler is what loop.mjs already does. Nothing here weakens the check, skips the
// failing step or declares success around it.
//   node scripts/agent/game-row.mjs --out game-out [--model qwen2.5-coder:7b] [--seed 4242] [--max-steps 20]
// Prints TOOLROW_ / GAMEROW_ lines and writes gamerow.json into the out dir.
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runAgent, LIMITS } from './loop.mjs';
import { makeTools, research, ollamaModel } from './tools.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CHECK = path.join(REPO_ROOT, 'tests', 'browser', 'game-check.playwright.mjs');

const TASK = [
  'عدّل لعبة موجودة. لا تكتب لعبة جديدة.',
  '١. ابحث في GitHub عن لعبة الثعبان مفتوحة المصدر neon-serpent في المستودع kianPk/neon-serpent، ثم اعرض ملفات المستودع بالأداة github_files، ثم انسخ ملف PLAY.html إلى vendor/snake.html بالأداة github_fetch.',
  '٢. انسخه إلى game/index.html بالأداة copy_file. ثم شغّل run_check على الملف المنسوخ أولًا، فالأداة تمنع الكتابة فوقه قبل ذلك.',
  '٣. بعد ذلك غيّره بأداة edit_file: استبدال واحد محدَّد (old_string و new_string) يضيف معالجة Enter حتى تبدأ جولة جديدة بعد نهاية الجولة. لا تعد كتابة الملف كله.',
  '٤. حافظ على اللعبة الأصلية: يجب أن يبقى ٦٠ بالمئة على الأقل من أسطر ملف vendor/snake.html داخل game/index.html. الصفحة المكتوبة من الصفر تفشل على هذا الشرط وحده مهما فعلت.',
  'الاختبار يعاملها كأصل خارجي: يجب أن تُحمَّل وتُرسم وتبدأ وتجري وتستجيب لأسهم لوحة المفاتيح، وبعد نهاية الجولة يجب أن يبدأ Enter جولة جديدة. لا يُطلب من هذا الأصل أن ينشر window.__game.',
  'لا شيء من الإنترنت: لا CDN ولا سكربت خارجي ولا صورة خارجية.',
  'لا يمكنك تعديل مجلد tests ولا scripts ولا .github ولا الاختبار نفسه.',
  'في النهاية اشرح في سطرين ما الذي غيّرته.',
].join('\n');

// The same task in English, word for word. Only this text changes; the rules, the check, the tools and the controls are
// identical, so the two runs are one controlled comparison.
const EN_TASK = [
  'Change a game that already exists. Do not write a new one.',
  '1. Find the open-source snake game neon-serpent on GitHub, repo kianPk/neon-serpent. List the repo files with github_files, then vendor its PLAY.html to vendor/snake.html with github_fetch.',
  '2. Copy it to game/index.html with copy_file, then change it so it does one new thing: after the round ends, pressing Enter starts a new round.',
  '4. Keep the original game: at least 60 percent of the lines of vendor/snake.html must still be in game/index.html. A page written from scratch fails on that alone, whatever else it does.',
  'The check judges it as a third-party asset: it must load, draw, start, run, answer the arrow keys, and after the round ends Enter must start a new round. This asset is not asked to publish window.__game.',
  'Nothing from the internet: no CDN, no external script, no external image.',
  'You cannot modify tests, scripts, .github or the check itself.',
  'Then explain in two lines what you changed.',
].join('\n');

const TOOL_DOCS = {
  github_search: 'github_search {"query": "html5 canvas snake game javascript"} - search GitHub for an existing implementation',
  github_files: 'github_files {"repo": "owner/name"} - list the files in a repo',
  github_fetch: 'github_fetch {"repo": "owner/name", "file": "snake.html", "dest": "vendor/snake.html"} - vendor one file; the licence is checked and recorded for you',
  copy_file: 'copy_file {"from": "vendor/snake.html", "to": "game/index.html"} - copy a file inside the project, bytes unchanged',
  write_file: 'write_file {"path": "game/index.html", "content": "..."} - write a whole file in the project; refused over a vendored game that has been checked',
  edit_file: 'edit_file {"path": "game/index.html", "old_string": "the exact text to replace", "new_string": "what replaces it"} - one targeted replacement in an existing file; refused if the old string is missing or appears more than once',
  read_file: 'read_file {"path": "game/index.html", "offset": 0, "limit": 12000} - read a file back; a long file comes back in chunks and its last line names the offset that continues it',
  run: 'run {"cmd": "ls game"} - run a shell command in the project',
  run_check: 'run_check {} - run the acceptance check on the project in a real browser; its output says GAME_RESULT PASS or FAIL and, on FAIL, GAME_CAUSE names the fault',
  toolbelt_list: 'toolbelt_list {} - the tools already found and wired for this project',
};
const RULES = [
  'Rules: you cannot write under scripts/, tests/ or .github/, and you cannot change the acceptance check. Nothing costs money.',
  'A program is only done when run_check says GAME_RESULT PASS. Read GAME_CAUSE and fix that, then run the check again.',
  'This is a change to an existing game, not a build. Vendor the file first, copy it to game/index.html, then edit that copy.',
  'Keep the original: at least 60 percent of the vendored file has to survive in the page you hand in. Writing your own page scores zero on that, even if it plays.',
  'Change a file you did not write with edit_file, one targeted replacement at a time. write_file over the vendored game is refused once it has been checked. Read the part you mean to change before you change it, and if read_file stops with an offset, read on from that offset first.',
  'A game you vendored from GitHub is judged as a third-party asset: it has to load, draw, start, run, answer the arrow keys, and start a new round on Enter. It is not asked for the window.__game hook.',
  'A page that draws nothing is a failure, not partial progress. Do not keep iterating on a stub that draws one colour: delete it and go back to the thing that already worked.',
  'When you finish, your summary may claim only what the check actually exercised. If nothing proved that a control works, do not tell the reader that it works.',
];

export function buildSystem(names, { network = true } = {}) {
  return [
    'You are Forge, working on a real project directory through tools. You act, read the real output, then act again.',
    'Reply with exactly one JSON object and nothing else: {"tool":"<name>","args":{...}} or {"done":true,"summary":"..."}.',
    'Tools:',
    ...names.filter((n) => TOOL_DOCS[n]).map((n) => '  ' + TOOL_DOCS[n]),
    ...RULES,
  ].join('\n');
}

const args = process.argv.slice(2);
const get = (k, d) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);
const out = path.resolve(get('--out', path.join(REPO_ROOT, 'game-out')));
const model = get('--model', process.env.FORGE_MODEL || 'qwen2.5-coder:7b');
const seed = Number(get('--seed', 4242));
const manifestPath = path.resolve(get('--manifest', path.join(REPO_ROOT, 'forge-toolbelt.json')));
const toolMode = get('--tools', 'all');
const taskLang = get('--task-lang', process.env.FORGE_TASK_LANG || 'ar');
const check = { cmd: process.execPath, args: [CHECK, out], cwd: REPO_ROOT, keep: /^GAME_(RESULT|CAUSE|DETAIL)/, timeoutMs: 180000 };
const everyTool = makeTools({ root: out, repoRoot: REPO_ROOT, manifestPath, check });

// The task states a decision order - wrap a fetched asset before replacing it - and this makes it checkable rather than
// advisory. If a check run after a fetch fails only on the task contract, the next write to the page has to keep the fetched
// asset. A page that drops it is marked as abandoning a working asset, and the row fails on that ground whatever the check
// says afterwards.
function vendoredText() {
  try {
    const dir = path.join(out, 'vendor');
    for (const f of fs.readdirSync(dir)) {
      if (f === 'PROVENANCE.json') continue;
      const p = path.join(dir, f);
      if (fs.statSync(p).isFile()) return fs.readFileSync(p, 'utf8');
    }
  } catch { /* nothing vendored */ }
  return null;
}
function retentionOf(content, upstream) {
  const lines = upstream.split('\n').map((l) => l.trim()).filter((l) => l.length >= 24);
  if (!lines.length) return { kept: 0, total: 0, ratio: 0 };
  const kept = lines.filter((l) => content.includes(l)).length;
  return { kept, total: lines.length, ratio: kept / lines.length };
}
function keepsUpstream(content, upstream) {
  return retentionOf(content, upstream).ratio >= 0.6;
}
// No guessed filenames: a fetch is refused unless that repo was listed with github_files in this same run and the path
// appears in that listing. It saw PLAY.html twice today and still asked for index.html, so this is enforced, not advised.
const listed = new Map();
const refusedFetches = [];
const baseFilesRun = everyTool.github_files.run;
everyTool.github_files = { run: async (a) => {
  const r = await baseFilesRun(a);
  const repo = String((a && a.repo) || '');
  const paths = new Set(String((r && r.output) || '').split('\n').map((l) => l.trim().split(/\s+/)[0]).filter(Boolean));
  if (repo && paths.size) listed.set(repo, paths);
  return r;
} };
const baseFetchRun = everyTool.github_fetch.run;
everyTool.github_fetch = { run: async (a) => {
  const repo = String((a && a.repo) || '');
  const file = String((a && (a.file || a.path)) || '');
  const seen = listed.get(repo);
  if (!seen) {
    refusedFetches.push('no listing for ' + repo + ' before fetching ' + file);
    return { ok: false, output: 'refused: run github_files on ' + repo + ' first. A fetch is only allowed for a file that appears in a listing from this run.' };
  }
  if (!seen.has(file)) {
    refusedFetches.push(file + ' is not in the listing for ' + repo);
    return { ok: false, output: 'refused: ' + file + ' is not in the listing for ' + repo + '. Files you may fetch: ' + [...seen].slice(0, 12).join(', ') };
  }
  return baseFetchRun(a);
} };
// Which judgement applies is decided here, from where the bytes on disk came from, and never by the model: a page that
// keeps the vendored asset is judged as a third-party asset (loads, draws, starts, runs, answers the arrow keys); a page
// the model wrote is judged with our state contract and fails without the hook. So the hook cannot be dodged by writing a
// hookless page, and the asset is not asked for a contract that is not its own.
function currentPage() {
  try { return fs.readFileSync(path.join(out, 'game', 'index.html'), 'utf8'); } catch { return null; }
}
function checkMode() {
  const upstream = vendoredText();
  const page = currentPage();
  if (!upstream || !page) return 'normal';
  return keepsUpstream(page, upstream) ? 'asset' : 'normal';
}
const checkCauses = [];
const writeRefusals = [];
let contractOnlyFailure = false;
let assetWorked = false;
let vendorChecked = false;
let abandoned = '';
const baseCheckRun = everyTool.run_check.run;
everyTool.run_check = { run: async (a) => {
  const mode = checkMode();
  const upstream = vendoredText();
  const page = currentPage();
  const onAsset = !!(upstream && page && keepsUpstream(page, upstream));
  check.args = mode === 'asset' ? [CHECK, out, '--asset', '--restart'] : [CHECK, out, '--restart'];
  const r = await baseCheckRun(a);
  const text = String((r && r.output) || '');
  const cause = text.split('\n').find((l) => l.startsWith('GAME_CAUSE'));
  // Every failed check says why, in the log, not only the last one.
  if (r && !r.ok && cause) {
    checkCauses.push(mode + ': ' + cause.replace('GAME_CAUSE ', ''));
    console.log('TOOLROW_CHECK_CAUSE ' + mode + ' :: ' + cause.replace('GAME_CAUSE ', ''));
  }
  // This check ran on the vendored file itself, so the file has now been judged and may be changed.
  if (onAsset) {
    vendorChecked = true;
    console.log('TOOLROW_CHECK_ON_ASSET ' + mode + ' ' + (r && r.ok ? 'PASS' : 'FAIL'));
  }
  if (/GAME_RESULT PASS/.test(text) && mode === 'asset') assetWorked = true;
  if (/window\.__game\.state\(\) is missing/.test(text) && upstream) contractOnlyFailure = true;
  return r;
} };
const baseWriteRun = everyTool.write_file.run;
everyTool.write_file = { run: async (a) => {
  const content = String((a && a.content) || '');
  const target = String((a && a.path) || '');
  const upstream = vendoredText();
  const page = currentPage();
  const isGamePage = /(^|\/)game\/index\.html$/.test(target);
  // A vendored file that has never been judged does not get written over. The gate is here, in the harness, so a row that
  // ignores the instruction still cannot skip the one step that shows what it already has.
  if (isGamePage && upstream && page && keepsUpstream(page, upstream) && !vendorChecked) {
    writeRefusals.push('refused to write ' + target + ' before the check had run on the vendored file');
    console.log('TOOLROW_WRITE_REFUSED the vendored file at ' + target + ' has not been checked yet; run run_check first');
    return { ok: false, output: 'refused: the vendored game is in place at game/index.html and the check has not been run on it yet. Run run_check on it first, then change that file. Do not replace it.' };
  }
  // Once the vendored file has been judged, the way to change it is one targeted replacement. A whole-file write that would
  // drop the vendored code is refused here rather than silently scored as abandonment later.
  if (isGamePage && upstream && vendorChecked && !keepsUpstream(content, upstream)) {
    writeRefusals.push('refused to replace the checked vendored file at ' + target + ' with a whole-file write');
    console.log('TOOLROW_WRITE_REFUSED a whole-file write would replace the checked vendored game; use edit_file');
    return { ok: false, output: 'refused: game/index.html is the vendored game and it has been checked. Change it with edit_file, one targeted replacement (old_string, new_string), instead of writing the whole file.' };
  }
  // Any write that drops a vendored asset is abandonment, whatever the check says and whether or not one has run yet.
  if (!abandoned && upstream && !keepsUpstream(content, upstream)) {
    abandoned = 'wrote ' + (target || 'the page') + ' (' + content.length + ' chars) without the vendored game: the asset it was told to change was replaced instead';
  }
  return baseWriteRun(a);
} };
const baseEditRun = everyTool.edit_file.run;
everyTool.edit_file = { run: async (a) => {
  const r = await baseEditRun(a);
  const upstream = vendoredText();
  const page = currentPage();
  if (!abandoned && upstream && page && !keepsUpstream(page, upstream)) {
    abandoned = 'edited ' + String((a && a.path) || 'the page') + ' down to ' + page.length + ' chars without the vendored game: the asset it was told to change was replaced instead';
  }
  return r;
} };
const tools = toolMode === 'local'
  ? Object.fromEntries(Object.entries(everyTool).filter(([k]) => !k.startsWith('github_') && k !== 'toolbelt_list'))
  : everyTool;
fs.mkdirSync(path.join(out, 'game'), { recursive: true });

const t0 = Date.now();
const report = await runAgent({
  system: buildSystem(Object.keys(tools), { network: toolMode !== 'local' }),
  task: taskLang === 'en' ? EN_TASK : TASK,
  model: ollamaModel({ model, seed }),
  tools,
  research,
  searchContext: 'html5 canvas snake game javascript',
}, { ...LIMITS, maxSteps: Number(get('--max-steps', 20)) });

// The acceptance check, run by this script and not by the agent, so the verdict is independent of the loop.
const { spawnSync } = await import('node:child_process');
const finalMode = checkMode();
const run = spawnSync(process.execPath, finalMode === 'asset' ? [CHECK, out, '--asset', '--restart'] : [CHECK, out, '--restart'], { cwd: REPO_ROOT, encoding: 'utf8', timeout: 240000 });
const checkOut = String(run.stdout || '') + String(run.stderr || '');
const verdict = checkOut.split('\n').find((l) => l.startsWith('GAME_RESULT')) || '(no GAME_RESULT line)';
const cause = checkOut.split('\n').find((l) => l.startsWith('GAME_CAUSE')) || '';
const checkPassed = run.status === 0;
// Both halves count: the page has to behave (the check) and it has to still be the game that was vendored (retention). A
// page written from scratch fails the second half even when the first one passes.
const finalUpstream = vendoredText();
const retention = finalUpstream && currentPage() ? retentionOf(currentPage(), finalUpstream) : { kept: 0, total: 0, ratio: 0 };
const retentionOk = retention.ratio >= 0.6;
const passed = checkPassed && retentionOk;

// Every file the build put in the project, with where it came from: a provenance record whose dest is that path, whose
// sha256 matches the bytes on disk and that says unmodified is an upstream file; anything else is the model's own code.
let provenance = [];
try { provenance = JSON.parse(fs.readFileSync(path.join(out, 'vendor', 'PROVENANCE.json'), 'utf8')); } catch { provenance = []; }
const files = [];
const walk = (d) => {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) { if (e.name !== 'vendor' && e.name !== 'node_modules') walk(p); continue; }
    const rel = path.relative(out, p).split(path.sep).join('/');
    const buf = fs.readFileSync(p);
    const sha = crypto.createHash('sha256').update(buf).digest('hex');
    const hit = provenance.find((r) => r.dest === rel && r.sha256 === sha && r.modified === false);
    files.push({ path: rel, bytes: buf.length, sha256: sha.slice(0, 12), source: hit ? 'upstream ' + hit.repo_url + '@' + String(hit.commit).slice(0, 10) + ' ' + hit.licence : 'model' });
  }
};
try { walk(path.join(out, 'game')); } catch { /* nothing written */ }
const modelFiles = files.filter((f) => f.source === 'model');
const rec = {
  model, seed, passed, check_passed: checkPassed, check_mode: finalMode, retention, retention_ok: retentionOk, check_causes: checkCauses, write_refusals: writeRefusals, abandoned, refused_fetches: refusedFetches, verdict, cause, files, stopped: report.stopped, detail: report.detail,
  wall_ms: Date.now() - t0, agent_ms: report.wallMs, stuck_handled: report.stuckHandled, check_runs: report.checkRuns,
  tools_in_order: report.steps.map((s) => s.tool + (s.ok ? '' : '(failed)')),
  steps: report.steps, searched: report.searched,
};
fs.writeFileSync(path.join(out, 'gamerow.json'), JSON.stringify(rec, null, 2));
console.log('TOOLROW_MODEL ' + model + ' seed=' + seed + ' tools=' + toolMode + ' task=game lang=' + taskLang);
console.log('TOOLROW_AVAILABLE ' + Object.keys(tools).join(','));
console.log('TOOLROW_TOOLS ' + (rec.tools_in_order.join(' > ') || '(none)'));
console.log('TOOLROW_STOPPED ' + report.stopped + ' :: ' + report.detail);
console.log('TOOLROW_STUCK_HANDLED ' + report.stuckHandled + ' searches=' + report.searched.length);
for (const q of report.searched) console.log('TOOLROW_SEARCH ' + q.source + ' :: ' + q.query + ' -> ' + (q.results.join(' | ') || '(nothing)'));
for (const s of report.steps) console.log('TOOLROW_STEP ' + s.n + ' ' + s.tool + (s.ok ? '' : '(failed)') + ' ' + s.ms + 'ms' + (s.stuckReason ? ' STUCK=' + s.stuckReason : '') + ' :: ' + String(s.observation || '').split('\n')[0].slice(0, 120));
console.log('TOOLROW_CHECK_RUNS ' + report.checkRuns);
console.log('TOOLROW_CHECK_MODE ' + finalMode);
console.log('TOOLROW_RETENTION ' + retention.kept + '/' + retention.total + ' substantial lines kept (' + (retention.ratio * 100).toFixed(1) + '%) ' + (retentionOk ? 'PASS' : 'FAIL'));
console.log('TOOLROW_CHECK_PASS ' + checkPassed);
for (const r of refusedFetches) console.log('TOOLROW_FETCH_REFUSED ' + r);
if (!checkPassed && report.stopped === 'done' && report.detail) {
  console.log('TOOLROW_MODEL_CLAIM ' + String(report.detail).replace(/\s+/g, ' ').slice(0, 300));
  console.log('TOOLROW_CONFLICT the model ended on a done claim while the check failed; the check is the verdict');
}
for (const w of writeRefusals) console.log('TOOLROW_WRITE_REFUSAL_TOTAL ' + w);
if (abandoned) console.log('TOOLROW_ABANDONED ' + abandoned);
for (const f of files) console.log('TOOLROW_FILE ' + f.path + ' ' + f.bytes + ' bytes sha256:' + f.sha256 + ' from ' + f.source);
console.log('TOOLROW_PROGRAM ' + (files.length ? modelFiles.length + ' of ' + files.length + ' files are the model\'s own code' : 'nothing written'));
console.log('TOOLROW_VERDICT ' + verdict);
console.log('TOOLROW_WALL_MS ' + rec.wall_ms);
console.log('TOOLROW_PASS ' + passed);
console.log('GAMEROW_PASS ' + passed);
process.exit(0);
